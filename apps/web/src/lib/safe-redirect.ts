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

export function signInUrlFor(returnTo: string | null | undefined) {
  const safe = safeRedirectPath(returnTo);
  return safe ? `/sign-in?redirect=${encodeURIComponent(safe)}` : "/sign-in";
}
