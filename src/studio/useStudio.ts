import { useState, useEffect, useRef, useCallback } from "react";
import { AppState, Alert } from "react-native";
import AsyncStorage from "@react-native-async-storage/async-storage";
import type { Session } from "@supabase/supabase-js";
import * as Apple from "expo-apple-authentication";
import * as Crypto from "expo-crypto";
import { auth, api, ApiError, CreatedGame, Job, Account } from "./client";
export function useStudio() {
  const [session, setSession] = useState<Session | null>(null);
  const [games, setGames] = useState<CreatedGame[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const user = useRef<string | undefined>(undefined);
  const lock = useRef(false);
  const refresh = useCallback(async () => {
    const uid = user.current;
    if (!uid) return;
    // Fetch status first so a completed job is always followed by its latest source.
    const j = await api<Job[]>("/jobs");
    const [g, a] = await Promise.all([
      api<CreatedGame[]>("/games"),
      api<Account>("/me"),
    ]);
    if (uid !== user.current) return;
    setGames(g);
    setAccount(a);
    setJob(j[0] ?? null);
    await AsyncStorage.setItem(`studio.games.${uid}`, JSON.stringify(g));
  }, []);
  useEffect(() => {
    if (!auth) return;
    void auth.auth.getSession().then(({ data }) => setSession(data.session));
    const { data } = auth.auth.onAuthStateChange((_event, s) => setSession(s));
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") {
        auth?.auth.startAutoRefresh();
        void refresh().catch(() => {});
      } else auth?.auth.stopAutoRefresh();
    });
    return () => {
      data.subscription.unsubscribe();
      sub.remove();
    };
  }, [refresh]);
  useEffect(() => {
    user.current = session?.user.id;
    setGames([]);
    setAccount(null);
    setJob(null);
    setError("");
    const uid = session?.user.id;
    if (!uid) return;
    void (async () => {
      try {
        const cached = await AsyncStorage.getItem(`studio.games.${uid}`);
        if (cached && user.current === uid) setGames(JSON.parse(cached));
      } catch {}
      try {
        await refresh();
      } catch (e) {
        if (user.current === uid) setError((e as Error).message);
      }
    })();
  }, [session?.user.id, refresh]);
  useEffect(() => {
    if (job?.status !== "pending") return;
    const timer = setInterval(() => void refresh().catch(() => {}), 2500);
    return () => clearInterval(timer);
  }, [job?.status, refresh]);
  async function signIn() {
    if (!auth) return;
    setError("");
    setBusy(true);
    try {
      const nonce = Crypto.randomUUID();
      const hashed = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        nonce
      );
      const credential = await Apple.signInAsync({
        requestedScopes: [
          Apple.AppleAuthenticationScope.EMAIL,
          Apple.AppleAuthenticationScope.FULL_NAME,
        ],
        nonce: hashed,
      });
      if (!credential.identityToken)
        throw new Error("Apple didn’t return a sign-in token.");
      const { error } = await auth.auth.signInWithIdToken({
        provider: "apple",
        token: credential.identityToken,
        nonce,
      });
      if (error) throw error;
    } catch (e) {
      if ((e as { code?: string }).code !== "ERR_REQUEST_CANCELED")
        setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function generate(prompt: string, gameId?: string) {
    if (lock.current || job?.status === "pending") return;
    lock.current = true;
    setBusy(true);
    setError("");
    const uid = user.current;
    // Persist the request ID before sending so a lost response can be retried without another charge.
    const requestKey = `studio.request.${uid}`;
    try {
      if (!account || account.ai_provider !== "openai")
        throw new Error("AI creation is temporarily unavailable. Try again later.");
      const consentKey = `studio.ai-consent.openai.${uid}`;
      if (!(await AsyncStorage.getItem(consentKey))) {
        const allowed = await new Promise<boolean>((resolve) =>
          Alert.alert(
            "Share with OpenAI?",
            "To build or revise your game, your prompt and existing game code are sent to OpenAI. This includes any personal information you put in them. Your prompts and games are saved to your account in Supabase. Your Apple account credentials are never sent to OpenAI.",
            [
              {
                text: "Cancel",
                style: "cancel",
                onPress: () => resolve(false),
              },
              { text: "Allow & create", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) }
          )
        );
        if (!allowed) return;
        await AsyncStorage.setItem(consentKey, "v1");
      }
      const stored = await AsyncStorage.getItem(requestKey);
      const previous = stored ? JSON.parse(stored) : null;
      const retry = previous?.aiProvider === "openai" &&
        previous.prompt === prompt && previous.gameId === (gameId ?? null);
      let paidCreditLimit = 0;
      if (!retry && account && !account.unlimited && account.credits === 0) {
        paidCreditLimit = Math.min(account.paid_credit_limit ?? 0, account.paid_credits ?? 0);
        if (paidCreditLimit < (account.min_paid_credits ?? 10))
          throw new Error("Buy credits above to keep creating.");
        const confirmed = await new Promise<boolean>((resolve) =>
          Alert.alert(
            "Use paid credits?",
            `This request can use up to ${paidCreditLimit} credits. You’ll pay for the AI used when the game is ready.`,
            [
              { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
              { text: "Continue", onPress: () => resolve(true) },
            ],
            { cancelable: true, onDismiss: () => resolve(false) }
          )
        );
        if (!confirmed) return;
      }
      if (user.current !== uid) return;
      const payload = retry ? previous : {
        requestId: Crypto.randomUUID(), prompt, gameId: gameId ?? null,
        aiProvider: "openai", paidCreditLimit,
      };
      await AsyncStorage.setItem(requestKey, JSON.stringify(payload));
      const result = await api<Job>("/generateOpenAIGame", payload);
      if (user.current === uid) setJob(result);
      await AsyncStorage.removeItem(requestKey);
      await refresh();
    } catch (e) {
      if (e instanceof ApiError && [400, 403, 409, 428].includes(e.status))
        await AsyncStorage.removeItem(requestKey).catch(() => {});
      if (user.current === uid) setError((e as Error).message);
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function save(game: CreatedGame, saved = true) {
    setError("");
    try {
      await api(`/games/${game.id}`, { saved }, "PATCH");
      await refresh();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }
  async function withdrawConsent() {
    await AsyncStorage.removeItem(`studio.ai-consent.openai.${user.current}`);
    Alert.alert(
      "Permission withdrawn",
      "We’ll ask again before sending another prompt to OpenAI."
    );
  }
  async function signOut() {
    const result = await auth?.auth.signOut();
    if (result?.error) setError(result.error.message);
  }
  async function deleteAccount() {
    try {
      await api("/account", undefined, "DELETE");
      await AsyncStorage.removeItem(`studio.games.${user.current}`);
      await auth?.auth.signOut({ scope: "local" });
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return {
    session,
    games,
    account,
    job,
    error,
    busy,
    signIn,
    signOut,
    generate,
    save,
    refresh,
    deleteAccount,
    withdrawConsent,
  };
}
export type Studio = ReturnType<typeof useStudio>;
