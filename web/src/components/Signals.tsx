import type { ActionStatus, RiskLevel } from "../types";

export const RISK_META: Record<
  RiskLevel,
  { label: string; colorVar: string; barVar: string }
> = {
  read: { label: "Safe read", colorVar: "var(--read-ink)", barVar: "var(--glaucous)" },
  write: { label: "Changes data", colorVar: "var(--write-ink)", barVar: "var(--french-blue)" },
  external: { label: "Sends outside", colorVar: "var(--external-ink)", barVar: "var(--glaucous)" },
  destructive: {
    label: "Permanent",
    colorVar: "var(--peony-ink)",
    barVar: "var(--sweet-peony)",
  },
};

export function RiskTag({ risk }: { risk: RiskLevel }) {
  const meta = RISK_META[risk];
  return (
    <span
      className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold whitespace-nowrap"
      style={{ color: meta.colorVar }}
    >
      <span
        aria-hidden="true"
        className="w-2 h-2 rounded-full shrink-0"
        style={{ backgroundColor: meta.barVar }}
      />
      <span>{meta.label}</span>
    </span>
  );
}

export function StateTag({
  status,
  decision,
  ruleId,
}: {
  status: ActionStatus;
  decision?: "stage" | "block" | "pass_through";
  ruleId?: string;
}) {
  if (decision === "pass_through") {
    return (
      <span
        className="state-tag"
        style={{
          backgroundColor: "var(--celadon-wash)",
          color: "var(--celadon-ink)",
        }}
      >
        Ran safely
      </span>
    );
  }

  if (decision === "block") {
    return (
      <span
        className="state-tag"
        style={{
          backgroundColor: "var(--peony-solid-bg)",
          color: "var(--peony-solid-fg)",
        }}
        title={ruleId ? `Blocked by safety rule ${ruleId}` : "Blocked by safety rule"}
      >
        Blocked
      </span>
    );
  }

  const map: Record<
    ActionStatus,
    { label: string; bg: string; fg: string }
  > = {
    staged: {
      label: "Needs review",
      bg: "var(--glaucous-wash)",
      fg: "var(--glaucous-ink)",
    },
    approved: {
      label: "Ready to run",
      bg: "var(--celadon-solid-bg)",
      fg: "var(--celadon-solid-fg)",
    },
    applied: {
      label: "Done",
      bg: "var(--celadon-wash)",
      fg: "var(--celadon-ink)",
    },
    rejected: {
      label: "Skipped",
      bg: "var(--surface-2)",
      fg: "var(--fg-2)",
    },
    discarded: {
      label: "Skipped",
      bg: "var(--surface-2)",
      fg: "var(--fg-2)",
    },
    applying: {
      label: "Running",
      bg: "var(--glaucous-wash)",
      fg: "var(--glaucous-ink)",
    },
    failed: {
      label: "Failed",
      bg: "var(--peony-wash)",
      fg: "var(--peony-ink)",
    },
  };

  const cfg = map[status];
  return (
    <span
      className="state-tag"
      style={{
        backgroundColor: cfg.bg,
        color: cfg.fg,
      }}
    >
      {cfg.label}
    </span>
  );
}
