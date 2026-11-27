import type { BenchmarkEntry } from "../../shared/types.ts";
import { formatMesoCompact, formatSpreadPercent } from "../lib/format.ts";

interface AvgSpreadBadgeProps {
  currentPrice: number;
  benchmark?: BenchmarkEntry;
}

/**
 * Displays how the current minimum listing price compares against the 30-day historical
 * weighted daily average right inside list rows.
 */
export function AvgSpreadBadge({ currentPrice, benchmark }: AvgSpreadBadgeProps) {
  if (!benchmark) {
    return (
      <div
        aria-hidden="true"
        className="h-7 w-20 shrink-0 animate-pulse rounded-md"
        style={{ backgroundColor: "var(--bg-subtle)" }}
      />
    );
  }

  if (benchmark.avgPrice30d == null) {
    return (
      <div
        className="tabular-nums shrink-0 rounded-md border px-2 py-1 text-center text-[10px] font-medium"
        style={{
          borderColor: "var(--border)",
          backgroundColor: "var(--bg-canvas)",
          color: "var(--text-secondary)",
        }}
        title={benchmark.rateLimited ? "上游查詢暫時限流，請稍後重試" : "近 30 天暫無歷史均價資料"}
      >
        {benchmark.rateLimited ? (
          <>
            <div>暫時</div>
            <div>略過</div>
          </>
        ) : (
          <>
            <div>無歷史</div>
            <div>均價</div>
          </>
        )}
      </div>
    );
  }

  const spread = formatSpreadPercent(currentPrice, benchmark.avgPrice30d);
  if (!spread) return null;

  const isDown = spread.direction === "down";
  const isUp = spread.direction === "up";

  return (
    <div
      className="tabular-nums shrink-0 rounded-md px-2 py-1 text-center leading-tight"
      style={{
        backgroundColor: isDown
          ? "var(--positive-soft)"
          : isUp
            ? "var(--negative-soft)"
            : "var(--bg-subtle)",
        color: isDown
          ? "var(--positive-ink)"
          : isUp
            ? "var(--negative)"
            : "var(--text-secondary)",
      }}
      title={`近 30 天歷史均價 ${formatMesoCompact(benchmark.avgPrice30d)}（${benchmark.sampleDays} 天樣本）`}
    >
      <div className="text-xs font-bold">{spread.label}</div>
      <div className="text-[10px] font-medium">
        較均價 {formatMesoCompact(benchmark.avgPrice30d)}
      </div>
    </div>
  );
}
