import { formatDate } from "@/lib/format";

export type OnboardingProgress = {
  lastProgressAt: number | null;
  stoppedAtLabel: string | null;
};

function progressLine(progress: OnboardingProgress) {
  if (progress.lastProgressAt === null) return "Hasn't started the onboarding wizard yet.";
  const when = `last saved ${formatDate(progress.lastProgressAt)}`;
  return progress.stoppedAtLabel
    ? `Stopped at ${progress.stoppedAtLabel} · ${when}`
    : `Every step saved · ${when}`;
}

export function OnboardingIncompleteStepsList({
  steps,
  progress,
  compact = false,
}: {
  steps: Array<{ id: string; label: string }>;
  /** Where the band stopped, so "never started" reads differently from a stall. */
  progress?: OnboardingProgress;
  /** Plain list for popovers / dense UI — no amber card chrome. */
  compact?: boolean;
}) {
  if (steps.length === 0) return null;
  if (compact) {
    return (
      <ul className="list-disc space-y-0.5 pl-4 text-sm text-muted-foreground">
        {steps.map((step) => (
          <li key={step.id}>{step.label}</li>
        ))}
      </ul>
    );
  }
  return (
    <div className="rounded-md border border-status-amber-500/40 bg-status-amber-500/5 px-3 py-2 text-sm">
      <p className="font-medium text-status-amber-800 dark:text-status-amber-200">Still missing</p>
      {progress ? (
        <p className="mt-0.5 text-xs text-status-amber-900/80 dark:text-status-amber-100/80">
          {progressLine(progress)}
        </p>
      ) : null}
      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-status-amber-900/90 dark:text-status-amber-100/90">
        {steps.map((step) => (
          <li key={step.id}>{step.label}</li>
        ))}
      </ul>
    </div>
  );
}
