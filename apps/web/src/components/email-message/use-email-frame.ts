"use client";

import { useState } from "react";
import { useQuery } from "convex/react";
import type { FunctionArgs } from "convex/server";
import { api } from "@/lib/convex-api";

/** The email being written, by the action that will send it. */
export type EmailSource = FunctionArgs<typeof api.emailPreviews.frame>["source"];

/**
 * What the email puts around the typed text, live from the server. The last
 * answer is held while a new one loads (Send as changed) and while `source`
 * is null (the send is on its way, or its sheet is closing), so the field
 * never blinks. Key the caller by record: a held answer names a person.
 */
export function useEmailFrame(source: EmailSource | null) {
  const latest = useQuery(api.emailPreviews.frame, source ? { source } : "skip");
  const [held, setHeld] = useState(latest);
  if (latest !== undefined && latest !== held) setHeld(latest);
  return latest === undefined ? held : latest;
}
