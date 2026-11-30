import test from "node:test";
import assert from "node:assert/strict";
import { generateGame, allowedUser, usageCost } from "./generator.mjs";

test("only verified Apple accounts can generate", () => {
  assert.equal(allowedUser(null), false);
  assert.equal(allowedUser({
    email_confirmed_at: "now", app_metadata: { provider: "email" },
  }), false);
  assert.equal(allowedUser({
    is_anonymous: true, email_confirmed_at: "now", app_metadata: { provider: "apple" },
  }), false);
  assert.equal(allowedUser({
    email_confirmed_at: "now", app_metadata: { provider: "apple" },
  }), true);
});

const usage = { input_tokens: 1000, output_tokens: 1000,
  input_tokens_details: { cached_tokens: 500, cache_write_tokens: 100 } };
const response = (app, status = "completed") => ({
  ok: true,
  json: async () => ({
    status, usage,
    output: [{ type: "reasoning" },
      { type: "message", content: [{ type: "output_text", text: JSON.stringify(app) }] }],
  }),
});

test("revision sends source to Sol at standard speed with medium reasoning", async () => {
  const html = '<html><script type="module">import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.180.0/build/three.module.js";</script></html>';
  const result = await generateGame("Make it 3D", "old source", {
    key: "test",
    fetcher: async (url, args) => {
      const payload = JSON.parse(args.body);
      assert.equal(url, "https://api.openai.com/v1/responses");
      assert.equal(args.headers.authorization, "Bearer test");
      assert.equal(payload.model, "gpt-6.2-sol");
      assert.equal(payload.service_tier, "default");
      assert.equal(payload.reasoning.effort, "medium");
      assert.equal(payload.store, false);
      assert.deepEqual(payload.prompt_cache_options, { ttl: "30m" });
      assert.match(payload.input, /old source/);
      assert.match(payload.input, /Make it 3D/);
      return response({ title: "Moon", html, refusal: null });
    },
  });
  assert.deepEqual(result, { title: "Moon", html, providerCostNanoUsd: 11100000 });
});

test("truncated output and refusals fail without replacing a saved game", async () => {
  await assert.rejects(() => generateGame("app", null, {
    key: "test", fetcher: async () => response({ title: "Broken", html: "partial" }, "incomplete"),
  }), /incomplete/);
  await assert.rejects(() => generateGame("app", null, {
    key: "test", fetcher: async () => response({ refusal: "No" }),
  }), /CONTENT_REFUSED/);
});

test("metering validates usage and keeps the worst-case cost inside the hold", () => {
  assert.throws(() => usageCost({ input_tokens: 1, output_tokens: 1000,
    input_tokens_details: { cached_tokens: 2 } }), /Invalid OpenAI usage/);
  assert.throws(() => usageCost(undefined), /Invalid OpenAI usage/);
  assert.equal(usageCost({
    input_tokens: 160000, output_tokens: 24000,
    input_tokens_details: { cache_write_tokens: 160000 },
  }).providerCostNanoUsd, 640000000);
});



test("a smaller paid balance bounds output and a too-small revision skips the API", async () => {
  await generateGame("Simple game", null, {
    key: "test", paidLimit: 20,
    fetcher: async (_url, { body }) => {
      const limit = JSON.parse(body).max_output_tokens;
      assert.ok(limit >= 4000 && limit < 10000);
      return response({ title: "Simple", html: "<html></html>", refusal: null });
    },
  });
  await assert.rejects(() => generateGame("Revise", "x".repeat(60000), {
    key: "test", paidLimit: 20, fetcher: async () => assert.fail("Must not call OpenAI"),
  }), /CREDIT_LIMIT_TOO_LOW/);
});

test("verified StoreKit products map to the two advertised credit packs", async () => {
  const { purchaseDetails } = await import("./store.mjs");
  const receipt = {
    type: "Consumable", quantity: 1, transactionId: "123",
    appAccountToken: "00000000-0000-4000-8000-000000000001",
    environment: "Production",
  };
  for (const [suffix, amount] of [["small", 200], ["large", 1000]]) {
    assert.equal(purchaseDetails({
      ...receipt, productId: "com.forreallabs.dailycrossword.credits." + suffix,
    }).amount, amount);
  }
  assert.throws(() => purchaseDetails({
    ...receipt, productId: "com.forreallabs.anythingapp.credits.small",
  }));
});
