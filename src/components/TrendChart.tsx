import { useState } from "react";
import type { PriceSnapshotSummary, TimeseriesPoint } from "../../shared/types.ts";
import { formatMesoCompact, formatMesoExact } from "../lib/format.ts";

interface TrendChartProps {
  points: TimeseriesPoint[];
  snapshots?: PriceSnapshotSummary[];
  targetPrice?: number | null;
  currentLowestPrice?: number | null;
}

export function TrendChart({
  points,
  snapshots = [],
  targetPrice,
  currentLowestPrice,
}: TrendChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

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
    ...(currentLowestPrice && currentLowestPrice > 0 ? [currentLowestPrice] : []),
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
  const padY = 18;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const xForPoint = (i: number) =>
    points.length <= 1 ? padX + plotW / 2 : padX + (i / (points.length - 1)) * plotW;

  const yFor = (v: number) => padY + plotH - ((v - minVal) / span) * plotH;

  const medianPath =
    points.length > 0
      ? points
          .map((p, i) => `${i === 0 ? "M" : "L"}${xForPoint(i).toFixed(1)},${yFor(p.medianPrice).toFixed(1)}`)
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

  const activePoint = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : null;
  const lowestY =
    currentLowestPrice != null && currentLowestPrice > 0 ? yFor(currentLowestPrice) : null;

  const handlePointerPick = (clientX: number, rect: DOMRect) => {
    if (points.length === 0 || rect.width <= 0) return;
    const svgX = ((clientX - rect.left) / rect.width) * width;
    let bestIdx = 0;
    let bestDist = Infinity;
    for (let i = 0; i < points.length; i++) {
      const dist = Math.abs(xForPoint(i) - svgX);
      if (dist < bestDist) {
        bestDist = dist;
        bestIdx = i;
      }
    }
    setHoverIdx(bestIdx);
  };

  return (
    <div className="space-y-1.5">
      <div
        className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
        style={{ color: "var(--text-secondary)" }}
      >
        <span className="tabular-nums">區間高 {formatMesoCompact(maxVal)}</span>
        <div className="flex flex-wrap items-center gap-2.5">
          {points.length > 0 && (
            <span className="inline-flex items-center gap-1">
              <span className="inline-block h-0.5 w-3" style={{ backgroundColor: "var(--accent)" }} />
              <span>官方日中位</span>
            </span>
          )}
          {lowestY != null && (
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block w-3 border-t border-dashed"
                style={{ borderColor: "var(--negative)" }}
              />
              <span>目前最低 {formatMesoCompact(currentLowestPrice!)}</span>
            </span>
          )}
          {snapPoints.length > 1 && (
            <span className="inline-flex items-center gap-1">
              <span
                className="inline-block h-0.5 w-3"
                style={{ backgroundColor: "var(--positive)" }}
              />
              <span>即時快照</span>
            </span>
          )}
        </div>
        <span className="tabular-nums">區間低 {formatMesoCompact(minVal)}</span>
      </div>

      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-36 w-full touch-pan-y rounded border"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-canvas)" }}
          role="img"
          aria-label="歷史價格走勢圖（滑鼠懸停或點擊可檢視各日價格）"
          onPointerMove={(e) => handlePointerPick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onClick={(e) => handlePointerPick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerLeave={() => setHoverIdx(null)}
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

          {lowestY != null && (
            <line
              x1={padX}
              y1={lowestY}
              x2={width - padX}
              y2={lowestY}
              stroke="var(--negative)"
              strokeDasharray="5 3"
              strokeWidth="1.35"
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

          {activePoint && hoverIdx != null && (
            <line
              x1={xForPoint(hoverIdx)}
              y1={padY / 2}
              x2={xForPoint(hoverIdx)}
              y2={height - padY / 2}
              stroke="var(--border-strong)"
              strokeDasharray="2 2"
              strokeWidth="1"
            />
          )}

          {points.map((p, i) => {
            const x = xForPoint(i);
            const y = yFor(p.medianPrice);
            const active = i === hoverIdx;
            return (
              <g key={p.bucketDate}>
                <circle
                  cx={x}
                  cy={y}
                  r="11"
                  fill="transparent"
                  className="cursor-pointer"
                  onPointerEnter={() => setHoverIdx(i)}
                  onClick={(e) => {
                    e.stopPropagation();
                    setHoverIdx(i);
                  }}
                />
                <circle
                  cx={x}
                  cy={y}
                  r={active ? "4.5" : "2.5"}
                  fill={active ? "var(--text-primary)" : "var(--accent)"}
                  stroke={active ? "var(--accent)" : "none"}
                  strokeWidth={active ? "2" : "0"}
                  pointerEvents="none"
                >
                  <title>
                    {p.bucketDate}: 中位 {formatMesoCompact(p.medianPrice)} ({p.sampleCount} 筆)
                  </title>
                </circle>
              </g>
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

        {activePoint && (
          <div
            role="status"
            data-testid="trend-tooltip"
            className="mt-1.5 flex flex-wrap items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-[11px] tabular-nums"
            style={{
              borderColor: "var(--border-strong)",
              backgroundColor: "var(--bg-canvas)",
              color: "var(--text-primary)",
            }}
          >
            <span className="font-semibold">{activePoint.bucketDate.slice(0, 10)}</span>
            <span>
              日中位{" "}
              <strong style={{ color: "var(--accent)" }}>
                {formatMesoExact(activePoint.medianPrice)}
              </strong>{" "}
              ({formatMesoCompact(activePoint.medianPrice)})
            </span>
            <span style={{ color: "var(--text-secondary)" }}>
              高 {formatMesoCompact(activePoint.maxPrice)} / 低 {formatMesoCompact(activePoint.minPrice)}
            </span>
          </div>
        )}
      </div>

      {points.length > 0 && (
        <div
          className="flex justify-between text-[10px] tabular-nums"
          style={{ color: "var(--text-secondary)" }}
        >
          <span>{points[0].bucketDate.slice(0, 10)}</span>
          <span>{points[points.length - 1].bucketDate.slice(0, 10)}</span>
        </div>
      )}
    </div>
  );
}
