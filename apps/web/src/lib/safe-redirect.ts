const FALLBACK = "/dashboard";

export function safeRedirectPath(target: string | null | undefined): string | null {
  if (!target || !target.startsWith("/")) return null;
  if (target.startsWith("//") || target.includes("\\")) return null;
  if (/[\u0000-\u001f\u007f]/.test(target)) return null;
  return target;
}

export function safeRedirectOrDashboard(target: string | null | undefined) {
  return safeRedirectPath(target) ?? FALLBACK;
}

export const RETURN_TO_HEADER = "x-arbor-return-to";

const MAX_ENCODED_RETURN_LENGTH = 2000;

/** A path that fits in a header and a URL; a very long query is dropped. */
export function clampReturnPath(path: string): string | null {
  if (encodeURIComponent(path).length <= MAX_ENCODED_RETURN_LENGTH) return path;
  const withoutQuery = path.split(/[?#]/)[0] ?? "";
  return encodeURIComponent(withoutQuery).length <= MAX_ENCODED_RETURN_LENGTH ? withoutQuery : null;
}

/** Keeps the page's own `#hash` through sign-in unless the target already has one. */
export function withHash(target: string, hash: string | null | undefined) {
  if (!hash || hash === "#" || target.includes("#")) return target;
  return safeRedirectPath(`${target}${hash}`) ?? target;
}

export function signInUrlFor(returnTo: string | null | undefined, fallback?: string) {
  const safe = safeRedirectPath(returnTo) ?? safeRedirectPath(fallback);
  const clamped = safe ? clampReturnPath(safe) : null;
  return clamped ? `/sign-in?redirect=${encodeURIComponent(clamped)}` : "/sign-in";
}
