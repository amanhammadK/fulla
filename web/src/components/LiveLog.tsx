import { useMemo, useState } from "react";
import { formatReadableTime, humanTitle } from "../lib/humanize";
import type { ExecutionEvent } from "../types";
import { RiskTag } from "./Signals";

interface LiveLogProps {
  events: ExecutionEvent[];
  sseConnected: boolean;
}

const EVENT_META: Record<
  ExecutionEvent["event_type"],
  { label: string; bg: string; fg: string }
> = {
  read_passthrough: {
    label: "Ran safely",
    bg: "var(--celadon-wash)",
    fg: "var(--celadon-ink)",
  },
  write_staged: {
    label: "Paused for review",
    bg: "var(--glaucous-wash)",
    fg: "var(--glaucous-ink)",
  },
  redteam_blocked: {
    label: "Blocked",
    bg: "var(--peony-solid-bg)",
    fg: "var(--peony-solid-fg)",
  },
  action_edited: {
    label: "Edited",
    bg: "var(--glaucous-wash)",
    fg: "var(--glaucous-ink)",
  },
  action_approved: {
    label: "Approved",
    bg: "var(--celadon-solid-bg)",
    fg: "var(--celadon-solid-fg)",
  },
  action_rejected: {
    label: "Skipped",
    bg: "var(--surface-2)",
    fg: "var(--fg-2)",
  },
  action_applied: {
    label: "Done",
    bg: "var(--celadon-wash)",
    fg: "var(--celadon-ink)",
  },
  action_failed: {
    label: "Failed",
    bg: "var(--peony-wash)",
    fg: "var(--peony-ink)",
  },
  duplicate_prevented: {
    label: "Duplicate blocked",
    bg: "var(--glaucous-wash)",
    fg: "var(--glaucous-ink)",
  },
  plan_discarded: {
    label: "Cleared",
    bg: "var(--surface-2)",
    fg: "var(--fg-2)",
  },
};

export function LiveLog({ events, sseConnected }: LiveLogProps) {
  const [filter, setFilter] = useState<string>("all");

  const filtered = useMemo(() => {
    if (filter === "all") return events;
    if (filter === "passed") return events.filter((e) => e.event_type === "read_passthrough");
    if (filter === "wait") return events.filter((e) => e.event_type === "write_staged");
    if (filter === "stop")
      return events.filter(
        (e) => e.event_type === "redteam_blocked" || e.event_type === "action_rejected"
      );
    if (filter === "done")
      return events.filter((e) =>
        ["action_applied", "action_approved", "action_edited", "duplicate_prevented"].includes(
          e.event_type
        )
      );
    return events;
  }, [events, filter]);

  return (
    <div className="space-y-6">
      <div
        className="flex flex-wrap items-baseline justify-between gap-4 pb-5"
        style={{ borderBottom: "1px solid var(--rule)" }}
      >
        <div className="space-y-1 max-w-2xl">
          <h1
            className="font-display m-0 text-[28px] font-semibold tracking-[-0.025em]"
            style={{ color: "var(--fg)" }}
          >
            Activity
          </h1>
          <p className="m-0 text-[14.5px]" style={{ color: "var(--fg-2)" }}>
            A live history of everything your agent tried to do, what ran automatically, and what
            Fulla paused or blocked.
          </p>
        </div>

        <div className="inline-flex items-center gap-2 text-[13px]" style={{ color: "var(--fg-2)" }}>
          <span
            className="w-2 h-2 rounded-full inline-block"
            style={{ backgroundColor: sseConnected ? "var(--celadon)" : "var(--sweet-peony)" }}
            aria-hidden="true"
          />
          <span>{sseConnected ? "Live updates on" : "Reconnecting"}</span>
        </div>
      </div>

      <div role="group" aria-label="Filter activity" className="flex flex-wrap items-center gap-1.5">
        {[
          { id: "all", label: `All (${events.length})` },
          { id: "passed", label: "Ran safely" },
          { id: "wait", label: "Paused" },
          { id: "stop", label: "Blocked or skipped" },
          { id: "done", label: "Completed or edited" },
        ].map((f) => {
          const active = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              aria-pressed={active}
              onClick={() => setFilter(f.id)}
              className="px-3.5 py-1.5 rounded-[9px] text-[13px] cursor-pointer tabular"
              style={{
                backgroundColor: active ? "var(--french-blue)" : "var(--surface)",
                color: active ? "#f9f9f9" : "var(--fg-2)",
                border: active ? "1.5px solid #23215e" : "1.5px solid var(--card-border)",
                boxShadow: active ? "0 2px 0 #23215e" : "0 2px 0 var(--card-lip)",
                fontWeight: active ? 600 : 500,
              }}
            >
              {f.label}
            </button>
          );
        })}
      </div>

      <div aria-live="polite" className="sheet overflow-hidden">
        {filtered.length === 0 ? (
          <p className="m-0 p-6 text-[14px]" style={{ color: "var(--fg-2)" }}>
            No activity matches this filter yet. Click "Try an example" in the top bar to see live
            events appear here.
          </p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-[13.5px]">
              <thead>
                <tr
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    color: "var(--fg-2)",
                    borderBottom: "1px solid var(--rule-strong)",
                  }}
                >
                  <th className="py-2.5 px-4 font-semibold">Time</th>
                  <th className="py-2.5 px-3 font-semibold">What happened</th>
                  <th className="py-2.5 px-3 font-semibold">Action</th>
                  <th className="py-2.5 px-3 font-semibold">Risk</th>
                  <th className="py-2.5 px-4 font-semibold">Note</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((evt) => {
                  const meta = EVENT_META[evt.event_type] ?? {
                    label: evt.event_type.replace(/_/g, " "),
                    bg: "var(--surface-2)",
                    fg: "var(--fg-2)",
                  };
                  const isStop = evt.event_type === "redteam_blocked";

                  return (
                    <tr
                      key={evt.id}
                      style={{
                        borderBottom: "1px solid var(--rule)",
                        backgroundColor: isStop ? "var(--peony-wash)" : "transparent",
                      }}
                    >
                      <td className="py-2.5 px-4 text-[12.5px] tabular whitespace-nowrap" style={{ color: "var(--fg-3)" }}>
                        {formatReadableTime(evt.timestamp)}
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <span
                          className="state-tag"
                          style={{ backgroundColor: meta.bg, color: meta.fg }}
                        >
                          {meta.label}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <div className="font-medium" style={{ color: "var(--fg)" }}>
                          {humanTitle(evt.server_name, evt.tool_name, {})}
                        </div>
                        <code className="text-[11.5px]" style={{ color: "var(--fg-3)" }}>
                          {evt.server_name}.{evt.tool_name}
                        </code>
                      </td>
                      <td className="py-2.5 px-3 whitespace-nowrap">
                        <RiskTag risk={evt.risk_level} />
                      </td>
                      <td className="py-2.5 px-4 text-[13.5px]" style={{ color: "var(--fg-2)" }}>
                        {evt.summary}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
