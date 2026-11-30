import { useCallback, useEffect, useRef, useState } from "react";
import { NativeModule, requireOptionalNativeModule } from "expo";
import { api } from "./client";

const packs = new Map([
  ["com.forreallabs.dailycrossword.credits.small", 200],
  ["com.forreallabs.dailycrossword.credits.large", 1000],
]);

type Purchase = {
  id: string;
  productId: string;
  accountId: string;
  receipt: string;
};

declare class CreditStore extends NativeModule<{
  purchaseUpdated: (purchase: Purchase) => void;
}> {
  products(ids: string[]): Promise<{ id: string; displayPrice: string }[]>;
  purchase(id: string, accountId: string): Promise<Purchase | null>;
  unfinished(): Promise<Purchase[]>;
  finish(id: string): Promise<void>;
}

const store = requireOptionalNativeModule<CreditStore>("AnythingCreditStore");

export function useCreditStore(
  userId: string | undefined,
  enabled: boolean,
  refresh: () => Promise<void>
) {
  const [products, setProducts] = useState<{ id: string; label: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const processing = useRef(new Set<string>());
  const purchaseInFlight = useRef(false);
  const currentUser = useRef(userId);
  currentUser.current = userId;

  const redeem = useCallback(async (purchase: Purchase) => {
    if (!store || !packs.has(purchase.productId) || !userId ||
        currentUser.current !== userId || purchase.accountId !== userId ||
        processing.current.has(purchase.id)) return;
    processing.current.add(purchase.id);
    try {
      await api("/credits/redeem", { transaction: purchase.receipt });
      await store.finish(purchase.id);
      await refresh();
    } finally {
      processing.current.delete(purchase.id);
    }
  }, [refresh, userId]);

  const sync = useCallback(async () => {
    if (!store) return;
    setError("");
    try {
      await Promise.all((await store.unfinished()).map(redeem));
    } catch {
      setError("Couldn’t sync your credits. Try again.");
    }
  }, [redeem]);

  useEffect(() => {
    setProducts([]);
    setError("");
    if (!enabled || !userId) return;
    if (!store) {
      setError("Credit packs are temporarily unavailable.");
      return;
    }
    let active = true;
    const updates = store.addListener("purchaseUpdated", (purchase) => {
      void redeem(purchase).catch(() => {
        if (active) setError("Couldn’t add your credits. Tap Sync purchases to retry.");
      });
    });
    void sync();
    void store.products([...packs.keys()]).then((items) => {
      if (active) setProducts(items.filter((item) => packs.has(item.id)).map((item) => ({
        id: item.id, label: `${packs.get(item.id)?.toLocaleString()} credits · ${item.displayPrice}`,
      })));
    }).catch(() => {
      if (active) setError("Credit packs are temporarily unavailable.");
    });
    return () => { active = false; updates.remove(); };
  }, [enabled, redeem, sync, userId]);

  async function buy(productId: string) {
    if (!enabled || !store || !userId || purchaseInFlight.current) return;
    purchaseInFlight.current = true;
    setError("");
    setBusy(true);
    try {
      const purchase = await store.purchase(productId, userId);
      if (purchase) await redeem(purchase);
    } catch {
      setError("Couldn’t complete the purchase. Tap Sync purchases to retry.");
    } finally {
      purchaseInFlight.current = false;
      setBusy(false);
    }
  }

  return { products, busy, error, buy, sync };
}
