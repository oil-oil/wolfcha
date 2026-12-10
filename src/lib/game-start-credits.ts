import type { ModelSource } from "@/lib/api-keys";

export type UserProfileTab = "profile" | "payAsYouGo" | "custom";

export interface StartCreditModalCheck {
  demoModeActive: boolean;
  hasExternalSource: boolean;
  hasPendingGameStartRequest: boolean;
  credits: number | null;
  hasSpringQuota: boolean;
  mayHaveUnclaimedSpringQuota: boolean;
}

export function shouldShowInsufficientCreditsModal(
  options: StartCreditModalCheck,
): boolean {
  if (options.demoModeActive) return false;
  if (options.hasExternalSource) return false;
  if (options.hasPendingGameStartRequest) return false;
  if (options.hasSpringQuota || options.mayHaveUnclaimedSpringQuota) return false;
  return options.credits !== null && options.credits <= 0;
}

export function normalizeUserProfileTab(tab?: string): UserProfileTab {
  if (tab === "payAsYouGo") return "payAsYouGo";
  if (tab === "custom" || tab === "tokenpay") return "custom";
  return "profile";
}

export function resolveTopUpTarget(options: {
  modelSource: ModelSource;
  tokenPayConnected: boolean;
  credits: number | null;
}): { tab: UserProfileTab; focusTokenWallet: boolean } {
  if (
    options.tokenPayConnected &&
    (options.modelSource === "tokenpay" ||
      (options.credits !== null && options.credits <= 0))
  ) {
    return { tab: "custom", focusTokenWallet: true };
  }
  return { tab: "payAsYouGo", focusTokenWallet: false };
}
