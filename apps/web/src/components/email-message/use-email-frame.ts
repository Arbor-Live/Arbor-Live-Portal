"use client";

import type { FunctionArgs } from "convex/server";
import { useHeldQuery } from "@/hooks/use-held-query";
import { api } from "@/lib/convex-api";

/** The email being written, by the action that will send it. */
export type EmailSource = FunctionArgs<typeof api.emailPreviews.frame>["source"];

/**
 * What the email puts around the typed text, live from the server. Held while
 * a new answer loads (Send as changed) and while `source` is null (the send is
 * on its way, or its sheet is closing). Key the caller by record: a held answer
 * names a person.
 */
export function useEmailFrame(source: EmailSource | null) {
  return useHeldQuery(api.emailPreviews.frame, source ? { source } : "skip");
}
