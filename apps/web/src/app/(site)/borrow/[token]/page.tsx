import type { Metadata } from "next";
import { PublicBorrowSection } from "@/components/public/public-borrow-section";

export const metadata: Metadata = {
  title: "Borrow equipment",
  description: "Request to borrow equipment from Arbor Live.",
  // The URL is the credential: keep it out of search results and out of Referer headers.
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function PublicBorrowPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return <PublicBorrowSection token={token} />;
}
