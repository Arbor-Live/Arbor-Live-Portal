import { NextResponse, type NextRequest } from "next/server";
import { clampReturnPath, RETURN_TO_HEADER } from "@/lib/safe-redirect";

export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const params = new URLSearchParams(searchParams);
  params.delete("_rsc");
  const query = params.toString();

  const headers = new Headers(request.headers);
  const returnTo = clampReturnPath(query ? `${pathname}?${query}` : pathname);
  if (returnTo) headers.set(RETURN_TO_HEADER, returnTo);
  else headers.delete(RETURN_TO_HEADER);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/dashboard", "/dashboard/:path*", "/onboarding", "/onboarding/:path*"],
};
