import { NextResponse, type NextRequest } from "next/server";
import { RETURN_TO_HEADER } from "@/lib/safe-redirect";

export function proxy(request: NextRequest) {
  const { pathname, searchParams } = request.nextUrl;
  const params = new URLSearchParams(searchParams);
  params.delete("_rsc");
  const query = params.toString();

  const headers = new Headers(request.headers);
  headers.set(RETURN_TO_HEADER, query ? `${pathname}?${query}` : pathname);
  return NextResponse.next({ request: { headers } });
}

export const config = {
  matcher: ["/dashboard", "/dashboard/:path*"],
};
