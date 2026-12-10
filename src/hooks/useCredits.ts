"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Session, User } from "@supabase/supabase-js";
import {
  fetchDemoModeConfigClient,
  getDefaultDemoModeConfigSnapshot,
  type DemoModePublicConfigSnapshot,
} from "@/lib/demo-config";
import {
  getDashscopeApiKey,
  getTokendanceApiKey,
  getTokendanceBaseUrl,
  getZenmuxApiKey,
  getModelSource,
  isTokenPayConnected,
  resetTokenPayStateForAuthChange,
  setTokenPayConnected,
} from "@/lib/api-keys";
import { clearGuestId, getGuestId, readGuestIdFromStorage } from "@/lib/demo-mode";
import { supabase } from "@/lib/supabase";
import {
  DAILY_BONUS_ENABLED,
  REFERRAL_BONUS_ENABLED,
  SPRING_CAMPAIGN_ENABLED,
} from "@/lib/welfare-config";
import { readReferralFromStorage, removeReferralFromStorage } from "@/lib/referral";
import type { SpringCampaignSnapshot } from "@/lib/spring-campaign";
import { fetchWithTimeout } from "@/lib/request-timeout";
import {
  buildGameStartIntentFingerprint,
  completeGameStartRequest as clearPendingGameStartRequest,
  GameStartPersistenceError,
  getOrCreateGameStartRequest,
  hasPendingGameStartRequest as readPendingGameStartRequest,
  runGameStartRequestWithRetry,
  shouldRetryGameStartRequest,
} from "@/lib/game-start-idempotency";

const REFERRAL_ENDPOINT = "/api/credits/referral";
const REDEEM_ENDPOINT = "/api/credits/redeem";
const SPRING_CAMPAIGN_ENDPOINT = "/api/credits/spring-login-bonus";
const JSON_CONTENT_TYPE = "application/json";
const DEMO_CONFIG_REFRESH_INTERVAL_MS = 60_000;
const CONSUME_CREDIT_TIMEOUT_MS = 15_000;
const AUTH_EVENT = {
  INITIAL_SESSION: "INITIAL_SESSION",
  PASSWORD_RECOVERY: "PASSWORD_RECOVERY",
  SIGNED_IN: "SIGNED_IN",
  SIGNED_OUT: "SIGNED_OUT",
} as const;

export type ConsumeCreditOptions = {
  createSession?: boolean;
  playerCount?: number;
  difficulty?: string;
  usedCustomKey?: boolean;
  modelUsed?: string;
  userEmail?: string | null;
  region?: string | null;
};

export type ConsumeCreditResult = {
  success: boolean;
  credits?: number;
  sessionId?: string | null;
  startRequestId?: string;
  idempotentReplay?: boolean;
  error?: string;
  code?: string;
  recoveryAction?: string;
  status?: number;
};

function buildStartIntentFingerprint(
  options: ConsumeCreditOptions,
  modelSource: ReturnType<typeof getModelSource>,
): string {
  return buildGameStartIntentFingerprint({
    createSession: options.createSession === true,
    difficulty: options.difficulty ?? null,
    modelSource,
    modelUsed: options.modelUsed ?? null,
    playerCount: options.playerCount ?? null,
    usedCustomKey: modelSource !== "project",
  });
}

export function useCredits() {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [projectCreditsState, setProjectCreditsState] = useState<{
    userId: string;
    credits: number;
  } | null>(null);
  const [creditsFetchedUserId, setCreditsFetchedUserId] = useState<string | null>(null);
  const [watchaBalance, setWatchaBalance] = useState({ userId: "", remaining: 0 });
  const creditsRequestVersion = useRef(0);
  const lastAuthUserIdRef = useRef<string | null>(null);
  const projectCredits =
    user && projectCreditsState?.userId === user.id ? projectCreditsState.credits : null;
  const credits = useMemo(() => projectCredits === null ? null : projectCredits
    + (watchaBalance.userId === user?.id ? watchaBalance.remaining : 0), [projectCredits, watchaBalance, user?.id]);
  const [demoConfig, setDemoConfig] = useState<DemoModePublicConfigSnapshot>(() =>
    getDefaultDemoModeConfigSnapshot()
  );
  const [demoConfigLoading, setDemoConfigLoading] = useState(true);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [guestId, setGuestId] = useState<string | null>(null);
  const [referralCode, setReferralCode] = useState<string | null>(null);
  const [totalReferrals, setTotalReferrals] = useState(0);
  const [loading, setLoading] = useState(true);
  const [isPasswordRecovery, setIsPasswordRecovery] = useState(false);
  const [dailyBonusClaimed, setDailyBonusClaimed] = useState<boolean | null>(null);
  const dailyBonusClaimedUserRef = useRef<string | null>(null);
  const springCampaignClaimedUserRef = useRef<string | null>(null);
  const [springCampaign, setSpringCampaign] = useState<SpringCampaignSnapshot | null>(null);

  const fetchCredits = useCallback(async () => {
    if (!user) return;
    const version = ++creditsRequestVersion.current;
    const isCurrent = () => version === creditsRequestVersion.current;
    setLoading(true);

    const { data, error } = await supabase
      .from("user_credits")
      .select("credits, referral_code, total_referrals")
      .eq("id", user.id)
      .single();

    if (!isCurrent()) return;
    const creditsRow = data as {
      credits: number;
      referral_code: string;
      total_referrals: number;
    } | null;
    if (!error && creditsRow) {
      setProjectCreditsState({ userId: user.id, credits: creditsRow.credits });
      setReferralCode(creditsRow.referral_code);
      setTotalReferrals(creditsRow.total_referrals);
    }

    try {
      const { data: { session: currentSession } } = await supabase.auth.getSession();
      if (!isCurrent()) return;
      if (!currentSession || currentSession.user.id !== user.id) throw new Error("Unauthorized");
      const response = await fetchWithTimeout("/api/watcha-pay/access", {
        headers: { Authorization: `Bearer ${currentSession.access_token}` }, cache: "no-store",
      }, 15_000);
      const payload = await response.json();
      if (!isCurrent()) return;
      const remaining = response.ok && payload.access === "granted"
        && Number.isSafeInteger(payload.remaining) && payload.remaining >= 0 ? payload.remaining : 0;
      setWatchaBalance({ userId: user.id, remaining });
    } catch {
      if (isCurrent()) setWatchaBalance({ userId: user.id, remaining: 0 });
    } finally {
      if (isCurrent()) {
        setCreditsFetchedUserId(user.id);
        setLoading(false);
      }
    }
  }, [user]);

  const refreshDemoConfig = useCallback(async (forceRefresh = false) => {
    const snapshot = await fetchDemoModeConfigClient(forceRefresh);
    setDemoConfig(snapshot);
    setIsDemoMode(snapshot.active);
    setGuestId(snapshot.active ? getGuestId() : null);
    setDemoConfigLoading(false);
    return snapshot;
  }, []);

  const consumeCredit = useCallback(async (options: ConsumeCreditOptions = {}): Promise<ConsumeCreditResult> => {
    if (isDemoMode) return { success: true };
    if (!session) return { success: false, error: "unauthorized", status: 401 };

    let modelSource: ReturnType<typeof getModelSource>;
    let startIntentFingerprint: string;
    let startRequestId: string;
    try {
      // 开局扣费前必须成功写入持久幂等键；不能用内存状态代替跨刷新保护。
      modelSource = getModelSource();
      startIntentFingerprint = buildStartIntentFingerprint(options, modelSource);
      startRequestId = getOrCreateGameStartRequest(
        session.user.id,
        startIntentFingerprint,
      );
    } catch (error) {
      if (error instanceof GameStartPersistenceError) {
        return {
          success: false,
          error: "Game start idempotency storage is unavailable",
          code: error.code,
          status: 503,
        };
      }
      return { success: false, error: "idempotency_storage_unavailable", status: 503 };
    }

    try {
      const customEnabled = modelSource === "custom";
      const headerApiKey = customEnabled ? getZenmuxApiKey() : "";
      const dashscopeApiKey = customEnabled ? getDashscopeApiKey() : "";
      const tokendanceApiKey = customEnabled ? getTokendanceApiKey() : "";
      const hasCustomKey = Boolean(headerApiKey || dashscopeApiKey || tokendanceApiKey);
      const tokenPayRequested = modelSource === "tokenpay" && isTokenPayConnected();
      const tokendanceBaseUrl = customEnabled ? getTokendanceBaseUrl() : "";
      const requestInit: RequestInit = {
        method: "POST",
        headers: {
          Authorization: `Bearer ${session.access_token}`,
          "Content-Type": JSON_CONTENT_TYPE,
          "Idempotency-Key": startRequestId,
          ...(headerApiKey ? { "X-Zenmux-Api-Key": headerApiKey } : {}),
          ...(dashscopeApiKey ? { "X-Dashscope-Api-Key": dashscopeApiKey } : {}),
          ...(tokendanceApiKey ? { "X-Tokendance-Api-Key": tokendanceApiKey } : {}),
          ...(tokendanceApiKey && tokendanceBaseUrl
            ? { "X-Tokendance-Base-Url": tokendanceBaseUrl }
            : {}),
          ...(tokenPayRequested ? { "X-TokenPay-Mode": "true" } : {}),
        },
        body: JSON.stringify({
          ...options,
          usedCustomKey: tokenPayRequested || hasCustomKey,
        }),
      };

      const res = await runGameStartRequestWithRetry(
        () =>
          fetchWithTimeout("/api/credits/consume", requestInit, CONSUME_CREDIT_TIMEOUT_MS),
        2,
      );

      if (!res.ok) {
        let payload: {
          campaign?: SpringCampaignSnapshot;
          error?: unknown;
          code?: unknown;
          recoveryAction?: unknown;
        } = {};
        try {
          payload = await res.json() as typeof payload;
          if (payload.campaign) {
            setSpringCampaign(payload.campaign);
          }
        } catch {
          // no-op
        }
        if (!shouldRetryGameStartRequest(res.status)) {
          clearPendingGameStartRequest(session.user.id, startRequestId);
        }
        return {
          success: false,
          startRequestId,
          status: res.status,
          error: typeof payload.error === "string" ? payload.error : `request_failed_${res.status}`,
          code: typeof payload.code === "string" ? payload.code : undefined,
          recoveryAction:
            typeof payload.recoveryAction === "string" ? payload.recoveryAction : undefined,
        };
      }

      const payload = (await res.json()) as {
        credits: number;
        campaign?: SpringCampaignSnapshot;
        sessionId?: string | null;
        idempotentReplay?: boolean;
        watchaPayRemaining?: number;
      };
      if (options.createSession && !payload.sessionId) {
        return {
          success: false,
          startRequestId,
          error: "missing_game_session",
          status: 502,
        };
      }
      setProjectCreditsState({ userId: session.user.id, credits: payload.credits });
      if (Number.isSafeInteger(payload.watchaPayRemaining) && Number(payload.watchaPayRemaining) >= 0) {
        setWatchaBalance({ userId: session.user.id, remaining: Number(payload.watchaPayRemaining) });
      }
      if (payload.campaign) {
        setSpringCampaign(payload.campaign);
      }
      return {
        success: true,
        credits: payload.credits,
        sessionId: payload.sessionId ?? null,
        startRequestId,
        idempotentReplay: payload.idempotentReplay === true,
      };
    } catch (error) {
      return {
        success: false,
        startRequestId,
        error: error instanceof Error ? error.message : "network_error",
      };
    }
  }, [isDemoMode, session]);

  const completeGameStartRequest = useCallback((requestId: string | undefined) => {
    if (!requestId || !session?.user.id) return true;
    const cleared = clearPendingGameStartRequest(session.user.id, requestId);
    if (!cleared) {
      console.warn("[credits] Failed to clear completed game-start idempotency key");
    }
    return cleared;
  }, [session]);

  const hasPendingGameStartRequest = useCallback((options: ConsumeCreditOptions) => {
    if (!session?.user.id) return false;
    try {
      return readPendingGameStartRequest(
        session.user.id,
        buildStartIntentFingerprint(options, getModelSource()),
      );
    } catch {
      // 这里只用于是否展示低余额弹窗；按“可能存在待恢复请求”处理，
      // 真正扣费前仍会严格检查持久化存储并 fail closed。
      return true;
    }
  }, [session]);

  const redeemCode = useCallback(async (code: string): Promise<{
    success: boolean;
    credits?: number;
    creditsGranted?: number;
    error?: string;
  }> => {
    if (!session) return { success: false, error: "unauthorized" };

    try {
      const res = await fetch(REDEEM_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": JSON_CONTENT_TYPE,
          Authorization: `Bearer ${session.access_token}`,
        },
        body: JSON.stringify({ code: code.trim() }),
      });

      const payload = (await res.json()) as {
        success?: boolean;
        credits?: number;
        creditsGranted?: number;
        error?: string;
      };

      if (!res.ok) {
        return { success: false, error: payload.error };
      }

      if (payload.credits !== undefined) {
        setProjectCreditsState({ userId: session.user.id, credits: payload.credits });
      }

      return {
        success: true,
        credits: payload.credits,
        creditsGranted: payload.creditsGranted,
      };
    } catch {
      return { success: false, error: "network_error" };
    }
  }, [session]);

  const signOut = useCallback(async () => {
    await supabase.auth.signOut();
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    setIsPasswordRecovery(false);
  }, []);

  const claimDailyBonus = useCallback(async (accessToken: string, userId: string): Promise<void> => {
    if (!DAILY_BONUS_ENABLED) return;
    if (dailyBonusClaimedUserRef.current === userId) return;
    dailyBonusClaimedUserRef.current = userId;

    try {
      const res = await fetch("/api/credits/daily-bonus", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!res.ok) return;

      const payload = (await res.json()) as {
        credits: number;
        bonusClaimed: boolean;
        bonusAmount?: number;
      };

      setProjectCreditsState({ userId, credits: payload.credits });
      setDailyBonusClaimed(payload.bonusClaimed);
    } catch {
      // Silently fail - daily bonus is not critical
    }
  }, []);

  const claimSpringCampaign = useCallback(async (accessToken: string, userId: string): Promise<void> => {
    if (!SPRING_CAMPAIGN_ENABLED) return;
    if (springCampaignClaimedUserRef.current === userId) return;
    springCampaignClaimedUserRef.current = userId;

    try {
      const res = await fetch(SPRING_CAMPAIGN_ENDPOINT, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${accessToken}`,
        },
      });

      if (!res.ok) return;

      const payload = (await res.json()) as { campaign?: SpringCampaignSnapshot };
      if (payload.campaign) {
        setSpringCampaign(payload.campaign);
      }
    } catch {
      // Silently fail - campaign is non-critical
    }
  }, []);

  const applyReferralCode = useCallback(async (accessToken: string): Promise<void> => {
    if (!REFERRAL_BONUS_ENABLED) {
      removeReferralFromStorage();
      return;
    }
    const referralCode = readReferralFromStorage();

    if (!referralCode) return;

    console.log("[Referral] Applying referral code:", referralCode);

    try {
      const res = await fetch(REFERRAL_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": JSON_CONTENT_TYPE,
          Authorization: `Bearer ${accessToken}`,
        },
        body: JSON.stringify({ referralCode }),
      });

      if (!res.ok) {
        console.warn("[Referral] API returned non-OK status:", res.status);
        return;
      }

      console.log("[Referral] Successfully applied referral code");

      removeReferralFromStorage();
    } catch (error) {
      console.error("[Referral] Failed to apply referral code:", error);
    }
  }, []);

  const handleAuthenticatedSession = useCallback(async (currentSession: Session): Promise<void> => {
    await applyReferralCode(currentSession.access_token);
    await Promise.all([
      claimDailyBonus(currentSession.access_token, currentSession.user.id),
      claimSpringCampaign(currentSession.access_token, currentSession.user.id),
    ]);
  }, [applyReferralCode, claimDailyBonus, claimSpringCampaign]);

  useEffect(() => {
    let cancelled = false;

    const runRefresh = async (forceRefresh = false) => {
      const snapshot = await refreshDemoConfig(forceRefresh);
      if (cancelled) return;
      setDemoConfig(snapshot);
      setIsDemoMode(snapshot.active);
      setGuestId(snapshot.active ? getGuestId() : null);
    };

    void runRefresh(true);

    const onFocus = () => {
      void runRefresh(true);
    };

    window.addEventListener("focus", onFocus);
    const timer = window.setInterval(() => {
      void runRefresh(true);
    }, DEMO_CONFIG_REFRESH_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.removeEventListener("focus", onFocus);
      window.clearInterval(timer);
    };
  }, [refreshDemoConfig]);

  useEffect(() => {
    let active = true;
    const deferredAuthTasks = new Set<number>();

    const deferAuthTask = (task: () => Promise<void>) => {
      const timeoutId = window.setTimeout(() => {
        deferredAuthTasks.delete(timeoutId);
        if (!active) return;
        void task().catch((error) => {
          console.error("[auth] deferred session task failed", error);
          if (active) setDemoConfigLoading(false);
        });
      }, 0);
      deferredAuthTasks.add(timeoutId);
    };

    setTokenPayConnected(false);
    void supabase.auth.getSession()
      .then(({ data: { session } }) => {
        if (!active) return;
        const nextUserId = session?.user.id ?? null;
        lastAuthUserIdRef.current = nextUserId;
        resetTokenPayStateForAuthChange(nextUserId);
        setSession(session);
        setUser(session?.user ?? null);
        if (session) {
          void handleAuthenticatedSession(session);
        }
      })
      .catch((error) => {
        console.error("[auth] failed to load initial session", error);
        if (!active) return;
        lastAuthUserIdRef.current = null;
        resetTokenPayStateForAuthChange(null);
        setSession(null);
        setUser(null);
      });

    const { data: { subscription } } = supabase.auth.onAuthStateChange(
      (event, session) => {
        const nextUserId = session?.user.id ?? null;
        if (event === AUTH_EVENT.SIGNED_OUT) {
          lastAuthUserIdRef.current = null;
          resetTokenPayStateForAuthChange(null);
        } else if (
          event === AUTH_EVENT.SIGNED_IN &&
          nextUserId !== lastAuthUserIdRef.current
        ) {
          lastAuthUserIdRef.current = nextUserId;
          resetTokenPayStateForAuthChange(nextUserId);
        } else if (nextUserId) {
          lastAuthUserIdRef.current = nextUserId;
        }
        setSession(session);
        setUser(session?.user ?? null);

        if (event === AUTH_EVENT.PASSWORD_RECOVERY) {
          setIsPasswordRecovery(true);
        }

        if (
          session
          && (event === AUTH_EVENT.SIGNED_IN || event === AUTH_EVENT.INITIAL_SESSION)
        ) {
          // Supabase auth listeners must return synchronously. Awaiting network
          // work here can hold the auth lock and make later getSession() calls
          // (including TokenPay) wait forever.
          deferAuthTask(async () => {
            const latestDemoConfig = await fetchDemoModeConfigClient(true);
            if (!active) return;
            setDemoConfig(latestDemoConfig);
            setIsDemoMode(latestDemoConfig.active);
            setGuestId(latestDemoConfig.active ? getGuestId() : null);
            setDemoConfigLoading(false);

            if (latestDemoConfig.active) {
              const previousGuestId = readGuestIdFromStorage();
              if (previousGuestId && session.user) {
                void migrateGuestSessions(previousGuestId, session.access_token).then(() => {
                  if (!active) return;
                  clearGuestId();
                  setGuestId(null);
                });
              }
            }

            await handleAuthenticatedSession(session);
          });
        }
      }
    );

    return () => {
      active = false;
      deferredAuthTasks.forEach((timeoutId) => window.clearTimeout(timeoutId));
      deferredAuthTasks.clear();
      subscription.unsubscribe();
    };
  }, [handleAuthenticatedSession]);

  useEffect(() => {
    const requestVersionRef = creditsRequestVersion;
    const timer = window.setTimeout(() => {
      if (user) {
        void fetchCredits();
        return;
      }

      dailyBonusClaimedUserRef.current = null;
      springCampaignClaimedUserRef.current = null;
      setProjectCreditsState(null);
      setCreditsFetchedUserId(null);
      setReferralCode(null);
      setTotalReferrals(0);
      setSpringCampaign(null);
      setLoading(false);
    }, 0);

    return () => {
      window.clearTimeout(timer);
      requestVersionRef.current++;
    };
  }, [user, fetchCredits]);

  useEffect(() => {
    const refresh = () => { if (document.visibilityState === "visible") void fetchCredits(); };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [fetchCredits]);

  const userCreditsPending = Boolean(user) && creditsFetchedUserId !== user?.id;

  return {
    user,
    session,
    credits,
    referralCode,
    totalReferrals,
    loading: loading || demoConfigLoading || userCreditsPending,
    fetchCredits,
    consumeCredit,
    completeGameStartRequest,
    hasPendingGameStartRequest,
    redeemCode,
    signOut,
    isPasswordRecovery,
    clearPasswordRecovery,
    dailyBonusClaimed,
    springCampaign,
    isDemoMode,
    guestId,
    demoConfig,
    refreshDemoConfig,
  };
}

async function migrateGuestSessions(guestId: string, accessToken: string): Promise<void> {
  try {
    const res = await fetch("/api/guest/migrate", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ guestId }),
    });
    if (!res.ok) {
      console.warn("[demo-mode] Failed to migrate guest sessions:", res.status);
    } else {
      console.log("[demo-mode] Guest sessions migrated successfully");
    }
  } catch (error) {
    console.error("[demo-mode] Migration error:", error);
  }
}
