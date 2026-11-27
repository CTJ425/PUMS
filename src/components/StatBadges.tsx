import { decodePotentials, decodeStatChips } from "../../shared/extraKeys.ts";
import type { ExtraRecord } from "../../shared/types.ts";

interface StatBadgesProps {
  extra: ExtraRecord | null | undefined;
  maxStats?: number;
  maxPotentials?: number;
  fallbackCategoryLabel?: string | null;
}

function getGradeBadgeStyle(grade: number | null): {
  bg: string;
  text: string;
  border: string;
} {
  switch (grade) {
    case 3: // 罕見
      return {
        bg: "color-mix(in srgb, #f59e0b 16%, transparent)",
        text: "var(--accent-text)",
        border: "color-mix(in srgb, #f59e0b 40%, transparent)",
      };
    case 2: // 稀有
      return {
        bg: "color-mix(in srgb, #8b5cf6 14%, transparent)",
        text: "var(--text-primary)",
        border: "color-mix(in srgb, #8b5cf6 35%, transparent)",
      };
    case 1: // 特殊
      return {
        bg: "color-mix(in srgb, #3b82f6 14%, transparent)",
        text: "var(--text-primary)",
        border: "color-mix(in srgb, #3b82f6 35%, transparent)",
      };
    default:
      return {
        bg: "var(--bg-subtle)",
        text: "var(--text-secondary)",
        border: "var(--border)",
      };
  }
}

/** Shared color-coded potential grade and equipment stat badges for cards and inspector panels. */
export function StatBadges({
  extra,
  maxStats = 4,
  maxPotentials = 3,
  fallbackCategoryLabel,
}: StatBadgesProps) {
  const stats = decodeStatChips(extra);
  const pot = decodePotentials(extra);
  const visibleStats = stats.slice(0, maxStats);
  const visiblePotLines = pot?.lines.slice(0, maxPotentials) ?? [];
  const hasAny = Boolean(pot?.gradeLabel || visibleStats.length > 0 || visiblePotLines.length > 0);

  if (!hasAny) {
    if (!fallbackCategoryLabel) return null;
    return (
      <div className="flex flex-wrap items-center gap-1">
        <span
          className="rounded border px-1.5 py-0.5 text-[11px] font-medium"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-subtle)",
            color: "var(--text-secondary)",
          }}
        >
          {fallbackCategoryLabel}
        </span>
      </div>
    );
  }

  const gradeStyle = getGradeBadgeStyle(pot?.grade ?? null);

  return (
    <div className="flex flex-wrap items-center gap-1">
      {pot?.gradeLabel && pot.grade !== 0 && (
        <span
          className="rounded border px-1.5 py-0.5 text-[11px] font-semibold"
          style={{
            backgroundColor: gradeStyle.bg,
            color: gradeStyle.text,
            borderColor: gradeStyle.border,
          }}
        >
          {pot.gradeLabel}
        </span>
      )}
      {visibleStats.map((chip) => (
        <span
          key={chip}
          className="rounded border px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {chip}
        </span>
      ))}
      {visiblePotLines.map((line, idx) => (
        <span
          key={`${line}-${idx}`}
          className="rounded border px-1.5 py-0.5 text-[11px] font-medium tabular-nums"
          style={{
            borderColor: "color-mix(in srgb, var(--accent) 32%, transparent)",
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent-text)",
          }}
        >
          {line}
        </span>
      ))}
    </div>
  );
}
