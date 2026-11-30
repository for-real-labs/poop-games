import { readFileSync } from "node:fs";
import { Environment, SignedDataVerifier, VerificationStatus } from "@apple/app-store-server-library";

const PACKS = new Map([
  ["com.forreallabs.dailycrossword.credits.small", 200],
  ["com.forreallabs.dailycrossword.credits.large", 1000],
]);

export function purchaseDetails(transaction) {
  const amount = PACKS.get(transaction.productId);
  if (!amount || transaction.type !== "Consumable" || transaction.quantity !== 1 ||
      typeof transaction.transactionId !== "string" ||
      !/^\d{1,30}$/.test(transaction.transactionId) ||
      typeof transaction.appAccountToken !== "string" ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(transaction.appAccountToken))
    throw new Error("Unsupported credit purchase");

  return {
    store_environment: transaction.environment,
    purchase_id: transaction.transactionId,
    uid: transaction.appAccountToken.toLowerCase(),
    sku: transaction.productId,
    amount,
  };
}

export function createStoreVerifier(sandbox) {
  const environment = sandbox ? Environment.SANDBOX : Environment.PRODUCTION;
  const root = readFileSync(new URL("./AppleRootCA-G3.cer", import.meta.url));
  return new SignedDataVerifier([root], true, environment, "com.forreallabs.dailycrossword", 6826699052);
}

export function createReviewStoreVerifier({ sandboxOnly, acceptReviewSandbox }) {
  const primary = createStoreVerifier(sandboxOnly);
  if (sandboxOnly || !acceptReviewSandbox) return primary;
  const sandbox = createStoreVerifier(true);
  return {
    async verifyAndDecodeTransaction(payload) {
      return verifyForEitherEnvironment("verifyAndDecodeTransaction", payload);
    },
    async verifyAndDecodeNotification(payload) {
      return verifyForEitherEnvironment("verifyAndDecodeNotification", payload);
    },
  };

  async function verifyForEitherEnvironment(method, payload) {
    try {
      return await primary[method](payload);
    } catch (error) {
      if (![VerificationStatus.INVALID_ENVIRONMENT, VerificationStatus.INVALID_APP_IDENTIFIER]
        .includes(error?.status)) throw error;
      return sandbox[method](payload);
    }
  }
}
