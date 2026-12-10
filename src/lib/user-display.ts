export interface UserDisplayInput {
  email?: string | null;
  user_metadata?: Record<string, unknown> | null;
}

const SYNTHETIC_WATCHA_EMAIL_RE = /@watcha\.oauth\.local$/i;

function readNonEmptyString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function isSyntheticWatchaEmail(email?: string | null): boolean {
  if (!email) return false;
  return SYNTHETIC_WATCHA_EMAIL_RE.test(email.trim());
}

export function getUserDisplayName(
  user: UserDisplayInput | null | undefined,
  fallback: string,
): string {
  const metadata = user?.user_metadata ?? undefined;
  const nickname = readNonEmptyString(metadata?.nickname);
  if (nickname) return nickname;

  const fullName = readNonEmptyString(metadata?.full_name);
  if (fullName) return fullName;

  const name = readNonEmptyString(metadata?.name);
  if (name) return name;

  const email = readNonEmptyString(user?.email);
  if (email && !isSyntheticWatchaEmail(email)) {
    const localPart = email.split("@")[0]?.trim() ?? "";
    if (localPart) return localPart;
  }

  return fallback;
}

export function getUserAvatarUrl(
  user: UserDisplayInput | null | undefined,
): string | null {
  const metadata = user?.user_metadata ?? undefined;
  const candidates = [
    readNonEmptyString(metadata?.avatar_url),
    readNonEmptyString(metadata?.picture),
  ];

  for (const candidate of candidates) {
    if (
      candidate.startsWith("https://") ||
      candidate.startsWith("http://") ||
      candidate.startsWith("/")
    ) {
      return candidate;
    }
  }

  return null;
}

export function getUserAvatarInitial(displayName: string): string {
  const trimmed = displayName.trim();
  if (!trimmed) return "";
  const firstChar = Array.from(trimmed)[0] ?? "";
  return firstChar.toUpperCase();
}
