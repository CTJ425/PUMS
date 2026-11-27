export function formatMesoExact(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  return Math.round(value).toLocaleString("zh-TW");
}

export function formatMesoCompact(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (value >= 1e8) {
    const num = value / 1e8;
    const rounded = Math.round(num * 10) / 10;
    const text =
      num >= 10 || Number.isInteger(rounded)
        ? Math.round(num).toLocaleString("zh-TW")
        : rounded.toFixed(1);
    return `${text}億`;
  }
  if (value >= 1e4) {
    return `${Math.round(value / 1e4).toLocaleString("zh-TW")}萬`;
  }
  return Math.round(value).toLocaleString("zh-TW");
}

export function formatSpreadPercent(current: number | null | undefined, baseline: number | null | undefined): {
  label: string;
  direction: "down" | "up" | "flat";
} | null {
  if (
    current == null ||
    baseline == null ||
    !Number.isFinite(current) ||
    !Number.isFinite(baseline) ||
    baseline <= 0
  ) {
    return null;
  }
  const pct = ((current - baseline) / baseline) * 100;
  if (Math.abs(pct) < 0.05) return { label: "0%", direction: "flat" };
  const formatted = Math.abs(pct) >= 100 ? Math.round(pct).toLocaleString("zh-TW") : pct.toFixed(1);
  return {
    label: `${pct > 0 ? "+" : ""}${formatted}%`,
    direction: pct < 0 ? "down" : "up",
  };
}

const KST_OFFSET_MS = 9 * 3600 * 1000;

export function formatRelativeTime(isoOrEpoch: string | number | null | undefined): string {
  if (!isoOrEpoch) return "—";
  const isNumericEpoch =
    typeof isoOrEpoch === "number" ||
    (typeof isoOrEpoch === "string" && /^\d+$/.test(isoOrEpoch));
  let ts = isNumericEpoch ? Number(isoOrEpoch) : Date.parse(String(isoOrEpoch));
  if (!Number.isFinite(ts)) return "—";

  // Upstream market epoch-ms fields (latestCreatedAt / createdAt) are shifted by KST (UTC+9)
  const now = Date.now();
  if (isNumericEpoch && ts - now > 60_000 && ts - now <= 10 * 3600 * 1000) {
    ts -= KST_OFFSET_MS;
  }

  const diffSec = Math.round((now - ts) / 1000);
  if (diffSec < 60) return "剛剛";
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小時前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(ts).toLocaleDateString("zh-TW");
}
