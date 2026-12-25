import { EVENT_TIMEZONE, reminderDayKey } from "../email/constants";
import { zonedLocalTimeToUtcMs } from "./paymentProof";

const DATE_KEY = /^\d{4}-\d{2}-\d{2}$/;

function isRealCalendarDay(dayKey: string) {
  const [year, month, day] = dayKey.split("-").map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

/**
 * The instant to store as `paymentReceivedAt` for the day staff say the money
 * landed (Pacific). Today, or no date, is now; an earlier day is noon that day
 * so it can't slip across a timezone boundary. Future days are refused.
 */
export function resolvePaymentReceivedAt(
  receivedDate: string | undefined,
  nowMs: number,
  timezone: string = EVENT_TIMEZONE,
): number {
  if (receivedDate === undefined) return nowMs;
  const dayKey = receivedDate.trim();
  if (!DATE_KEY.test(dayKey) || !isRealCalendarDay(dayKey)) {
    throw new Error("Enter the received date as YYYY-MM-DD.");
  }
  const todayKey = reminderDayKey(nowMs, timezone);
  if (dayKey > todayKey) throw new Error("The received date can't be in the future.");
  if (dayKey === todayKey) return nowMs;
  return zonedLocalTimeToUtcMs(dayKey, 12, 0, timezone);
}

export function cleanReceivedAmountUsd(amountUsd: number | undefined): number | undefined {
  if (amountUsd === undefined) return undefined;
  if (!Number.isFinite(amountUsd) || amountUsd < 0) throw new Error("Enter an amount of $0 or more.");
  return Math.round(amountUsd * 100) / 100;
}

export function cleanReceivedReference(reference: string | undefined): string | undefined {
  const trimmed = reference?.trim();
  if (!trimmed) return undefined;
  if (trimmed.length > 200) throw new Error("Keep the method or reference under 200 characters.");
  return trimmed;
}
