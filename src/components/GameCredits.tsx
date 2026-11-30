import { useEffect, useState } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { api } from "../studio/client";
import type { Studio } from "../studio/useStudio";
import { useCreditStore } from "../studio/useCreditStore";
import { colors, fonts } from "../theme";
import { Button } from "./Button";

type Entry = { id: string; label: string; credits: number; kind: "usage" | "purchase" | "refund" };

export function GameCredits({ studio }: { studio: Studio }) {
  const [open, setOpen] = useState(false);
  const [activity, setActivity] = useState<Entry[] | null>(null);
  const [historyError, setHistoryError] = useState(false);
  const account = studio.account;
  const userId = studio.session?.user.id;
  const enabled = !!account?.store_enabled && !account.unlimited && Platform.OS === "ios";
  const store = useCreditStore(userId, enabled, studio.refresh);

  useEffect(() => {
    if (!open || !userId) return;
    let current = true;
    setActivity(null);
    setHistoryError(false);
    void api<Entry[]>("/credits/activity")
      .then((entries) => { if (current) setActivity(entries); })
      .catch(() => { if (current) setHistoryError(true); });
    return () => { current = false; };
  }, [open, userId, account?.paid_credits, studio.job?.status]);

  if (!userId || !account) return null;
  return (
    <View style={s.panel}>
      <Text style={s.balance} accessibilityLiveRegion="polite">
        {account.unlimited ? "Unlimited credits" : `${Math.max(0, account.paid_credits ?? 0).toLocaleString()} credits available`}
      </Text>
      {!account.unlimited && <Text style={s.note}>{account.credits} free builds remaining</Text>}
      <Button quiet label={open ? "Hide credits and usage" : enabled ? "Buy credits & see usage" : "Credit usage"} onPress={() => setOpen(!open)} />
      {open && (
        <>
          {enabled && store.products.map((pack) => (
            <Button key={pack.id} label={`Buy ${pack.label}`} disabled={store.busy} onPress={() => void store.buy(pack.id)} />
          ))}
          {enabled && <Button quiet label="Sync purchases" onPress={() => void store.sync()} />}
          {!!store.error && <Text style={s.error} accessibilityRole="alert">{store.error}</Text>}
          <Text style={s.balance}>Recent credit activity</Text>
          {activity?.map((entry) => (
            <Text key={entry.id} style={s.note}>
              {entry.label} · {entry.credits > 0 ? "+" : ""}{entry.credits.toLocaleString()} credits
            </Text>
          ))}
          {historyError && <Text style={s.error}>Couldn’t load credit activity.</Text>}
          {!historyError && !activity?.length && <Text style={s.note}>{activity ? "No paid activity yet." : "Loading…"}</Text>}
        </>
      )}
    </View>
  );
}

const s = StyleSheet.create({
  panel: { backgroundColor: colors.surface, borderRadius: 16, padding: 14, gap: 6 },
  balance: { fontFamily: fonts.bold, fontSize: 16, color: colors.ink },
  note: { fontFamily: fonts.body, fontSize: 14, lineHeight: 21, color: colors.muted },
  error: { fontFamily: fonts.body, fontSize: 14, color: colors.error },
});
