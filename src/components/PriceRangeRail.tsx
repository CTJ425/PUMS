import { formatMesoCompact } from "../lib/format.ts";

interface PriceRangeRailProps {
  currentMin: number;
  rangeMin: number;
  rangeMax: number;
  median?: number | null;
  targetPrice?: number | null;
}

/** Calibrated horizontal price spectrum showing where currentMin stands vs min/median/max. */
export function PriceRangeRail({
  currentMin,
  rangeMin,
  rangeMax,
  median,
  targetPrice,
}: PriceRangeRailProps) {
  const span = Math.max(1, rangeMax - rangeMin);
  const clampPct = (val: number) =>
    Math.max(0, Math.min(100, ((val - rangeMin) / span) * 100));

  const currentPct = clampPct(currentMin);
  const medianPct = median != null ? clampPct(median) : null;
  const targetPct = targetPrice != null ? clampPct(targetPrice) : null;

  return (
    <div className="w-full" aria-label={`價格區間 ${formatMesoCompact(rangeMin)} 至 ${formatMesoCompact(rangeMax)}`}>
      <div
        className="relative h-2 w-full rounded-full"
        style={{ backgroundColor: "var(--bg-subtle)" }}
      >
        {medianPct != null && (
          <div
            className="absolute top-0 bottom-0 w-0.5"
            style={{
              left: `${medianPct}%`,
              backgroundColor: "var(--text-secondary)",
            }}
            title={`中位數 ${formatMesoCompact(median)}`}
          />
        )}
        {targetPct != null && (
          <div
            className="absolute -top-0.5 -bottom-0.5 w-0.5"
            style={{
              left: `${targetPct}%`,
              backgroundColor: "var(--positive)",
            }}
            title={`目標價 ${formatMesoCompact(targetPrice)}`}
          />
        )}
        <div
          className="absolute top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border"
          style={{
            left: `${currentPct}%`,
            backgroundColor: "var(--accent)",
            borderColor: "var(--bg-surface)",
          }}
          title={`目前最低 ${formatMesoCompact(currentMin)}`}
        />
      </div>
    </div>
  );
}
