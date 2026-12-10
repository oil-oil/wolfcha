import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import {
  getModelSource,
  isTokenPayConnected,
  resetTokenPayStateForAuthChange,
  resolveModelSource,
  setModelSource,
  setTokenPayConnected,
} from "./api-keys";
import {
  normalizeUserProfileTab,
  resolveTopUpTarget,
  shouldShowInsufficientCreditsModal,
} from "./game-start-credits";
import {
  getUserAvatarInitial,
  getUserAvatarUrl,
  getUserDisplayName,
  isSyntheticWatchaEmail,
} from "./user-display";
import { LOW_CREDIT_THRESHOLD } from "@/components/game/LowCreditModal";

function withMockBrowserStorage(run: (values: Map<string, string>) => void) {
  const originalWindowDescriptor = Object.getOwnPropertyDescriptor(globalThis, "window");
  const values = new Map<string, string>();
  const fakeWindow = new EventTarget() as EventTarget & { localStorage: Storage };
  Object.defineProperty(fakeWindow, "localStorage", {
    configurable: true,
    value: {
      get length() {
        return values.size;
      },
      clear: () => values.clear(),
      getItem: (key: string) => values.get(key) ?? null,
      key: (index: number) => [...values.keys()][index] ?? null,
      removeItem: (key: string) => {
        values.delete(key);
      },
      setItem: (key: string, value: string) => {
        values.set(key, String(value));
      },
    } satisfies Storage,
  });

  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: fakeWindow,
  });

  try {
    run(values);
  } finally {
    if (originalWindowDescriptor) {
      Object.defineProperty(globalThis, "window", originalWindowDescriptor);
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  }
}

test("未连接 TokenPay 时，残留的 storedSource='tokenpay' 不会死锁在 tokenpay", () => {
  assert.equal(
    resolveModelSource({
      storedSource: "tokenpay",
      storedSourceExplicit: true,
      tokenPayConnected: false,
      hasLocalKey: false,
    }),
    "project",
  );
  assert.equal(
    resolveModelSource({
      storedSource: "tokenpay",
      storedSourceExplicit: false,
      tokenPayConnected: false,
      hasLocalKey: false,
    }),
    "project",
  );
  assert.equal(
    resolveModelSource({
      storedSource: "tokenpay",
      storedSourceExplicit: true,
      legacyCustomEnabled: true,
      hasLocalKey: true,
      tokenPayConnected: false,
    }),
    "custom",
  );
});

test("已连接 TokenPay 且开启时，模型来源仍保持 tokenpay", () => {
  assert.equal(
    resolveModelSource({
      storedSource: "tokenpay",
      storedSourceExplicit: true,
      tokenPayConnected: true,
      hasLocalKey: true,
    }),
    "tokenpay",
  );
});

test("新用户有 1 局赠送额度时直接开局，不触发低余额弹窗拦截", () => {
  assert.equal(LOW_CREDIT_THRESHOLD, 0);
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: false,
      hasPendingGameStartRequest: false,
      credits: 1,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: false,
      hasPendingGameStartRequest: false,
      credits: 3,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
});

test("credits=1 且残留 storedSource='tokenpay'、未连接 TokenPay 时，自动回退项目局数且不发送 TokenPay 模式", () => {
  withMockBrowserStorage((values) => {
    values.set("wolfcha_model_source", "tokenpay");
    values.set("wolfcha_model_source_explicit_v1", "true");
    assert.equal(isTokenPayConnected(), false);
    assert.equal(getModelSource(), "project");
    assert.equal(
      shouldShowInsufficientCreditsModal({
        demoModeActive: false,
        hasExternalSource: false,
        hasPendingGameStartRequest: false,
        credits: 1,
        hasSpringQuota: false,
        mayHaveUnclaimedSpringQuota: false,
      }),
      false,
    );
  });
});

test("credits=0 且无外部模型源和其他可用额度时，仍正常弹出额度不足引导", () => {
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: false,
      hasPendingGameStartRequest: false,
      credits: 0,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    true,
  );
});

test("credits=0 但已连接 Token 钱包且开启，或有新春额度/待恢复请求/演示模式时不拦截", () => {
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: true,
      hasPendingGameStartRequest: false,
      credits: 0,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: false,
      hasPendingGameStartRequest: false,
      credits: 0,
      hasSpringQuota: true,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: false,
      hasPendingGameStartRequest: true,
      credits: 0,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: true,
      hasExternalSource: false,
      hasPendingGameStartRequest: false,
      credits: 0,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
  assert.equal(
    shouldShowInsufficientCreditsModal({
      demoModeActive: false,
      hasExternalSource: false,
      hasPendingGameStartRequest: false,
      credits: null,
      hasSpringQuota: false,
      mayHaveUnclaimedSpringQuota: false,
    }),
    false,
  );
});

test("退出登录或切换账号时清除无效 TokenPay 状态，同账号刷新不丢失偏好", () => {
  withMockBrowserStorage((values) => {
    resetTokenPayStateForAuthChange("user-a");
    setTokenPayConnected(true);
    setModelSource("tokenpay");
    assert.equal(getModelSource(), "tokenpay");

    // 同一账号刷新：先清除运行时连接标记，待服务端确认后可恢复 tokenpay 偏好
    resetTokenPayStateForAuthChange("user-a");
    assert.equal(isTokenPayConnected(), false);
    assert.equal(values.get("wolfcha_model_source"), "tokenpay");
    assert.equal(getModelSource(), "project");
    setTokenPayConnected(true);
    assert.equal(getModelSource(), "tokenpay");

    // 切换到新账号 user-b：清除 tokenpay 残留偏好与连接标记
    resetTokenPayStateForAuthChange("user-b");
    assert.equal(isTokenPayConnected(), false);
    assert.equal(values.get("wolfcha_model_source"), undefined);
    assert.equal(getModelSource(), "project");

    // 退出登录同样清除
    setTokenPayConnected(true);
    setModelSource("tokenpay");
    resetTokenPayStateForAuthChange(null);
    assert.equal(isTokenPayConnected(), false);
    assert.equal(values.get("wolfcha_model_source"), undefined);
    assert.equal(getModelSource(), "project");
  });
});

test("useCredits 扣费请求仅在真正连接 TokenPay 时才发送 X-TokenPay-Mode", () => {
  const hookSource = readFileSync("src/hooks/useCredits.ts", "utf8");
  assert.match(
    hookSource,
    /const tokenPayRequested = modelSource === "tokenpay" && isTokenPayConnected\(\);/,
  );
  const welcomeSource = readFileSync("src/components/game/WelcomeScreen.tsx", "utf8");
  assert.doesNotMatch(welcomeSource, /credits <= LOW_CREDIT_THRESHOLD/);
  assert.match(welcomeSource, /shouldShowInsufficientCreditsModal\(/);
});

test("充值入口路由与旧 tokenpay Tab ID 归一化正确", () => {
  assert.equal(normalizeUserProfileTab("tokenpay"), "custom");
  assert.equal(normalizeUserProfileTab("custom"), "custom");
  assert.equal(normalizeUserProfileTab("payAsYouGo"), "payAsYouGo");
  assert.equal(normalizeUserProfileTab("profile"), "profile");
  assert.equal(normalizeUserProfileTab(undefined), "profile");

  assert.deepEqual(
    resolveTopUpTarget({ modelSource: "tokenpay", tokenPayConnected: true, credits: 5 }),
    { tab: "custom", focusTokenWallet: true },
  );
  assert.deepEqual(
    resolveTopUpTarget({ modelSource: "project", tokenPayConnected: true, credits: 0 }),
    { tab: "custom", focusTokenWallet: true },
  );
  assert.deepEqual(
    resolveTopUpTarget({ modelSource: "project", tokenPayConnected: true, credits: 2 }),
    { tab: "payAsYouGo", focusTokenWallet: false },
  );
  assert.deepEqual(
    resolveTopUpTarget({ modelSource: "project", tokenPayConnected: false, credits: 0 }),
    { tab: "payAsYouGo", focusTokenWallet: false },
  );
});

test("用户昵称与头像展示不暴露 Watcha 内部合成邮箱", () => {
  assert.equal(isSyntheticWatchaEmail("watcha_10000029@watcha.oauth.local"), true);
  assert.equal(isSyntheticWatchaEmail("alice@example.com"), false);

  assert.equal(
    getUserDisplayName(
      {
        email: "watcha_10000029@watcha.oauth.local",
        user_metadata: { nickname: "猹杀高手", avatar_url: "https://example.com/a.png" },
      },
      "玩家",
    ),
    "猹杀高手",
  );
  assert.equal(
    getUserDisplayName(
      {
        email: "watcha_10000029@watcha.oauth.local",
        user_metadata: { nickname: "   " },
      },
      "玩家",
    ),
    "玩家",
  );
  assert.equal(
    getUserDisplayName(
      {
        email: "alice.lin@example.com",
        user_metadata: {},
      },
      "Player",
    ),
    "alice.lin",
  );
  assert.equal(
    getUserAvatarUrl({
      user_metadata: { avatar_url: "https://example.com/avatar.jpg" },
    }),
    "https://example.com/avatar.jpg",
  );
  assert.equal(
    getUserAvatarUrl({
      user_metadata: { avatar_url: "javascript:alert(1)" },
    }),
    null,
  );
  assert.equal(getUserAvatarInitial("猹杀高手"), "猹");
  assert.equal(getUserAvatarInitial("alice"), "A");
});

test("账号信息弹窗精简为 3 个 Tab 且不再残留独立 tokenpay Tab 或对外 TokenPay 文案", () => {
  const modalSource = readFileSync("src/components/game/UserProfileModal.tsx", "utf8");
  const triggerMatches = [...modalSource.matchAll(/<TabsTrigger\s+value="([^"]+)"/g)].map(
    (match) => match[1],
  );
  assert.deepEqual(triggerMatches, ["profile", "payAsYouGo", "custom"]);
  assert.doesNotMatch(modalSource, /<TabsContent\s+value="tokenpay"/);

  const welcomeSource = readFileSync("src/components/game/WelcomeScreen.tsx", "utf8");
  assert.doesNotMatch(welcomeSource, /setUserProfileDefaultTab\(\s*"tokenpay"\s*\)/);
  assert.doesNotMatch(welcomeSource, /openUserProfile\(\s*"tokenpay"/);

  const zhRaw = readFileSync("src/i18n/messages/zh.json", "utf8");
  const enRaw = readFileSync("src/i18n/messages/en.json", "utf8");
  assert.doesNotMatch(zhRaw, /:\s*"[^"]*TokenPay[^"]*"/);
  assert.doesNotMatch(enRaw, /:\s*"[^"]*TokenPay[^"]*"/);
});
