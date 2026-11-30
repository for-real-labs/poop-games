const LIMIT = 10;
const RETRY_MS = 5 * 60 * 1000;
const WINDOW_MS = 23 * 60 * 60 * 1000;

export async function sendCreditConfirmation({ appName, sender, key, email, transaction, credits, fetcher = fetch }) {
  const amount = credits.toLocaleString("en-US");
  const response = await fetcher("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": `credit-pack/${appName.replaceAll(" ", "-")}/${transaction}`,
    },
    body: JSON.stringify({
      from: sender,
      to: [email],
      subject: `${appName}: ${amount} credits added`,
      text: `${amount} credits were added to your ${appName} account. Open the AI studio to see your balance, recent usage, and credit packs. Apple provides the payment receipt.`,
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`Confirmation email service returned ${response.status}`);
}

export function startCreditConfirmationWorker(db, { appName, table, key, sender }) {
  if (!key || !sender) return;
  const eligible = (query) => query.eq("environment", "Production")
    .eq("refunded", false).is("confirmation_sent_at", null).not("user_id", "is", null);
  let running = false;
  async function tick() {
    if (running) return;
    running = true;
    try {
      const now = new Date();
      const cutoff = new Date(now.getTime() - WINDOW_MS);
      const retry = new Date(now.getTime() + RETRY_MS);
      const { data: rows, error } = await eligible(db.from(table).select("transaction_id"))
        .gte("created_at", cutoff.toISOString())
        .lte("confirmation_next_attempt_at", now.toISOString()).limit(LIMIT);
      if (error) throw error;
      for (const row of rows) {
        try {
          const { data: purchase, error: claimError } = await eligible(
            db.from(table).update({ confirmation_next_attempt_at: retry.toISOString() })
          ).eq("transaction_id", row.transaction_id)
            .lte("confirmation_next_attempt_at", now.toISOString())
            .select("user_id,credits").maybeSingle();
          if (claimError) throw claimError;
          if (!purchase) continue;
          const { data: recipient, error: userError } = await db.auth.admin.getUserById(purchase.user_id);
          if (userError) throw userError;
          if (!recipient.user?.email || !recipient.user.email_confirmed_at) continue;
          await sendCreditConfirmation({
            appName, sender, key, email: recipient.user.email,
            transaction: row.transaction_id, credits: purchase.credits,
          });
          const { error: saveError } = await db.from(table)
            .update({ confirmation_sent_at: new Date().toISOString() })
            .eq("environment", "Production").eq("transaction_id", row.transaction_id);
          if (saveError) throw saveError;
        } catch {
          console.warn("Credit confirmation will retry");
        }
      }
    } catch {
      console.warn("Credit confirmation queue unavailable");
    } finally {
      running = false;
    }
  }
  const timer = setInterval(() => void tick(), 30_000);
  timer.unref();
  void tick();
}
