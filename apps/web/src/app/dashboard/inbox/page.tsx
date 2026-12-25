import { Suspense } from "react";
import { Inbox } from "@/components/inbox/inbox";
import { ArborOnlyGuard, OperationsOrAdminGuard } from "@/components/org-context-guard";
import { PageHeader } from "@/components/page-header";
import { Skeleton } from "@/components/ui/skeleton";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "Inbox",
};

export default function InboxPage() {
  return (
    <div className="space-y-4">
      <PageHeader title="Inbox" />
      <ArborOnlyGuard>
        <OperationsOrAdminGuard>
          <Suspense fallback={<Skeleton className="h-128 w-full" />}>
            <Inbox />
          </Suspense>
        </OperationsOrAdminGuard>
      </ArborOnlyGuard>
    </div>
  );
}
