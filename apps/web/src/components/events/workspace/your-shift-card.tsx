"use client";

import type { FunctionReturnType } from "convex/server";
import {
  ArrowSquareOutIcon,
  ClockIcon,
  EnvelopeSimpleIcon,
  MapPinIcon,
  PhoneIcon,
  UserCircleIcon,
  UsersThreeIcon,
} from "@phosphor-icons/react";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import type { api } from "@/lib/convex-api";
import { formatDateTime, formatDateTimeRange, formatTime, pacificDateKey } from "@/lib/format";

export type MyShift = NonNullable<FunctionReturnType<typeof api.eventCrew.getMyShiftForEvent>>;

function mapsHref({ googleMapsUrl, address }: NonNullable<MyShift["venue"]>) {
  if (googleMapsUrl && /^https?:\/\//i.test(googleMapsUrl.trim())) return googleMapsUrl.trim();
  if (!address) return null;
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(address)}`;
}

function SectionHeading({ icon: Icon, children }: { icon: typeof ClockIcon; children: React.ReactNode }) {
  return (
    <h3 className="flex items-center gap-1.5 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
      <Icon className="size-4" aria-hidden />
      {children}
    </h3>
  );
}

function ShiftRows({ shifts }: { shifts: MyShift["shifts"] }) {
  return (
    <ul className="divide-y border-y" data-testid="your-shift-rows">
      {shifts.map((shift) => (
        <li
          key={shift.shiftId}
          className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:justify-between sm:gap-4"
        >
          <div className="min-w-0">
            <p className="font-medium break-words">{shift.section}</p>
            {shift.role && shift.role !== shift.section ? (
              <p className="text-muted-foreground break-words">{shift.role}</p>
            ) : null}
          </div>
          <div className="flex flex-col gap-1 sm:items-end">
            <p className="tabular-nums">{formatDateTimeRange(shift.startsAt, shift.endsAt)}</p>
            {shift.callTime !== undefined ? (
              <p className="w-fit rounded-md bg-status-blue-500/15 px-2 py-0.5 text-xs tabular-nums text-status-blue-700 dark:text-status-blue-200">
                Call time{" "}
                {pacificDateKey(shift.callTime) === pacificDateKey(shift.startsAt)
                  ? formatTime(shift.callTime)
                  : formatDateTime(shift.callTime)}
              </p>
            ) : null}
          </div>
        </li>
      ))}
    </ul>
  );
}

function VenueBlock({ venue }: { venue: NonNullable<MyShift["venue"]> }) {
  const href = mapsHref(venue);
  return (
    <section className="space-y-2" data-testid="your-shift-venue">
      <SectionHeading icon={MapPinIcon}>Where</SectionHeading>
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <div className="min-w-0">
          {venue.name ? <p className="font-medium break-words">{venue.name}</p> : null}
          {venue.address ? <p className="text-muted-foreground break-words">{venue.address}</p> : null}
        </div>
        {href ? (
          <Button asChild variant="outline" className="w-full sm:w-auto">
            <a href={href} target="_blank" rel="noopener noreferrer">
              Open in Maps
              <ArrowSquareOutIcon className="size-3" aria-hidden />
            </a>
          </Button>
        ) : null}
      </div>
    </section>
  );
}

function LeadsBlock({ leads }: { leads: MyShift["leads"] }) {
  return (
    <section className="space-y-2" data-testid="your-shift-leads">
      <SectionHeading icon={UserCircleIcon}>Who to ask</SectionHeading>
      <ul className="space-y-3">
        {leads.map((lead) => (
          <li key={`${lead.roleLabel}:${lead.name}`} className="space-y-1">
            <p className="break-words">
              <span className="font-medium">{lead.name}</span>
              <span className="text-muted-foreground"> · {lead.roleLabel}</span>
            </p>
            <div className="flex flex-wrap gap-x-4 gap-y-1">
              {lead.phone ? (
                <a
                  href={`tel:${lead.phone}`}
                  className="flex min-h-9 items-center gap-1.5 text-primary hover:underline"
                >
                  <PhoneIcon className="size-3.5" aria-hidden />
                  {lead.phone}
                </a>
              ) : null}
              {lead.email ? (
                <a
                  href={`mailto:${lead.email}`}
                  className="flex min-h-9 items-center gap-1.5 break-all text-primary hover:underline"
                >
                  <EnvelopeSimpleIcon className="size-3.5" aria-hidden />
                  {lead.email}
                </a>
              ) : null}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function CrewBlock({ crew }: { crew: MyShift["crew"] }) {
  const sectionCounts = new Map<string, number>();
  for (const group of crew) sectionCounts.set(group.section, (sectionCounts.get(group.section) ?? 0) + 1);
  return (
    <section className="space-y-2" data-testid="your-shift-crew">
      <SectionHeading icon={UsersThreeIcon}>Crew</SectionHeading>
      <div className="grid gap-x-6 gap-y-3 sm:grid-cols-2">
        {crew.map((group, groupIndex) => (
          <div key={`${groupIndex}:${group.section}`} className="min-w-0">
            <p className="font-medium break-words">
              {group.section}
              {group.startsAt !== undefined && (sectionCounts.get(group.section) ?? 0) > 1 ? (
                <span className="font-normal text-muted-foreground tabular-nums">
                  {" "}
                  · {formatDateTime(group.startsAt)}
                </span>
              ) : null}
            </p>
            <ul className="text-muted-foreground">
              {group.people.map((person, personIndex) => (
                <li key={`${personIndex}:${person.name}`} className="break-words">
                  <span className={person.isYou ? "font-medium text-foreground" : undefined}>
                    {person.isYou ? "You" : person.name}
                  </span>
                  {person.role ? ` · ${person.role}` : null}
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
    </section>
  );
}

export function YourShiftCard({ shift }: { shift: MyShift }) {
  return (
    <Card id="your-shift" data-testid="your-shift-card">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ClockIcon className="size-4 text-muted-foreground" aria-hidden />
          Your shift
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-5">
        <ShiftRows shifts={shift.shifts} />
        {shift.venue ? <VenueBlock venue={shift.venue} /> : null}
        {shift.leads.length > 0 ? <LeadsBlock leads={shift.leads} /> : null}
        {shift.crew.length > 0 ? <CrewBlock crew={shift.crew} /> : null}
      </CardContent>
    </Card>
  );
}
