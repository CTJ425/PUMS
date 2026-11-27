import type { TimeseriesPoint } from "./types.ts";

export const KST_OFFSET_MS = 9 * 3600 * 1000;

/**
 * Convert an ISO timestamp string or KST-shifted upstream epoch-ms value into
 * standard UTC epoch milliseconds. Returns `NaN` for invalid inputs.
 */
export function toEpochMs(isoOrEpoch: string | number | null | undefined): number {
  if (isoOrEpoch == null || isoOrEpoch === "") return Number.NaN;
  const isNumericEpoch =
    typeof isoOrEpoch === "number" ||
    (typeof isoOrEpoch === "string" && /^\d+$/.test(isoOrEpoch.trim()));
  let ts = isNumericEpoch ? Number(isoOrEpoch) : Date.parse(String(isoOrEpoch));
  if (!Number.isFinite(ts)) return Number.NaN;

  // Upstream market epoch-ms fields (latestCreatedAt / createdAt) are shifted by KST (UTC+9)
  const now = Date.now();
  if (isNumericEpoch && ts - now > 60_000 && ts - now <= 10 * 3600 * 1000) {
    ts -= KST_OFFSET_MS;
  }
  return ts;
}

export interface PeriodStatsSummary {
  avgPrice: number | null;
  medianPrice: number | null;
  sampleDays: number;
}

/**
 * Compute weighted period average price (weighted by positive sampleCount/totalQuantity,
 * falling back to arithmetic mean when weights are zero) and arithmetic median across
 * valid timeseries buckets. Shared between `/api/market/benchmarks` and `ItemInspector`.
 */
export function computePeriodAvgMedian(points: TimeseriesPoint[] | null | undefined): PeriodStatsSummary {
  if (!Array.isArray(points) || points.length === 0) {
    return { avgPrice: null, medianPrice: null, sampleDays: 0 };
  }

  let totalWeight = 0;
  let weightedSum = 0;
  let plainSum = 0;
  let validDays = 0;
  let medianSum = 0;
  let medianDays = 0;

  for (const pt of points) {
    const avg = pt.averagePrice;
    if (typeof avg === "number" && Number.isFinite(avg) && avg > 0) {
      validDays += 1;
      plainSum += avg;
      const weight =
        pt.sampleCount > 0 ? pt.sampleCount : pt.totalQuantity > 0 ? pt.totalQuantity : 0;
      if (weight > 0) {
        totalWeight += weight;
        weightedSum += avg * weight;
      }
    }
    const med = pt.medianPrice;
    if (typeof med === "number" && Number.isFinite(med) && med > 0) {
      medianDays += 1;
      medianSum += med;
    }
  }

  if (validDays === 0) {
    return {
      avgPrice: null,
      medianPrice: medianDays > 0 ? Math.round(medianSum / medianDays) : null,
      sampleDays: 0,
    };
  }

  const avgPrice =
    totalWeight > 0 ? Math.round(weightedSum / totalWeight) : Math.round(plainSum / validDays);
  const medianPrice = medianDays > 0 ? Math.round(medianSum / medianDays) : null;

  return { avgPrice, medianPrice, sampleDays: validDays };
}
