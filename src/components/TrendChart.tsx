import type { PriceSnapshotSummary, TimeseriesPoint } from "../../shared/types.ts";
import { formatMesoCompact } from "../lib/format.ts";

interface TrendChartProps {
  points: TimeseriesPoint[];
  snapshots?: PriceSnapshotSummary[];
  targetPrice?: number | null;
}

export function TrendChart({ points, snapshots = [], targetPrice }: TrendChartProps) {
  const validMedians = points
    .map((p) => p.medianPrice)
    .filter((v) => Number.isFinite(v) && v > 0);
  const validSnaps = snapshots
    .map((s) => s.min_price)
    .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);

  const allValues = [
    ...validMedians,
    ...validSnaps,
    ...(targetPrice && targetPrice > 0 ? [targetPrice] : []),
  ];

  if (allValues.length === 0) {
    return (
      <div
        className="flex h-36 items-center justify-center rounded border text-xs"
        style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
      >
        選取期間內尚無成交或追蹤紀錄
      </div>
    );
  }

  const minVal = Math.min(...allValues);
  const maxVal = Math.max(...allValues);
  const span = Math.max(1, maxVal - minVal);
  const width = 420;
  const height = 148;
  const padX = 12;
  const padY = 16;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const yFor = (v: number) =>
    padY + plotH - ((v - minVal) / span) * plotH;

  const medianPath =
    points.length > 0
      ? points
          .map((p, i) => {
            const x =
              points.length === 1
                ? padX + plotW / 2
                : padX + (i / (points.length - 1)) * plotW;
            const y = yFor(p.medianPrice);
            return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "";

  const snapPoints = snapshots.filter((s) => s.min_price != null && s.min_price > 0);
  const snapPath =
    snapPoints.length > 1
      ? snapPoints
          .map((s, i) => {
            const x = padX + (i / (snapPoints.length - 1)) * plotW;
            const y = yFor(s.min_price!);
            return `${i === 0 ? "M" : "L"}${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : "";

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between text-[11px]" style={{ color: "var(--text-secondary)" }}>
        <span className="tabular-nums">區間高 {formatMesoCompact(maxVal)}</span>
        <div className="flex items-center gap-3">
          {points.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-0.5 w-3" style={{ backgroundColor: "var(--accent)" }} />
              <span>官方日中位</span>
            </span>
          )}
          {snapPoints.length > 1 && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-0.5 w-3" style={{ backgroundColor: "var(--positive)" }} />
              <span>Supabase 即時快照</span>
            </span>
          )}
        </div>
        <span className="tabular-nums">區間低 {formatMesoCompact(minVal)}</span>
      </div>

      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="h-36 w-full rounded border"
        style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
        role="img"
        aria-label="歷史價格走勢圖"
      >
        <line
          x1={padX}
          y1={padY + plotH / 2}
          x2={width - padX}
          y2={padY + plotH / 2}
          stroke="var(--border)"
          strokeDasharray="3 3"
          strokeWidth="1"
        />

        {targetPrice != null && targetPrice > 0 && (
          <line
            x1={padX}
            y1={yFor(targetPrice)}
            x2={width - padX}
            y2={yFor(targetPrice)}
            stroke="var(--positive)"
            strokeDasharray="4 2"
            strokeWidth="1.2"
          />
        )}

        {medianPath && (
          <path
            d={medianPath}
            fill="none"
            stroke="var(--accent)"
            strokeWidth="2"
            strokeLinejoin="round"
          />
        )}

        {points.map((p, i) => {
          const x =
            points.length === 1
              ? padX + plotW / 2
              : padX + (i / (points.length - 1)) * plotW;
          return (
            <circle
              key={p.bucketDate}
              cx={x}
              cy={yFor(p.medianPrice)}
              r="2.5"
              fill="var(--accent)"
            >
              <title>
                {p.bucketDate}: 中位 {formatMesoCompact(p.medianPrice)} ({p.sampleCount} 筆)
              </title>
            </circle>
          );
        })}

        {snapPath && (
          <path
            d={snapPath}
            fill="none"
            stroke="var(--positive)"
            strokeWidth="1.75"
            strokeLinejoin="round"
          />
        )}
      </svg>

      {points.length > 0 && (
        <div className="flex justify-between text-[11px] tabular-nums" style={{ color: "var(--text-secondary)" }}>
          <span>{points[0].bucketDate}</span>
          <span>{points[points.length - 1].bucketDate}</span>
        </div>
      )}
    </div>
  );
}
