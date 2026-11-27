import { normalizeExtra } from "./extraKeys.ts";
import type { ExtraRecord } from "./types.ts";

/**
 * Deterministic canonical item key shared by frontend, CF Pages Functions, and Cron Worker.
 * Format: "<itemMainType>:<itemSubType or '_'>:<itemCode>::<sorted extra or '*'>"
 */
export function canonicalizeItemKey(
  itemMainType: string,
  itemSubType: string | null | undefined,
  itemCode: string,
  extraFilter?: ExtraRecord | Record<string, string> | null,
): string {
  const normalized = normalizeExtra(extraFilter ?? undefined);
  const sortedKeys = Object.keys(normalized).sort();
  const signature =
    sortedKeys.length === 0
      ? "*"
      : sortedKeys.map((k) => `${k}=${normalized[k]}`).join("&");
  const sub = itemSubType && itemSubType.trim() ? itemSubType.trim() : "_";
  return `${itemMainType.trim()}:${sub}:${itemCode.trim()}::${signature}`;
}

/** Floor timestamp to 15-minute UTC bucket ISO string for atomic snapshot dedupe. */
export function floor15MinBucket(date: Date = new Date()): string {
  const ms = date.getTime();
  const bucketMs = Math.floor(ms / (15 * 60 * 1000)) * (15 * 60 * 1000);
  return new Date(bucketMs).toISOString();
}

/** Floor timestamp to 5-minute UTC bucket ISO string for atomic snapshot dedupe. */
export function floor5MinBucket(date: Date = new Date()): string {
  const ms = date.getTime();
  const bucketMs = Math.floor(ms / (5 * 60 * 1000)) * (5 * 60 * 1000);
  return new Date(bucketMs).toISOString();
}
