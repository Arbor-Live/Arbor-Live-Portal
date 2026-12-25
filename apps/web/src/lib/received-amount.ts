import { formatUsd } from "@/lib/format";

/**
 * Whether the amount staff entered is a cent or more under the invoice total.
 * The total is the comparison on purpose: it needs no late-fee math, and a
 * payment at or above it (a late fee included) is never shown as a shortfall.
 */
export function isShortPayment(receivedUsd: number | null | undefined, totalUsd: number) {
  return receivedUsd != null && totalUsd - receivedUsd >= 0.01;
}

/** "$200.00 of $500.00" for a short payment, else the plain amount; empty when none was entered. */
export function receivedAmountText(receivedUsd: number | null | undefined, totalUsd: number) {
  if (receivedUsd == null) return "";
  return isShortPayment(receivedUsd, totalUsd)
    ? `${formatUsd(receivedUsd)} of ${formatUsd(totalUsd)}`
    : formatUsd(receivedUsd);
}
