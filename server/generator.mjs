export const SYSTEM = `Build the user's playable game as a complete HTML document with inline CSS and JavaScript. Support any requested genre or mechanics, 2D or 3D. Use Three.js via pinned HTTPS CDN ES modules and an import map when requested. There is no template or engine restriction. The game runs in a mobile WebView: provide responsive touch controls, a start/restart flow, and fit the viewport. Include viewport metadata. The iframe has an opaque origin: browser localStorage and IndexedDB are unavailable; keep gameplay state in memory. Remote assets and libraries may be loaded over HTTPS. Return the entire working document, never a patch. When revising, preserve existing functionality unless the user requests changes. Avoid sexual, hateful, exploitative, or illegal content. Never collect credentials or personal data. Return a short title and complete HTML with a null refusal. If refusing, return a brief reason and empty title and HTML. You have no shell, browser, or agent harness.`;
export const MODEL = "gpt-6.2-sol";
export const PAID_CREDIT_LIMIT = 130;
export const MIN_PAID_CREDITS = 10;
const MAX_OUTPUT_TOKENS = 24000;
const MAX_INPUT_BYTES = 160000;

const GAME_FORMAT = {
  type: "json_schema",
  name: "deliver_game",
  strict: true,
  schema: {
    type: "object",
    properties: {
      title: { type: "string" },
      html: { type: "string" },
      refusal: { type: ["string", "null"] },
    },
    required: ["title", "html", "refusal"],
    additionalProperties: false,
  },
};

// Standard, short-context Sol rates in tenths of a dollar per million tokens.
export function usageCost(usage) {
  const input = usage?.input_tokens;
  const output = usage?.output_tokens;
  const cached = usage?.input_tokens_details?.cached_tokens ?? 0;
  const written = usage?.input_tokens_details?.cache_write_tokens ?? 0;
  if (![input, output, cached, written].every((n) => Number.isSafeInteger(n) && n >= 0) ||
      input === 0 || output === 0 || cached + written > input ||
      input > MAX_INPUT_BYTES || output > MAX_OUTPUT_TOKENS)
    throw new Error("Invalid OpenAI usage");
  const tenths = (input - cached - written) * 20 + cached + written * 25 + output * 100;
  return {
    providerCostNanoUsd: tenths * 100,
  };
}

export async function generateGame(prompt, previous, { key, paidLimit = 0, fetcher = fetch }) {
  const input = previous
    ? `Current game source:\n${previous}\n\nRequested change:\n${prompt}`
    : prompt;
  // A byte bound plus protocol overhead also limits revisions with very large source.
  const inputBound = Buffer.byteLength(SYSTEM + input + JSON.stringify(GAME_FORMAT)) + 1000;
  if (inputBound > MAX_INPUT_BYTES) throw new Error("GAME_TOO_LARGE");
  const outputLimit = paidLimit
    ? Math.min(MAX_OUTPUT_TOKENS, Math.floor((paidLimit * 5000000 - inputBound * 2500) / 10000))
    : MAX_OUTPUT_TOKENS;
  if (outputLimit < 4000) throw new Error("CREDIT_LIMIT_TOO_LOW");

  const response = await fetcher("https://api.openai.com/v1/responses", {
    method: "POST",
    signal: AbortSignal.timeout(480000),
    headers: {
      "content-type": "application/json",
      authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({
      model: MODEL,
      instructions: SYSTEM,
      input,
      max_output_tokens: outputLimit,
      reasoning: { effort: "medium" },
      service_tier: "default",
      prompt_cache_options: { ttl: "30m" },
      store: false,
      text: { format: GAME_FORMAT },
    }),
  });
  if (!response.ok) throw new Error(`AI service returned ${response.status}`);
  const data = await response.json();
  const content = data.output?.filter((item) => item.type === "message")
    .flatMap((item) => item.content ?? []) ?? [];
  if (content.some((item) => item.type === "refusal"))
    throw new Error("CONTENT_REFUSED");
  const incomplete = "The game response was incomplete. Please try again.";
  if (data.status !== "completed") throw new Error(incomplete);
  let game;
  try {
    game = JSON.parse(content.filter((item) => item.type === "output_text")
      .map((item) => item.text).join(""));
  } catch {
    throw new Error(incomplete);
  }
  if (game?.refusal) throw new Error("CONTENT_REFUSED");
  if (typeof game?.html !== "string" || !game.html.trim() ||
      typeof game.title !== "string" || !game.title.trim() || game.html.length > 1500000)
    throw new Error(incomplete);
  return { title: game.title.slice(0, 100), html: game.html, ...usageCost(data.usage) };
}

export function allowedUser(user, appleOnly = true) {
  return (
    !!user &&
    !user.is_anonymous &&
    !!user.email_confirmed_at &&
    (!appleOnly ||
      user.app_metadata?.provider === "apple" ||
      !!user.app_metadata?.providers?.includes("apple"))
  );
}
