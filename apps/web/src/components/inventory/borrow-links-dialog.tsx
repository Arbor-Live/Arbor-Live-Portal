"use client";

import { useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { CopyIcon } from "@phosphor-icons/react";
import { StatusPill, type Tone } from "@/components/page-header";
import { useAppDialog } from "@/components/ui/app-dialog";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { api } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDate } from "@/lib/format";
import { notify } from "@/lib/notify";

type BorrowLink = FunctionReturnType<typeof api.borrowRequestLinks.list>[number];

const LINK_STATUS: Record<BorrowLink["status"], { label: string; tone: Tone }> = {
  open: { label: "Open", tone: "blue" },
  used: { label: "Used", tone: "emerald" },
  revoked: { label: "Revoked", tone: "neutral" },
  expired: { label: "Expired", tone: "neutral" },
};

function borrowLinkUrl(token: string) {
  return `${window.location.origin}/borrow/${token}`;
}

async function copyBorrowLink(token: string) {
  try {
    await navigator.clipboard.writeText(borrowLinkUrl(token));
    notify.success("Borrow link copied.");
  } catch {
    notify.error("Could not copy the link.");
  }
}

function linkDetail(link: BorrowLink) {
  if (link.status === "open") return `Expires ${formatDate(link.expiresAt)} · ${link.createdByUserName}`;
  const created = `${link.createdByUserName}, ${formatDate(link.createdAt)}`;
  return link.requestNumber ? `${link.requestNumber} · ${created}` : created;
}

/** The Operations team's one-time borrow links: make one, copy it again, or revoke it. */
export function BorrowLinksDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { confirm } = useAppDialog();
  const links = useQuery(api.borrowRequestLinks.list, open ? {} : "skip");
  const createLink = useMutation(api.borrowRequestLinks.create);
  const revokeLink = useMutation(api.borrowRequestLinks.revoke);
  const [label, setLabel] = useState("");
  const [createdToken, setCreatedToken] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  // Gone once the link is used or revoked, so nobody copies a dead one.
  const createdStatus = links?.find((link) => link.token === createdToken)?.status ?? "open";

  async function handleCreate() {
    setCreating(true);
    setCreatedToken(null);
    try {
      const { token } = await createLink({ label: label.trim() || undefined });
      setCreatedToken(token);
      setLabel("");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Unable to create the borrow link."));
    } finally {
      setCreating(false);
    }
  }

  async function handleRevoke(link: BorrowLink) {
    const ok = await confirm({
      title: link.label ? `Revoke the borrow link for ${link.label}?` : "Revoke this borrow link?",
      description: "Whoever has it can't submit a request with it anymore.",
      destructive: true,
      confirmLabel: "Revoke link",
    });
    if (!ok) return;
    try {
      await revokeLink({ id: link._id });
      notify.success("Borrow link revoked.");
    } catch (error) {
      notify.error(getConvexErrorMessage(error, "Unable to revoke the borrow link."));
    }
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) {
          setCreatedToken(null);
          setLabel("");
        }
        onOpenChange(next);
      }}
    >
      <DialogContent className="sm:max-w-lg" aria-describedby={undefined} data-testid="borrow-links-dialog">
        <DialogHeader>
          <DialogTitle>Borrow links</DialogTitle>
        </DialogHeader>

        <form
          className="space-y-2"
          onSubmit={(event) => {
            event.preventDefault();
            void handleCreate();
          }}
        >
          <Label htmlFor="borrow-link-label">Who is it for? (optional)</Label>
          <div className="flex gap-2">
            <Input
              id="borrow-link-label"
              value={label}
              maxLength={120}
              onChange={(event) => setLabel(event.target.value)}
              autoComplete="off"
            />
            <Button type="submit" disabled={creating}>
              {creating ? "Creating…" : "Create one-time link"}
            </Button>
          </div>
        </form>

        {createdToken && createdStatus === "open" ? (
          <div className="flex gap-2 rounded-md border border-primary/40 bg-primary/5 p-3">
            <Input
              readOnly
              aria-label="New borrow link"
              value={borrowLinkUrl(createdToken)}
              onFocus={(event) => event.target.select()}
            />
            <Button type="button" onClick={() => void copyBorrowLink(createdToken)}>
              <CopyIcon />
              Copy
            </Button>
          </div>
        ) : null}

        {links === undefined ? (
          <Skeleton className="h-24 w-full" />
        ) : links.length > 0 ? (
          <ul className="max-h-72 divide-y overflow-y-auto border text-sm">
            {links.map((link) => (
              <li
                key={link._id}
                className="flex flex-wrap items-center gap-2 px-3 py-2"
                data-testid={`borrow-link-row-${link.token}`}
              >
                <div className="min-w-0 flex-1">
                  <p className="truncate font-medium">{link.label ?? "Borrow link"}</p>
                  <p className="truncate text-xs text-muted-foreground">{linkDetail(link)}</p>
                </div>
                <StatusPill tone={LINK_STATUS[link.status].tone} className="h-6">
                  {LINK_STATUS[link.status].label}
                </StatusPill>
                {link.status === "open" ? (
                  <>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => void copyBorrowLink(link.token)}
                    >
                      Copy
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      className="text-destructive"
                      onClick={() => void handleRevoke(link)}
                    >
                      Revoke
                    </Button>
                  </>
                ) : null}
              </li>
            ))}
          </ul>
        ) : null}
      </DialogContent>
    </Dialog>
  );
}
