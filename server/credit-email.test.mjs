import test from "node:test";
import assert from "node:assert/strict";
import { sendCreditConfirmation } from "./credit-email.mjs";

test("confirmation identifies the pack and deduplicates by app and transaction", async () => {
  let call;
  await sendCreditConfirmation({
    appName: "Sample Games", sender: "Sample Games <billing@example.com>", key: "test",
    email: "buyer@example.com", transaction: "123", credits: 1000,
    fetcher: async (url, options) => {
      call = { url, ...options };
      return { ok: true };
    },
  });
  const body = JSON.parse(call.body);
  assert.equal(call.url, "https://api.resend.com/emails");
  assert.equal(call.headers["idempotency-key"], "credit-pack/Sample-Games/123");
  assert.deepEqual(body.to, ["buyer@example.com"]);
  assert.match(body.subject, /1,000 credits added/);
});

test("failed deliveries return a retryable error without inspecting the response body", async () => {
  await assert.rejects(() => sendCreditConfirmation({
    appName: "Sample Games", sender: "billing@example.com", key: "test",
    email: "buyer@example.com", transaction: "123", credits: 200,
    fetcher: async () => ({ ok: false, status: 503 }),
  }), /confirmation email service returned 503/i);
});
