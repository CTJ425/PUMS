import type {
  ApiHourlyBucket,
  ApiLevelBreakdown,
  ApiMetricsSummary,
  ApiRouteMetric,
} from "../lib/api.ts";

interface MetricsChartsProps {
  summary: ApiMetricsSummary;
  hourly: ApiHourlyBucket[];
  byLevel: ApiLevelBreakdown;
  byRoute: ApiRouteMetric[];
}

function formatHourLabel(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${String(d.getHours()).padStart(2, "0")}:00`;
}

export function MetricsCharts({ summary, hourly, byLevel, byRoute }: MetricsChartsProps) {
  const maxTotal = Math.max(1, ...hourly.map((h) => h.total));
  const maxMs = Math.max(100, summary.p95_ms, ...hourly.map((h) => h.avg_ms));
  const maxRouteMs = Math.max(1, ...byRoute.map((r) => r.avg_ms));

  // Donut chart geometry (r = 38, circumference = 2 * pi * 38 ≈ 238.76)
  const r = 38;
  const circ = 2 * Math.PI * r;
  const levelTotal = byLevel.info + byLevel.warn + byLevel.error;
  const infoLen = levelTotal > 0 ? (byLevel.info / levelTotal) * circ : circ;
  const warnLen = levelTotal > 0 ? (byLevel.warn / levelTotal) * circ : 0;
  const errorLen = levelTotal > 0 ? (byLevel.error / levelTotal) * circ : 0;

  // Latency line chart geometry (viewBox 480 x 140)
  const chartW = 480;
  const chartH = 140;
  const padL = 36;
  const padR = 12;
  const padT = 14;
  const padB = 22;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;

  const latencyPoints = hourly.map((h, i) => {
    const x =
      hourly.length > 1
        ? padL + (i / (hourly.length - 1)) * plotW
        : padL + plotW / 2;
    const y = padT + plotH - (h.avg_ms / maxMs) * plotH;
    return { x, y, h };
  });
  const linePath =
    latencyPoints.length > 0
      ? latencyPoints.map((p, idx) => `${idx === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ")
      : "";
  const areaPath =
    latencyPoints.length > 1
      ? `${linePath} L${latencyPoints[latencyPoints.length - 1].x.toFixed(1)},${(padT + plotH).toFixed(1)} L${latencyPoints[0].x.toFixed(1)},${(padT + plotH).toFixed(1)} Z`
      : "";
  const p95Y = padT + plotH - (Math.min(summary.p95_ms, maxMs) / maxMs) * plotH;

  return (
    <div className="space-y-4">
      {/* Row 1: Two primary 24h time-series charts */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Chart A: 24h Hourly Requests & Errors Bar Chart */}
        <section
          className="rounded-xl border p-4"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-bold">24 小時每小時事件與錯誤趨勢</h2>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                橘色：正常事件 · 紅色：錯誤／429（共 {summary.total_events} 筆）
              </p>
            </div>
            <span
              className="tabular-nums rounded px-2 py-0.5 text-[11px] font-semibold"
              style={{
                backgroundColor: summary.error_count > 0 ? "var(--negative-soft)" : "var(--positive-soft)",
                color: summary.error_count > 0 ? "var(--negative)" : "var(--positive-ink)",
              }}
            >
              錯誤 {summary.error_count}
            </span>
          </div>

          {hourly.length === 0 ? (
            <p className="py-10 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              尚未累積每小時趨勢資料（請確認已執行 0006 migration）
            </p>
          ) : (
            <svg
              viewBox={`0 0 ${chartW} ${chartH}`}
              className="h-40 w-full"
              role="img"
              aria-label="24 小時每小時事件與錯誤趨勢長條圖"
            >
              {/* Horizontal grid lines */}
              {[0, 0.5, 1].map((ratio) => {
                const y = padT + plotH * (1 - ratio);
                return (
                  <g key={ratio}>
                    <line
                      x1={padL}
                      x2={chartW - padR}
                      y1={y}
                      y2={y}
                      stroke="var(--border)"
                      strokeDasharray={ratio === 0 ? undefined : "3 3"}
                    />
                    <text
                      x={padL - 5}
                      y={y + 3}
                      textAnchor="end"
                      fontSize="9"
                      fill="var(--text-secondary)"
                    >
                      {Math.round(maxTotal * ratio)}
                    </text>
                  </g>
                );
              })}

              {hourly.map((h, i) => {
                const slotW = plotW / hourly.length;
                const barW = Math.max(4, slotW - 4);
                const x = padL + i * slotW + (slotW - barW) / 2;
                const okCount = Math.max(0, h.total - h.errors);
                const totalH = (h.total / maxTotal) * plotH;
                const errH = (h.errors / maxTotal) * plotH;
                const okH = Math.max(0, totalH - errH);
                const yOk = padT + plotH - okH;
                const yErr = yOk - errH;
                const label = formatHourLabel(h.hour);
                return (
                  <g key={h.hour}>
                    <title>
                      {`${label}：總計 ${h.total} 筆（正常 ${okCount} / 錯誤 ${h.errors}）`}
                    </title>
                    {okH > 0 && (
                      <rect
                        x={x}
                        y={yOk}
                        width={barW}
                        height={okH}
                        rx="2"
                        fill="var(--accent)"
                        opacity="0.85"
                      />
                    )}
                    {errH > 0 && (
                      <rect
                        x={x}
                        y={yErr}
                        width={barW}
                        height={errH}
                        rx="2"
                        fill="var(--negative)"
                      />
                    )}
                    {i % 4 === 0 && (
                      <text
                        x={x + barW / 2}
                        y={chartH - 5}
                        textAnchor="middle"
                        fontSize="9"
                        fill="var(--text-secondary)"
                      >
                        {label}
                      </text>
                    )}
                  </g>
                );
              })}
            </svg>
          )}
        </section>

        {/* Chart B: 24h API Average Latency Line Chart */}
        <section
          className="rounded-xl border p-4"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <div className="mb-3 flex items-center justify-between gap-2">
            <div>
              <h2 className="text-xs font-bold">24 小時 API 回應延遲趨勢（ms）</h2>
              <p className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                平均 {summary.avg_ms} ms · P95 參考線 {summary.p95_ms} ms
              </p>
            </div>
            <span
              className="tabular-nums rounded px-2 py-0.5 text-[11px] font-semibold"
              style={{ backgroundColor: "var(--accent-soft)", color: "var(--accent-text)" }}
            >
              Avg {summary.avg_ms} ms
            </span>
          </div>

          {hourly.length === 0 ? (
            <p className="py-10 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              尚未累積每小時延遲資料
            </p>
          ) : (
            <svg
              viewBox={`0 0 ${chartW} ${chartH}`}
              className="h-40 w-full"
              role="img"
              aria-label="24 小時 API 回應延遲折線圖"
            >
              {[0, 0.5, 1].map((ratio) => {
                const y = padT + plotH * (1 - ratio);
                return (
                  <g key={ratio}>
                    <line
                      x1={padL}
                      x2={chartW - padR}
                      y1={y}
                      y2={y}
                      stroke="var(--border)"
                      strokeDasharray={ratio === 0 ? undefined : "3 3"}
                    />
                    <text
                      x={padL - 5}
                      y={y + 3}
                      textAnchor="end"
                      fontSize="9"
                      fill="var(--text-secondary)"
                    >
                      {Math.round(maxMs * ratio)}
                    </text>
                  </g>
                );
              })}

              {/* P95 reference line */}
              {summary.p95_ms > 0 && (
                <g>
                  <line
                    x1={padL}
                    x2={chartW - padR}
                    y1={p95Y}
                    y2={p95Y}
                    stroke="var(--negative)"
                    strokeWidth="1"
                    strokeDasharray="4 3"
                    opacity="0.7"
                  />
                  <text
                    x={chartW - padR - 2}
                    y={Math.max(padT + 9, p95Y - 3)}
                    textAnchor="end"
                    fontSize="8.5"
                    fill="var(--negative)"
                  >
                    P95 {summary.p95_ms}ms
                  </text>
                </g>
              )}

              {areaPath && <path d={areaPath} fill="var(--accent)" opacity="0.14" />}
              {linePath && (
                <path
                  d={linePath}
                  fill="none"
                  stroke="var(--accent)"
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                />
              )}

              {latencyPoints.map((p, i) => (
                <g key={p.h.hour}>
                  <title>{`${formatHourLabel(p.h.hour)}：平均 ${p.h.avg_ms} ms（API ${p.h.api_count} 次）`}</title>
                  <circle cx={p.x} cy={p.y} r="2.5" fill="var(--accent)" />
                  {i % 4 === 0 && (
                    <text
                      x={p.x}
                      y={chartH - 5}
                      textAnchor="middle"
                      fontSize="9"
                      fill="var(--text-secondary)"
                    >
                      {formatHourLabel(p.h.hour)}
                    </text>
                  )}
                </g>
              ))}
            </svg>
          )}
        </section>
      </div>

      {/* Row 2: Donut Level Breakdown + Route Latency Horizontal Bars */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[280px_1fr]">
        {/* Chart C: Log Level Donut */}
        <section
          className="flex flex-col justify-between rounded-xl border p-4"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <h2 className="mb-3 text-xs font-bold">日誌健康度分佈（24h）</h2>
          <div className="flex items-center justify-around gap-3">
            <svg viewBox="0 0 100 100" className="h-28 w-28 shrink-0" role="img" aria-label="日誌等級分佈圓環圖">
              <circle cx="50" cy="50" r={r} fill="none" stroke="var(--bg-subtle)" strokeWidth="12" />
              <g transform="rotate(-90 50 50)">
                <circle
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  stroke="var(--positive)"
                  strokeWidth="12"
                  strokeDasharray={`${infoLen} ${circ}`}
                  strokeDashoffset="0"
                />
                {warnLen > 0 && (
                  <circle
                    cx="50"
                    cy="50"
                    r={r}
                    fill="none"
                    stroke="var(--accent)"
                    strokeWidth="12"
                    strokeDasharray={`${warnLen} ${circ}`}
                    strokeDashoffset={-infoLen}
                  />
                )}
                {errorLen > 0 && (
                  <circle
                    cx="50"
                    cy="50"
                    r={r}
                    fill="none"
                    stroke="var(--negative)"
                    strokeWidth="12"
                    strokeDasharray={`${errorLen} ${circ}`}
                    strokeDashoffset={-(infoLen + warnLen)}
                  />
                )}
              </g>
              <text
                x="50"
                y="48"
                textAnchor="middle"
                fontSize="15"
                fontWeight="700"
                fill="var(--text-primary)"
              >
                {levelTotal}
              </text>
              <text
                x="50"
                y="60"
                textAnchor="middle"
                fontSize="8.5"
                fill="var(--text-secondary)"
              >
                總事件
              </text>
            </svg>

            <ul className="space-y-2 text-xs">
              {[
                { label: "INFO", val: byLevel.info, color: "var(--positive)" },
                { label: "WARN", val: byLevel.warn, color: "var(--accent)" },
                { label: "ERROR", val: byLevel.error, color: "var(--negative)" },
              ].map((item) => {
                const pct = levelTotal > 0 ? Math.round((item.val / levelTotal) * 100) : 0;
                return (
                  <li key={item.label} className="flex items-center gap-2 tabular-nums">
                    <span
                      className="inline-block h-2.5 w-2.5 rounded-full"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="w-11 font-mono font-semibold">{item.label}</span>
                    <span className="font-bold">{item.val}</span>
                    <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
                      ({pct}%)
                    </span>
                  </li>
                );
              })}
            </ul>
          </div>
          <div
            className="mt-3 flex items-center justify-between border-t pt-2 text-[11px] tabular-nums"
            style={{ borderColor: "var(--border)", color: "var(--text-secondary)" }}
          >
            <span>Cron 排程：{summary.cron_runs} 次</span>
            <span>429 限流：{summary.rate_limit_count} 次</span>
          </div>
        </section>

        {/* Chart D: Per-Route Latency Horizontal Bar Chart */}
        <section
          className="rounded-xl border p-4"
          style={{ borderColor: "var(--border)", backgroundColor: "var(--bg-surface)" }}
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-xs font-bold">各 API 路由平均回應時間比較</h2>
            <span className="text-[11px]" style={{ color: "var(--text-secondary)" }}>
              條長為平均 ms，右側附呼叫次數與異常
            </span>
          </div>

          {byRoute.length === 0 ? (
            <p className="py-8 text-center text-xs" style={{ color: "var(--text-secondary)" }}>
              近 24 小時尚無 API 路由統計資料
            </p>
          ) : (
            <div className="space-y-2.5">
              {byRoute.map((row) => {
                const pct = Math.max(4, Math.round((row.avg_ms / maxRouteMs) * 100));
                return (
                  <div key={row.route} className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                      <span className="truncate font-mono font-semibold">{row.route}</span>
                      <span className="shrink-0 tabular-nums" style={{ color: "var(--text-secondary)" }}>
                        <strong style={{ color: "var(--text-primary)" }}>{row.avg_ms} ms</strong>
                        {" · "}最高 {row.max_ms} ms · {row.count} 次
                        {row.errors > 0 && (
                          <span className="ml-1.5 font-semibold" style={{ color: "var(--negative)" }}>
                            ({row.errors} 錯誤)
                          </span>
                        )}
                      </span>
                    </div>
                    <div
                      className="h-2 w-full overflow-hidden rounded-full"
                      style={{ backgroundColor: "var(--bg-subtle)" }}
                    >
                      <div
                        className="h-full rounded-full transition-all"
                        style={{
                          width: `${pct}%`,
                          backgroundColor: row.errors > 0 ? "var(--negative)" : "var(--accent)",
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
