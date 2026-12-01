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

/** Shared grouped potential-grade and equipment-stat badges for Two-Tier Ledger rows and inspector panels. */
export function StatBadges({
  extra,
  maxStats = 5,
  maxPotentials = 3,
  fallbackCategoryLabel,
}: StatBadgesProps) {
  const stats = decodeStatChips(extra);
  const pot = decodePotentials(extra);
  const visibleStats = stats.slice(0, maxStats);
  const allPotLines = pot?.lines ?? [];
  const visiblePotLines = allPotLines.slice(0, maxPotentials);
  const hiddenCount =
    Math.max(0, stats.length - visibleStats.length) +
    Math.max(0, allPotLines.length - visiblePotLines.length);

  const hasGrade = Boolean(pot?.gradeLabel && pot.grade !== 0);
  const hasStats = visibleStats.length > 0;
  const hasPotGroup = hasGrade || visiblePotLines.length > 0;

  if (!hasStats && !hasPotGroup) {
    if (!fallbackCategoryLabel) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        <span
          className="whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium"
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
    <div className="flex flex-wrap items-center gap-1.5">
      {visibleStats.map((chip) => (
        <span
          key={chip}
          className="tabular-nums whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium leading-4"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-subtle)",
            color: "var(--text-primary)",
          }}
        >
          {chip}
        </span>
      ))}

      {hasStats && hasPotGroup && (
        <span
          aria-hidden="true"
          className="mx-0.5 hidden h-3.5 w-px sm:inline-block"
          style={{ backgroundColor: "var(--border-strong)" }}
        />
      )}

      {hasGrade && pot?.gradeLabel && (
        <span
          className="whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-semibold leading-4"
          style={{
            backgroundColor: gradeStyle.bg,
            color: gradeStyle.text,
            borderColor: gradeStyle.border,
          }}
        >
          {pot.gradeLabel}
        </span>
      )}

      {visiblePotLines.map((line, idx) => (
        <span
          key={`${line}-${idx}`}
          className="tabular-nums whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium leading-4"
          style={{
            borderColor: "color-mix(in srgb, var(--accent) 32%, transparent)",
            backgroundColor: "var(--accent-soft)",
            color: "var(--accent-text)",
          }}
        >
          {line}
        </span>
      ))}

      {hiddenCount > 0 && (
        <span
          className="tabular-nums whitespace-nowrap rounded border px-1.5 py-0.5 text-[11px] font-medium leading-4"
          style={{
            borderColor: "var(--border)",
            backgroundColor: "var(--bg-canvas)",
            color: "var(--text-secondary)",
          }}
          title={`另有 ${hiddenCount} 項素質／詞綴，點選商品檢視完整明細`}
        >
          +{hiddenCount}
        </span>
      )}
    </div>
  );
}
