import { useId, useState } from "react";
import type { PriceSnapshotSummary, TimeseriesPoint } from "../../shared/types.ts";
import { formatMesoCompact, formatMesoExact } from "../lib/format.ts";

interface TrendChartProps {
  points: TimeseriesPoint[];
  snapshots?: PriceSnapshotSummary[];
  targetPrice?: number | null;
  currentLowestPrice?: number | null;
}

function buildSmoothLinePath(coords: Array<{ x: number; y: number }>): string {
  if (coords.length === 0) return "";
  if (coords.length === 1) return `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  let d = `M${coords[0].x.toFixed(1)},${coords[0].y.toFixed(1)}`;
  for (let i = 0; i < coords.length - 1; i++) {
    const p0 = coords[i - 1] ?? coords[i];
    const p1 = coords[i];
    const p2 = coords[i + 1];
    const p3 = coords[i + 2] ?? p2;
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

export function TrendChart({
  points,
  snapshots = [],
  targetPrice,
  currentLowestPrice,
}: TrendChartProps) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const gradId = useId();

  const validMedians = points
    .map((p) => p.medianPrice)
    .filter((v) => Number.isFinite(v) && v > 0);
  const validSnaps = snapshots
    .map((s) => s.min_price)
    .filter((v): v is number => v != null && Number.isFinite(v) && v > 0);

  if (validMedians.length === 0 && validSnaps.length < 2) {
    return (
      <div
        className="flex h-24 items-center justify-center rounded-lg border px-3 text-center text-xs"
        style={{
          borderColor: "var(--border)",
          backgroundColor: "var(--bg-canvas)",
          color: "var(--text-secondary)",
        }}
      >
        此素質組合在所選期間內尚無足夠歷史成交走勢紀錄
      </div>
    );
  }

  const allValues = [
    ...validMedians,
    ...validSnaps,
    ...(targetPrice && targetPrice > 0 ? [targetPrice] : []),
    ...(currentLowestPrice && currentLowestPrice > 0 ? [currentLowestPrice] : []),
  ];

  const rawMin = Math.min(...allValues);
  const rawMax = Math.max(...allValues);
  const padSpan = Math.max(1, (rawMax - rawMin) * 0.12);
  const minVal = Math.max(0, rawMin - padSpan * 0.4);
  const maxVal = rawMax + padSpan * 0.6;
  const span = Math.max(1, maxVal - minVal);

  const width = 340;
  const height = 144;
  const padX = 12;
  const padY = 20;
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;

  const xForPoint = (i: number) =>
    points.length <= 1 ? padX + plotW / 2 : padX + (i / (points.length - 1)) * plotW;

  const yFor = (v: number) => padY + plotH - ((v - minVal) / span) * plotH;

  const coords = points.map((p, i) => ({ x: xForPoint(i), y: yFor(p.medianPrice) }));
  const medianPath = buildSmoothLinePath(coords);
  const baselineY = padY + plotH;
  const areaPath =
    coords.length > 1
      ? `${medianPath} L${coords[coords.length - 1].x.toFixed(1)},${baselineY.toFixed(1)} L${coords[0].x.toFixed(1)},${baselineY.toFixed(1)} Z`
      : "";

  // Align snapshots chronologically along point timestamps when points exist
  const snapPoints = snapshots.filter((s) => s.min_price != null && s.min_price > 0);
  const firstPointTs = points.length > 0 ? Date.parse(points[0].bucketDate) : NaN;
  const lastPointTs = points.length > 0 ? Date.parse(points[points.length - 1].bucketDate) : NaN;
  const timeSpan =
    Number.isFinite(firstPointTs) && Number.isFinite(lastPointTs) && lastPointTs > firstPointTs
      ? lastPointTs - firstPointTs
      : null;

  const snapCoords = snapPoints.map((s, i) => {
    const snapTs = Date.parse(s.captured_at);
    let x: number;
    if (timeSpan && Number.isFinite(snapTs)) {
      const ratio = Math.max(0, Math.min(1, (snapTs - firstPointTs) / timeSpan));
      x = padX + ratio * plotW;
    } else {
      x = snapPoints.length <= 1 ? padX + plotW / 2 : padX + (i / (snapPoints.length - 1)) * plotW;
    }
    return { x, y: yFor(s.min_price!) };
  });
  const snapPath = snapCoords.length > 1 ? buildSmoothLinePath(snapCoords) : "";

  const activePoint = hoverIdx != null && points[hoverIdx] ? points[hoverIdx] : null;
  const activeCoord = hoverIdx != null && coords[hoverIdx] ? coords[hoverIdx] : null;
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

  const tooltipLeftPct = activeCoord
    ? Math.max(18, Math.min(82, (activeCoord.x / width) * 100))
    : 50;
  const tooltipTopPx = activeCoord
    ? Math.max(4, Math.min(92, (activeCoord.y / height) * 144 - 34))
    : 8;

  return (
    <div
      className="relative rounded-lg border p-2"
      style={{
        borderColor: "var(--border)",
        backgroundColor: "var(--bg-surface)",
      }}
    >
      <div className="relative">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="h-36 w-full touch-pan-y select-none"
          role="img"
          aria-label="歷史價格走勢圖（滑鼠懸停或點擊可檢視各日價格）"
          onPointerMove={(e) => handlePointerPick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onClick={(e) => handlePointerPick(e.clientX, e.currentTarget.getBoundingClientRect())}
          onPointerLeave={() => setHoverIdx(null)}
        >
          <defs>
            <linearGradient id={gradId} x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="var(--accent)" stopOpacity="0.22" />
              <stop offset="100%" stopColor="var(--accent)" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          <line
            x1={padX}
            y1={padY + plotH / 2}
            x2={width - padX}
            y2={padY + plotH / 2}
            stroke="var(--border)"
            strokeDasharray="3 3"
            strokeWidth="1"
          />

          {areaPath && <path d={areaPath} fill={`url(#${gradId})`} />}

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
            <g>
              <line
                x1={padX}
                y1={lowestY}
                x2={width - padX}
                y2={lowestY}
                stroke="var(--accent)"
                strokeDasharray="5 3"
                strokeWidth="1.4"
              />
              <rect
                x={padX}
                y={Math.max(4, lowestY - 16)}
                width="62"
                height="14"
                rx="3"
                fill="var(--bg-surface)"
                fillOpacity="0.92"
              />
              <text
                x={padX + 2}
                y={Math.max(14, lowestY - 6)}
                fontSize="9.5"
                fontWeight="600"
                fill="var(--accent-text)"
              >
                目前最低價
              </text>
            </g>
          )}

          {medianPath && (
            <path
              d={medianPath}
              fill="none"
              stroke="var(--accent)"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}

          {snapPath && (
            <path
              d={snapPath}
              fill="none"
              stroke="var(--positive)"
              strokeWidth="1.5"
              strokeLinecap="round"
            />
          )}

          {activeCoord && (
            <line
              x1={activeCoord.x}
              y1={padY / 2}
              x2={activeCoord.x}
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
                  fill={active ? "#FFFFFF" : "var(--accent)"}
                  stroke="var(--accent)"
                  strokeWidth={active ? "2.2" : "0"}
                  pointerEvents="none"
                >
                  <title>
                    {p.bucketDate.slice(0, 10)}: 日中位 {formatMesoExact(p.medianPrice)} ({p.sampleCount} 筆)
                  </title>
                </circle>
              </g>
            );
          })}
        </svg>

        {activePoint && (
          <div
            role="status"
            data-testid="trend-tooltip"
            className="pointer-events-none absolute z-20 -translate-x-1/2 whitespace-nowrap rounded-md px-2.5 py-1 text-[11px] font-medium text-white shadow-md tabular-nums"
            style={{
              left: `${tooltipLeftPct}%`,
              top: `${tooltipTopPx}px`,
              backgroundColor: "#1F2937",
            }}
          >
            {activePoint.bucketDate.slice(5, 10).replace("-", "/")} 日中位{" "}
            <span className="font-bold">{formatMesoCompact(activePoint.medianPrice)}</span>
            <span className="ml-1.5 text-[10px] text-gray-300">
              ({activePoint.sampleCount}筆)
            </span>
          </div>
        )}
      </div>

      <div
        className="mt-1 flex items-center justify-between px-1 text-[10px] tabular-nums"
        style={{ color: "var(--text-secondary)" }}
      >
        <span>區間低 {formatMesoCompact(rawMin)}</span>
        <span>區間高 {formatMesoCompact(rawMax)}</span>
      </div>
    </div>
  );
}
