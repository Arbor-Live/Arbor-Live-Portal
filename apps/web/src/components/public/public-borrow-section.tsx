"use client";

import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery } from "convex/react";
import type { FunctionReturnType } from "convex/server";
import { ArrowLeftIcon } from "@phosphor-icons/react";
import { BorrowAgreementStep } from "@/components/inventory/borrow-agreement-step";
import {
  BorrowDetailsFields,
  useBorrowRequestDraft,
  type GearSelectProps,
} from "@/components/inventory/borrow-request-fields";
import {
  SearchableSelect,
  type SearchableSelectOption,
} from "@/components/inventory/searchable-select";
import { StatusPill } from "@/components/page-header";
import { PublicPageHero } from "@/components/public/public-page-hero";
import { PublicPortalPageSkeleton } from "@/components/public/public-skeletons";
import { PublicSiteChrome } from "@/components/public/public-site-chrome";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { borrowStatusLabel, borrowStatusTone } from "@/lib/borrow-request-status";
import { api } from "@/lib/convex-api";
import { getConvexErrorMessage } from "@/lib/convex-error";
import { formatDateTimeRange } from "@/lib/format";
import { useDebouncedValue } from "@/lib/use-debounced-value";

const MIN_QUERY_CHARS = 2;

type LinkState = NonNullable<FunctionReturnType<typeof api.borrowRequestLinks.getByToken>>;
type LinkRequest = NonNullable<LinkState["request"]>;

/** The page behind a one-time borrow link: the form while it's open, then that request's status. */
export function PublicBorrowSection({ token }: { token: string }) {
  const link = useQuery(api.borrowRequestLinks.getByToken, { token });

  if (link === undefined) {
    return (
      <PublicSiteChrome>
        <PublicPortalPageSkeleton titleWidth="w-64" />
      </PublicSiteChrome>
    );
  }

  if (link?.status !== "open" && !link?.request) {
    return (
      <PublicSiteChrome>
        <PublicPageHero
          title="Borrow equipment"
          subtitle={
            link?.status === "expired"
              ? "This link has expired. Ask Arbor Live for a new one."
              : "This link doesn't work. Ask Arbor Live for a new one."
          }
        />
      </PublicSiteChrome>
    );
  }

  return (
    <PublicSiteChrome>
      <PublicPageHero title="Borrow equipment" />
      <div className="mx-auto w-full max-w-2xl px-4 py-12 sm:px-6 lg:px-8">
        {link.request ? <SubmittedRequest request={link.request} /> : <BorrowLinkForm token={token} />}
      </div>
    </PublicSiteChrome>
  );
}

function SubmittedRequest({ request }: { request: LinkRequest }) {
  return (
    <Card data-testid="borrow-link-request">
      <CardHeader>
        <div>
          <StatusPill tone={borrowStatusTone(request.status)} className="h-6">
            {borrowStatusLabel(request.status)}
          </StatusPill>
        </div>
        <CardTitle>{request.purpose}</CardTitle>
        <CardDescription>
          {request.status === "submitted"
            ? `We got your request (${request.requestNumber}) and will email you once it's reviewed.`
            : request.requestNumber}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4 text-sm">
        <div>
          <p className="font-medium">Pickup to return</p>
          <p className="text-muted-foreground">{formatDateTimeRange(request.startAt, request.endAt)}</p>
        </div>
        <div>
          <p className="font-medium">Equipment</p>
          <ul className="text-muted-foreground">
            {request.lines.map((line, index) => (
              <li key={`${line.label}-${index}`}>
                {line.quantity}× {line.label}
              </li>
            ))}
          </ul>
        </div>
        {request.reviewNote ? (
          <div>
            <p className="font-medium">Note from Arbor Live</p>
            <p className="whitespace-pre-wrap text-muted-foreground">{request.reviewNote}</p>
          </div>
        ) : null}
      </CardContent>
    </Card>
  );
}

function BorrowLinkForm({ token }: { token: string }) {
  const submit = useMutation(api.borrowRequestLinks.submit);
  const draft = useBorrowRequestDraft();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const onDetails = draft.step === "details";

  // Each step starts at its top; the button that switches steps sits at the bottom.
  const cardRef = useRef<HTMLDivElement>(null);
  const shownStep = useRef(draft.step);
  useEffect(() => {
    if (shownStep.current === draft.step) return;
    shownStep.current = draft.step;
    cardRef.current?.scrollIntoView({ block: "start" });
  }, [draft.step]);

  function contactProblem() {
    if (name.trim().length < 2) return "Enter your name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) return "Enter a valid email address.";
    return null;
  }

  async function handleSubmit() {
    const request = draft.buildRequest();
    if (!request) return;
    setBusy(true);
    try {
      // The page is subscribed to the link, so it swaps to the submitted request by itself.
      await submit({ token, name: name.trim(), email: email.trim(), request });
    } catch (error) {
      draft.setError(getConvexErrorMessage(error, "Unable to submit the borrow request."));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card ref={cardRef} className="scroll-mt-28" data-testid="borrow-link-form">
      <CardHeader>
        <CardTitle>{onDetails ? "What you need and when" : "Loan agreement"}</CardTitle>
        <CardDescription>{onDetails ? "Step 1 of 2" : "Step 2 of 2"}</CardDescription>
      </CardHeader>
      <CardContent>
        <form
          className="space-y-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            if (onDetails) draft.continueToAgreement(contactProblem());
            else void handleSubmit();
          }}
        >
          {onDetails ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="space-y-2">
                  <Label htmlFor="borrow-name">Your name</Label>
                  <Input
                    id="borrow-name"
                    autoComplete="name"
                    maxLength={120}
                    value={name}
                    onChange={(event) => {
                      setName(event.target.value);
                      draft.setError(null);
                    }}
                  />
                </div>
                <div className="space-y-2">
                  <Label htmlFor="borrow-email">Your email</Label>
                  <Input
                    id="borrow-email"
                    type="email"
                    autoComplete="email"
                    maxLength={254}
                    value={email}
                    onChange={(event) => {
                      setEmail(event.target.value);
                      draft.setError(null);
                    }}
                  />
                </div>
              </div>
              <BorrowDetailsFields
                details={draft.details}
                renderGearSelect={(props) => <LinkGearSelect key={props.kind} token={token} {...props} />}
              />
            </>
          ) : (
            <BorrowAgreementStep {...draft.agreement} signerEmail={email.trim()} />
          )}

          {draft.error ? (
            <p className="text-sm text-status-rose-600" role="alert">
              {draft.error}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            {onDetails ? (
              <Button type="submit">Continue to agreement</Button>
            ) : (
              <>
                <Button
                  type="button"
                  variant="outline"
                  className="mr-auto"
                  onClick={draft.backToDetails}
                  disabled={busy}
                >
                  <ArrowLeftIcon className="size-4" /> Back
                </Button>
                <Button type="submit" disabled={busy || !draft.agreementComplete}>
                  {busy ? "Submitting…" : "Sign and submit"}
                </Button>
              </>
            )}
          </div>
        </form>
      </CardContent>
    </Card>
  );
}

/** Gear search through the link's token; the dashboard pickers need an account. */
function LinkGearSelect({ token, kind, value, onChange }: GearSelectProps & { token: string }) {
  const [query, setQuery] = useState("");
  const search = useDebouncedValue(query, 200).trim();
  const canSearch = search.length >= MIN_QUERY_CHARS;
  const selected = useQuery(api.borrowRequestLinks.getGear, value ? { token, kind, id: value } : "skip");
  const results = useQuery(api.borrowRequestLinks.searchGear, canSearch ? { token, kind, search } : "skip");

  const byId = new Map<string, SearchableSelectOption>();
  for (const option of [...(selected ? [selected] : []), ...(results ?? [])]) {
    byId.set(option.id, { value: option.id, label: option.label, description: option.description });
  }

  return (
    <SearchableSelect
      value={value}
      onChange={onChange}
      options={[...byId.values()]}
      placeholder={kind === "type" ? "Type to search types…" : "Type to search packages…"}
      emptyLabel={kind === "type" ? "Select type" : "Select package"}
      onQueryChange={setQuery}
      minQueryLength={MIN_QUERY_CHARS}
      searchHint={`Type at least ${MIN_QUERY_CHARS} characters to search`}
      searching={canSearch && results === undefined}
    />
  );
}
