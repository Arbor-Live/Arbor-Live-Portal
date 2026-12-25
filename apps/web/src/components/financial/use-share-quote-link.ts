"use client";

import { useConvex, useMutation } from "convex/react";
import { useAppDialog } from "@/components/ui/app-dialog";
import { api, type Id } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { notify } from "@/lib/notify";

/** The link the server offers for a quote's client (`clientPortalPathForInvoice`). */
export type ClientPortalLink = { portal: "request" | "quote"; path: string };

/**
 * Copy the client's link for a quote. A booking request's link is its request
 * portal, which never shows an unsent quote, so it is just copied. A quote
 * page link shows the quote itself: copying a never-sent quote's link is how
 * staff share it over text, so it counts as sending it. It asks once, copies,
 * then marks the quote sent. A quote the client already has is just copied.
 */
export function useCopyClientLink() {
  const { confirm } = useAppDialog();
  const convex = useConvex();
  const markSharedByLink = useMutation(api.invoices.markSharedByLink);

  return async function copyClientLink(args: {
    invoiceId: Id<"invoices">;
    clientPortal: ClientPortalLink;
    /** The client has the quote already, so there is nothing to mark. */
    alreadySent: boolean;
    /** Runs before the quote is marked sent, e.g. saving the editor. Return false to stop. */
    beforeShare?: () => Promise<boolean>;
    /** `beforeShare` will save lines the server doesn't have yet, so an empty stored quote is no reason to refuse. */
    savesLinesFirst?: boolean;
  }) {
    const url = `${window.location.origin}${args.clientPortal.path}`;
    if (args.alreadySent || args.clientPortal.portal === "request") {
      try {
        await navigator.clipboard.writeText(url);
        notify.success("Link copied.");
      } catch {
        notify.error("Could not copy the link.");
      }
      return;
    }
    // Ask first whether the link can be shared at all, before saving or copying anything.
    let blocked: string | null = null;
    try {
      blocked = await convex.query(api.invoices.shareByLinkBlocker, {
        id: args.invoiceId,
        ...(args.savesLinesFirst ? { savesLinesFirst: true } : {}),
      });
    } catch (error) {
      blocked = getConvexErrorMessage(error, "Could not check whether this quote can be shared.");
    }
    if (blocked) {
      notify.error(blocked);
      return;
    }
    const confirmed = await confirm({
      title: "Share this quote?",
      description: "Copying the link marks the quote as sent. The client sees it as it is now.",
      confirmLabel: "Copy link",
    });
    if (!confirmed) return;
    // Copy first: browsers only allow it right after the click.
    let copied = true;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      copied = false;
    }
    try {
      if (args.beforeShare && !(await args.beforeShare())) throw new Error("Save the quote before sharing it.");
      await markSharedByLink({ id: args.invoiceId });
    } catch (error) {
      notify.error(
        getConvexErrorMessage(error, "Could not mark the quote as sent, so the link won't open for the client yet."),
      );
      return;
    }
    if (copied) notify.success("Link copied. The quote is marked as sent.");
    else notify.warning("Marked as sent, but the link couldn't be copied. Open the quote to copy it.");
  };
}
