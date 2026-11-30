import express from "express";
import { createClient } from "@supabase/supabase-js";
import { generateGame, allowedUser, PAID_CREDIT_LIMIT, MIN_PAID_CREDITS } from "./generator.mjs";
import { generateLegacyGame } from "./legacy-generator.mjs";
import { createReviewStoreVerifier, purchaseDetails } from "./store.mjs";
import { startCreditConfirmationWorker } from "./credit-email.mjs";
const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, OPENAI_API_KEY } =
  process.env;
const legacyKey = process.env.KEEP_LEGACY_GENERATION === "true" ? process.env.ANTHROPIC_API_KEY : null;
if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY || !OPENAI_API_KEY)
  throw new Error("Missing backend configuration");
const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});
const store = process.env.APP_STORE_PURCHASES === "true"
  ? createReviewStoreVerifier({
    sandboxOnly: process.env.APP_STORE_SANDBOX === "true",
    acceptReviewSandbox: process.env.APP_STORE_REVIEW_SANDBOX === "true",
  })
  : null;
const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "64kb" }));
app.get("/health", (_req, res) => res.json({ ok: true }));
app.post("/apple/notifications", async (req, res) => {
  if (!store) return res.sendStatus(404);
  let details;
  let isRefund;
  let eventAt;
  try {
    const notification = await store.verifyAndDecodeNotification(req.body.signedPayload);
    if (!["REFUND", "REFUND_REVERSED"].includes(notification.notificationType))
      return res.sendStatus(204);
    const transaction = await store.verifyAndDecodeTransaction(notification.data.signedTransactionInfo);
    details = purchaseDetails(transaction);
    isRefund = notification.notificationType === "REFUND";
    eventAt = notification.signedDate;
    if (!Number.isSafeInteger(eventAt) || eventAt <= 0) return res.sendStatus(400);
  } catch {
    return res.sendStatus(400);
  }
  const { error } = await db.rpc("apply_game_credit_purchase", {
    ...details, is_refund: isRefund, event_at: eventAt,
  });
  res.sendStatus(error ? 503 : 204);
});
app.use(async (req, res, next) => {
  try {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
    if (!token)
      return res.status(401).json({ error: "Sign in to create games." });
    const { data, error } = await db.auth.getUser(token);
    if (error || !allowedUser(data.user, process.env.APPLE_ONLY !== "false"))
      return res
        .status(401)
        .json({ error: "Sign in with Apple to create games." });
    req.user = data.user;
    next();
  } catch {
    res.status(503).json({ error: "Sign-in is temporarily unavailable." });
  }
});
const check = ({ data, error }) => {
  if (error) throw error;
  return data;
};
const uuid = (s) =>
  typeof s === "string" &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
    s
  );
app.get("/me", async (req, res) => {
  const account = check(
    await db.rpc("ensure_game_account", { uid: req.user.id })
  );
  const stale = check(
    await db
      .from("game_jobs")
      .select("id")
      .eq("user_id", req.user.id)
      .eq("status", "pending")
      .lt("created_at", new Date(Date.now() - 600000).toISOString())
  );
  for (const job of stale)
    check(
      await db.rpc("fail_game_job", {
        jid: job.id,
        reason: "Generation interrupted. Your credit was returned.",
      })
    );
  const current = stale.length
    ? check(await db.rpc("ensure_game_account", { uid: req.user.id }))
    : account;
  res.json({
    ...current, ai_provider: "openai", store_enabled: !!store,
    min_paid_credits: MIN_PAID_CREDITS, paid_credit_limit: PAID_CREDIT_LIMIT,
  });
});
app.post("/credits/redeem", async (req, res) => {
  if (!store) return res.sendStatus(404);
  let details;
  try {
    const transaction = await store.verifyAndDecodeTransaction(req.body.transaction);
    details = purchaseDetails(transaction);
    if (transaction.revocationDate || details.uid !== req.user.id)
      return res.status(409).json({ error: "This purchase cannot be applied to this account." });
  } catch {
    return res.status(400).json({ error: "Apple could not verify this purchase. Try syncing again." });
  }
  const grant = details.store_environment === "Sandbox"
    ? "apply_sandbox_game_credit_purchase" : "apply_game_credit_purchase";
  const { error } = await db.rpc(grant, { ...details, is_refund: false });
  if (error?.code === "P0001") return res.status(409).json({ error: error.message });
  if (error) throw error;
  res.json({ ok: true });
});
app.get("/credits/activity", async (req, res) => {
  const uid = req.user.id;
  const [purchases, jobs] = await Promise.all([
    db.from("game_credit_purchases").select("credits,refunded,created_at")
      .eq("user_id", uid).order("created_at", { ascending: false }).limit(12),
    db.from("game_jobs").select("spent_paid_credits,created_at")
      .eq("user_id", uid).gt("spent_paid_credits", 0)
      .order("created_at", { ascending: false }).limit(12),
  ]);
  const entries = [
    ...check(purchases).map((row) => ({
      kind: row.refunded ? "refund" : "purchase",
      label: row.refunded ? "Pack refunded" : "Credit pack",
      credits: row.refunded ? -row.credits : row.credits, date: row.created_at,
    })),
    ...check(jobs).map((row) => ({
      kind: "usage", label: "Game generation", credits: -row.spent_paid_credits,
      date: row.created_at,
    })),
  ].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 12);
  res.json(entries.map((row, index) => ({ ...row, id: row.date + ":" + index })));
});
app.get("/games", async (req, res) =>
  res.json(
    check(
      await db
        .from("created_games")
        .select("*")
        .eq("user_id", req.user.id)
        .order("updated_at", { ascending: false })
    )
  )
);
app.patch("/games/:id", async (req, res) => {
  if (!uuid(req.params.id) || typeof req.body.saved !== "boolean")
    return res.status(400).json({ error: "Invalid game." });
  const game = check(
    await db
      .from("created_games")
      .update({ saved: req.body.saved })
      .eq("id", req.params.id)
      .eq("user_id", req.user.id)
      .select()
      .maybeSingle()
  );
  if (!game) return res.status(404).json({ error: "Game not found." });
  res.json(game);
});
const running = new Set();
async function run(job) {
  if (running.has(job.id)) return;
  running.add(job.id);
  try {
    const claimed = check(
      await db
        .from("game_jobs")
        .update({ worker_claimed: true })
        .eq("id", job.id)
        .eq("status", "pending")
        .eq("worker_claimed", false)
        .select("id")
        .maybeSingle()
    );
    if (!claimed) return;
    const old = job.game_id
      ? check(
          await db
            .from("created_games")
            .select("html")
            .eq("id", job.game_id)
            .eq("user_id", job.user_id)
            .single()
        )
      : null;
    if (job.generation_provider === "anthropic") {
      if (!legacyKey) throw new Error("Legacy generation disabled");
      const game = await generateLegacyGame(job.prompt, old?.html, {
        key: legacyKey,
        model: process.env.ANTHROPIC_MODEL || "claude-sonnet-4-6",
      });
      check(await db.rpc("complete_game_job", {
        jid: job.id, game_title: game.title, game_html: game.html,
      }));
      return;
    }
    const game = await generateGame(job.prompt, old?.html, {
      key: OPENAI_API_KEY,
      paidLimit: job.reserved_paid_credits,
    });
    check(
      await db.rpc("complete_metered_game_job", {
        jid: job.id,
        game_title: game.title,
        game_html: game.html,
        provider_cost: game.providerCostNanoUsd,
      })
    );
  } catch (e) {
    console.error("Generation failed", job.id, e.message);
    await db.rpc("fail_game_job", {
      jid: job.id,
      reason: e.message?.startsWith("CONTENT_REFUSED")
        ? "This request can’t be created. Try a different idea. Any reserved credits were returned."
        : e.message === "GAME_TOO_LARGE"
        ? "This game is too large to revise. Any reserved credits were returned."
        : e.message === "CREDIT_LIMIT_TOO_LOW"
        ? "This build needs a higher credit limit. Your credits were returned."
        : "Couldn’t finish this game. Any reserved credits were returned.",
    });
  } finally {
    running.delete(job.id);
  }
}
app.post("/generateGame", (req, res) =>
  legacyKey ? startGeneration(req, res, "anthropic")
    : res.status(428).json({ error: "Update Poop Games and allow OpenAI to create games." })
);
app.post("/generateOpenAIGame", (req, res) => startGeneration(req, res, "openai"));

async function startGeneration(req, res, provider) {
  const { requestId, gameId = null, prompt, aiProvider, paidCreditLimit } = req.body;
  if (provider === "openai" && aiProvider !== "openai")
    return res.status(428).json({ error: "Update Poop Games and allow OpenAI to create games." });
  if (
    !uuid(requestId) ||
    (gameId !== null && !uuid(gameId)) ||
    typeof prompt !== "string" ||
    !prompt.trim() ||
    prompt.length > 12000
  )
    return res
      .status(400)
      .json({ error: "Enter a prompt up to 12,000 characters." });
  const { data: existing, error: lookupError } = await db
    .from("game_jobs")
    .select("*")
    .eq("id", requestId)
    .eq("user_id", req.user.id)
    .maybeSingle();
  if (lookupError) throw lookupError;
  if (existing) {
    if (existing.generation_provider !== provider)
      return res.status(409).json({ error: "Start a new request for this AI provider." });
    if (existing.status === "pending") void run(existing);
    return res.status(202).json(existing);
  }
  const reservation = { uid: req.user.id, jid: requestId, gid: gameId, instruction: prompt };
  const { data: job, error } = provider === "anthropic"
    ? await db.rpc("reserve_game_job", reservation)
    : await db.rpc("reserve_metered_game_job", {
      ...reservation,
      paid_limit: Number.isInteger(paidCreditLimit) &&
        paidCreditLimit >= MIN_PAID_CREDITS && paidCreditLimit <= PAID_CREDIT_LIMIT
        ? paidCreditLimit : 0,
    });
  if (error) return res.status(409).json({ error: error.message });
  if (job.generation_provider !== provider)
    return res.status(409).json({ error: "Start a new request for this AI provider." });
  if (job.status === "pending") void run(job);
  res.status(202).json(job);
}
app.get("/jobs", async (req, res) =>
  res.json(
    check(
      await db
        .from("game_jobs")
        .select("*")
        .eq("user_id", req.user.id)
        .order("created_at", { ascending: false })
        .limit(1)
    )
  )
);
app.get("/jobs/:id", async (req, res) => {
  if (!uuid(req.params.id))
    return res.status(400).json({ error: "Invalid request." });
  const job = check(
    await db
      .from("game_jobs")
      .select("*")
      .eq("id", req.params.id)
      .eq("user_id", req.user.id)
      .maybeSingle()
  );
  if (!job) return res.status(404).json({ error: "Request not found." });
  res.json(job);
});
app.delete("/account", async (req, res) => {
  check(await db.auth.admin.deleteUser(req.user.id));
  res.json({ ok: true });
});
app.use((err, req, res, _next) => {
  console.error("Request failed", req.path, err.message);
  res
    .status(err.status === 413 ? 413 : 500)
    .json({ error: "Couldn’t complete the request. Please try again." });
});
app.listen(process.env.PORT || 3000, "0.0.0.0");

if (store) startCreditConfirmationWorker(db, {
  appName: "Poop on Your Phone", table: "game_credit_purchases",
  key: process.env.CREDIT_EMAIL_API_KEY, sender: process.env.CREDIT_EMAIL_FROM,
});
