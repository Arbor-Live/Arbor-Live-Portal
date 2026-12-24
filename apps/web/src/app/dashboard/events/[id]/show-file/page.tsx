import type { Metadata } from "next";
import { eventTabMetadata } from "@/lib/event-tab-metadata";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  return eventTabMetadata(params, "Show file");
}

export default function EditEventShowFilePage() {
  return null;
}
