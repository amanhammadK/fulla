import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api";
import {
  formatReadableTime,
  humanFieldLabel,
  humanPauseReason,
  humanTitle,
  humanValueHint,
  relTime,
} from "../lib/humanize";
import type { DraftPolicy, PlanSummary, StagedAction } from "../types";
import { LogoMark } from "./Logo";
import { RiskTag, StateTag } from "./Signals";

interface ReviewProps {
  plans: PlanSummary[];
  selectedPlanId: string;
  onSelectPlan: (planId: string) => void;
  actions: StagedAction[];
  policy: DraftPolicy | null;
  onRefresh: () => Promise<void>;
  onToast: (message: string, onUndo?: () => Promise<void> | void) => void;
  onRunScenario: (scenarioId: string) => Promise<void>;
}

type FilterKey = "all" | "needs_review" | "approved" | "done" | "blocked";
type FieldType = "string" | "number" | "boolean" | "json";

interface FieldEntry {
  key: string;
  type: FieldType;
  draft: string;
}

function toFields(args: Record<string, unknown>): FieldEntry[] {
  return Object.entries(args).map(([key, val]) => {
    if (typeof val === "number") return { key, type: "number", draft: String(val) };
    if (typeof val === "boolean") return { key, type: "boolean", draft: val ? "true" : "false" };
    if (typeof val === "string") return { key, type: "string", draft: val };
    return { key, type: "json", draft: JSON.stringify(val, null, 2) };
  });
}

function formatReadableValue(val: unknown): string {
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
}

export function Review({
  plans,
  selectedPlanId,
  onSelectPlan,
  actions,
  policy,
  onRefresh,
  onToast,
  onRunScenario,
}: ReviewProps) {
  const [filter, setFilter] = useState<FilterKey>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileOpen, setMobileOpen] = useState(false);

  const [editing, setEditing] = useState(false);
  const [rawMode, setRawMode] = useState(false);
  const [fields, setFields] = useState<FieldEntry[]>([]);
  const [rawJson, setRawJson] = useState("");
  const [editError, setEditError] = useState<string | null>(null);

  const [showTech, setShowTech] = useState(false);
  const [confirmName, setConfirmName] = useState("");
  const [busy, setBusy] = useState(false);
  const [announcement, setAnnouncement] = useState("");

  const groups = useMemo(() => {
    const needsReview = actions.filter((a) => a.status === "staged" && a.decision !== "block");
    const approved = actions.filter((a) => a.status === "approved" && a.decision !== "block");
    const done = actions.filter((a) => a.status === "applied");
    const blocked = actions.filter(
      (a) => a.decision === "block" || a.status === "rejected" || a.status === "discarded"
    );
    return { needsReview, approved, done, blocked };
  }, [actions]);

  const sections = useMemo(() => {
    const allSections = [
      { key: "needs_review" as const, label: "Needs your review", items: groups.needsReview },
      { key: "approved" as const, label: "Ready to run", items: groups.approved },
      { key: "done" as const, label: "Done", items: groups.done },
      { key: "blocked" as const, label: "Blocked or skipped", items: groups.blocked },
    ];
    if (filter === "all") return allSections.filter((s) => s.items.length > 0);
    return allSections.filter((s) => s.key === filter && s.items.length > 0);
  }, [groups, filter]);

  const flatOrdered = useMemo(() => sections.flatMap((s) => s.items), [sections]);

  useEffect(() => {
    if (!selectedId || !flatOrdered.some((a) => a.id === selectedId)) {
      setSelectedId(flatOrdered[0]?.id ?? null);
    }
  }, [flatOrdered, selectedId]);

  const selected = useMemo(
    () => actions.find((a) => a.id === selectedId) ?? null,
    [actions, selectedId]
  );

  useEffect(() => {
    setEditing(false);
    setRawMode(false);
    setEditError(null);
    setShowTech(false);
    setConfirmName("");
    if (selected) {
      setFields(toFields(selected.edited_arguments));
      setRawJson(JSON.stringify(selected.edited_arguments, null, 2));
    }
  }, [selected?.id, selected?.updated_at]);

  const speak = useCallback((msg: string) => setAnnouncement(msg), []);

  const enterEditMode = useCallback(() => {
    if (!selected || selected.status === "applied" || selected.decision === "block") return;
    setFields(toFields(selected.edited_arguments));
    setRawJson(JSON.stringify(selected.edited_arguments, null, 2));
    setEditError(null);
    setEditing(true);
  }, [selected]);

  const saveEdit = async () => {
    if (!selected) return;
    setEditError(null);
    let nextArgs: Record<string, unknown> = {};
    if (rawMode) {
      try {
        const parsed = JSON.parse(rawJson);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
          setEditError("Details must be a valid JSON object.");
          return;
        }
        nextArgs = parsed as Record<string, unknown>;
      } catch (err) {
        setEditError(err instanceof Error ? err.message : "Invalid JSON.");
        return;
      }
    } else {
      for (const f of fields) {
        if (f.type === "number") {
          const n = Number(f.draft);
          if (f.draft.trim() === "" || Number.isNaN(n)) {
            setEditError(`"${humanFieldLabel(f.key)}" must be a number.`);
            return;
          }
          nextArgs[f.key] = n;
        } else if (f.type === "boolean") {
          nextArgs[f.key] = f.draft === "true";
        } else if (f.type === "json") {
          try {
            nextArgs[f.key] = JSON.parse(f.draft);
          } catch (err) {
            setEditError(`"${humanFieldLabel(f.key)}" has invalid formatting.`);
            return;
          }
        } else {
          nextArgs[f.key] = f.draft;
        }
      }
    }

    setBusy(true);
    try {
      await api.editAction(selected.id, nextArgs);
      setEditing(false);
      await onRefresh();
      const title = humanTitle(selected.server_name, selected.tool_name, nextArgs);
      speak(`Saved edits for ${title}.`);
      onToast(`Saved changes for ${title}`);
    } catch (err) {
      setEditError(err instanceof Error ? err.message : "Could not save changes.");
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = useCallback(
    async (action: StagedAction) => {
      if (action.status !== "staged" || action.decision === "block") return;
      setBusy(true);
      try {
        await api.approveAction(action.id);
        await onRefresh();
        const title = humanTitle(action.server_name, action.tool_name, action.edited_arguments);
        speak(`Marked ${title} ready to run.`);
        onToast(`Marked "${title}" ready to run`);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Could not approve action.");
      } finally {
        setBusy(false);
      }
    },
    [onRefresh, onToast, speak]
  );

  const handleMoveBack = useCallback(
    async (action: StagedAction) => {
      if (action.decision === "block" || action.status === "applied" || action.status === "staged") {
        return;
      }
      setBusy(true);
      try {
        await api.holdAction(action.id);
        await onRefresh();
        const title = humanTitle(action.server_name, action.tool_name, action.edited_arguments);
        speak(`Moved ${title} back to review.`);
        onToast(`Moved "${title}" back to review`);
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Could not move action back.");
      } finally {
        setBusy(false);
      }
    },
    [onRefresh, onToast, speak]
  );

  const handleReject = useCallback(
    async (action: StagedAction) => {
      if (action.decision === "block" || action.status === "applied") return;
      setBusy(true);
      try {
        await api.rejectAction(action.id);
        await onRefresh();
        const title = humanTitle(action.server_name, action.tool_name, action.edited_arguments);
        speak(`Blocked ${title}.`);
        onToast(`Blocked "${title}"`, async () => {
          await api.holdAction(action.id);
          await onRefresh();
          speak(`Restored ${title} to review.`);
        });
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Could not block action.");
      } finally {
        setBusy(false);
      }
    },
    [onRefresh, onToast, speak]
  );

  const handleRun = useCallback(
    async (action: StagedAction) => {
      if (action.decision === "block") return;
      setBusy(true);
      try {
        const res = await api.applyAction(action.id);
        await onRefresh();
        if (res.duplicate_prevented) {
          speak("Blocked duplicate run automatically.");
          onToast("Duplicate blocked safely: this action already ran once");
        } else {
          speak("Action completed once.");
          onToast("Action ran safely and was locked against duplicates");
        }
      } catch (err) {
        onToast(err instanceof Error ? err.message : "Action failed.");
      } finally {
        setBusy(false);
      }
    },
    [onRefresh, onToast, speak]
  );

  const handleRunApproved = useCallback(async () => {
    if (!selectedPlanId || groups.approved.length === 0) return;
    setBusy(true);
    try {
      const res = await api.applyPlanApproved(selectedPlanId);
      await onRefresh();
      const msg =
        res.duplicates_prevented.length > 0
          ? `Ran ${res.applied_count} approved (${res.duplicates_prevented.length} duplicate blocked)`
          : `Ran ${res.applied_count} approved actions`;
      speak(msg);
      onToast(msg);
    } finally {
      setBusy(false);
    }
  }, [selectedPlanId, groups.approved.length, onRefresh, onToast, speak]);

  const confirmInputRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();

      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        if (
          selected &&
          (selected.status === "staged" || selected.status === "approved") &&
          selected.decision !== "block" &&
          !document.querySelector('[role="dialog"]') &&
          !editing
        ) {
          e.preventDefault();
          const needsConfirm =
            selected.risk_level === "destructive" &&
            (policy?.require_confirm_for_destructive ?? true);
          if (needsConfirm && confirmName.trim() !== selected.tool_name) {
            confirmInputRef.current?.focus();
          } else {
            void handleRun(selected);
          }
        }
        return;
      }

      if (
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        target?.isContentEditable ||
        document.querySelector('[role="dialog"]')
      ) {
        if (e.key === "Escape" && editing) {
          e.preventDefault();
          setEditing(false);
        }
        return;
      }

      if (e.key === "Escape") {
        if (editing) {
          e.preventDefault();
          setEditing(false);
        } else if (mobileOpen) {
          e.preventDefault();
          setMobileOpen(false);
        }
        return;
      }

      if (e.shiftKey && e.key === "Enter") {
        if (groups.approved.length > 0) {
          e.preventDefault();
          void handleRunApproved();
        }
        return;
      }

      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === "j" || e.key === "J" || e.key === "ArrowDown") {
        if (flatOrdered.length === 0) return;
        e.preventDefault();
        const idx = selectedId ? flatOrdered.findIndex((a) => a.id === selectedId) : -1;
        setSelectedId(flatOrdered[(idx + 1) % flatOrdered.length].id);
      } else if (e.key === "k" || e.key === "K" || e.key === "ArrowUp") {
        if (flatOrdered.length === 0) return;
        e.preventDefault();
        const idx = selectedId ? flatOrdered.findIndex((a) => a.id === selectedId) : 0;
        setSelectedId(flatOrdered[(idx - 1 + flatOrdered.length) % flatOrdered.length].id);
      } else if (e.key === "a" || e.key === "A") {
        if (selected && selected.status === "staged" && selected.decision !== "block") {
          e.preventDefault();
          void handleApprove(selected);
        }
      } else if (e.key === "r" || e.key === "R") {
        if (selected && selected.status !== "applied" && selected.decision !== "block") {
          e.preventDefault();
          void handleReject(selected);
        }
      } else if (e.key === "u" || e.key === "U") {
        if (
          selected &&
          selected.decision !== "block" &&
          selected.status !== "staged" &&
          selected.status !== "applied"
        ) {
          e.preventDefault();
          void handleMoveBack(selected);
        }
      } else if (e.key === "e" || e.key === "E") {
        if (selected && selected.status !== "applied" && selected.decision !== "block") {
          e.preventDefault();
          enterEditMode();
        }
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    editing,
    mobileOpen,
    selected,
    selectedId,
    flatOrdered,
    policy,
    confirmName,
    groups.approved.length,
    enterEditMode,
    handleApprove,
    handleMoveBack,
    handleReject,
    handleRun,
    handleRunApproved,
  ]);

  const renderDetailContent = (isMobileSheet: boolean) => {
    if (!selected) {
      return (
        <div className="h-full min-h-[420px] flex flex-col items-center justify-center gap-4 p-8 text-center max-w-md mx-auto">
          <LogoMark size={28} />
          <div className="space-y-1.5">
            <h2 className="font-display m-0 text-[20px] font-semibold" style={{ color: "var(--fg)" }}>
              Nothing waiting right now
            </h2>
            <p className="m-0 text-[14px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
              Pick any paused action from the left, or load a sample workflow to see how editing and
              approvals work.
            </p>
          </div>
          <button
            type="button"
            onClick={() => void onRunScenario("prod_incident")}
            className="btn-primary"
          >
            Try database and Stripe example
          </button>
        </div>
      );
    }

    const title = humanTitle(selected.server_name, selected.tool_name, selected.edited_arguments);
    const ruleId = selected.redteam_findings[0]?.rule_id;
    const isBlocked = selected.decision === "block";
    const isNeedsReview = selected.status === "staged" && !isBlocked;
    const isApproved = selected.status === "approved" && !isBlocked;
    const isDone = selected.status === "applied";
    const isRejected =
      !isBlocked && (selected.status === "rejected" || selected.status === "discarded");

    const needsDestructiveConfirm =
      selected.risk_level === "destructive" &&
      (policy?.require_confirm_for_destructive ?? true) &&
      !isDone &&
      !isBlocked;
    const destructiveMatched =
      !needsDestructiveConfirm || confirmName.trim() === selected.tool_name;

    const plainWhy = humanPauseReason(
      selected.risk_level,
      selected.server_name,
      selected.tool_name,
      selected.reversible,
      selected.reasons
    );

    const diffKeys = Array.from(
      new Set([
        ...Object.keys(selected.original_arguments),
        ...Object.keys(selected.edited_arguments),
      ])
    );

    return (
      <div className="min-h-full flex flex-col">
        <div className="flex-1 max-w-[740px] w-full p-6 pb-10 sm:p-9 space-y-7">
          {isMobileSheet && (
            <button
              type="button"
              onClick={() => setMobileOpen(false)}
              className="btn-secondary h-8 px-3 text-[13px]"
            >
              Back to list
            </button>
          )}

          {/* Clean Plain-English Header */}
          <div className="space-y-3 pb-5" style={{ borderBottom: "1px solid var(--rule)" }}>
            <div className="flex flex-wrap items-center gap-3">
              <StateTag status={selected.status} decision={selected.decision} ruleId={ruleId} />
              <RiskTag risk={selected.risk_level} />
              {!selected.reversible && (
                <span className="text-[12.5px] font-medium" style={{ color: "var(--peony-ink)" }}>
                  Cannot be undone
                </span>
              )}
            </div>

            <h1
              className="font-display m-0 text-[26px] font-semibold tracking-[-0.025em] leading-snug"
              style={{ color: "var(--fg)" }}
            >
              {title}
            </h1>

            <p className="m-0 text-[14.5px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
              {isBlocked
                ? "Fulla stopped this request automatically before it could run."
                : plainWhy}
            </p>
          </div>

          {/* Security Stop Callout */}
          {selected.redteam_findings.length > 0 && (
            <div
              role="alert"
              className="p-4 rounded-[14px] space-y-1.5"
              style={{
                backgroundColor: "var(--peony-wash)",
                border: "1.5px solid var(--sweet-peony)",
                boxShadow: "0 3px 0 var(--peony-lip)",
              }}
            >
              {selected.redteam_findings.map((f, idx) => (
                <div key={`${f.rule_id}-${idx}`} className="space-y-1">
                  <div className="text-[14px] font-semibold" style={{ color: "var(--peony-ink)" }}>
                    Why it was blocked automatically
                  </div>
                  <p className="m-0 text-[14px]" style={{ color: "var(--fg)" }}>
                    {f.summary}
                  </p>
                  <code className="block text-[12px]" style={{ color: "var(--fg-2)" }}>
                    Rule {f.rule_id}: {f.evidence}
                  </code>
                </div>
              ))}
            </div>
          )}

          {/* Readable Action Details / Friendly Inline Editor */}
          <div className="space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h2 className="m-0 text-[14.5px] font-semibold" style={{ color: "var(--fg)" }}>
                Details of this action
              </h2>

              {!editing && !isDone && !isBlocked && (
                <button
                  type="button"
                  onClick={enterEditMode}
                  className="btn-secondary h-8 px-3 text-[13px]"
                >
                  Edit details
                </button>
              )}
            </div>

            {editing ? (
              <div className="sheet p-5 space-y-4" style={{ borderColor: "var(--rule-strong)" }}>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px]" style={{ color: "var(--fg-2)" }}>
                    Change any detail below before allowing this action to run.
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (!rawMode) {
                        setRawJson(JSON.stringify(selected.edited_arguments, null, 2));
                      }
                      setRawMode((m) => !m);
                      setEditError(null);
                    }}
                    className="btn-ghost h-7 px-2 text-[12.5px] shrink-0"
                  >
                    {rawMode ? "Simple fields" : "Raw JSON"}
                  </button>
                </div>

                {rawMode ? (
                  <textarea
                    rows={7}
                    aria-label="Raw JSON arguments"
                    value={rawJson}
                    onChange={(e) => setRawJson(e.target.value)}
                    spellCheck={false}
                    className="field w-full p-3 font-mono text-[13px] resize-y"
                  />
                ) : fields.length === 0 ? (
                  <p className="m-0 text-[13.5px]" style={{ color: "var(--fg-3)" }}>
                    This action has no editable fields.
                  </p>
                ) : (
                  <div className="space-y-3.5">
                    {fields.map((entry, idx) => {
                      const fid = `rev-field-${selected.id}-${idx}`;
                      const hint = humanValueHint(entry.key, entry.draft);
                      return (
                        <div key={entry.key} className="space-y-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <label
                              htmlFor={fid}
                              className="block text-[13px] font-medium"
                              style={{ color: "var(--fg)" }}
                            >
                              {humanFieldLabel(entry.key)}
                            </label>
                            {hint && (
                              <span
                                className="text-[12.5px] font-medium tabular"
                                style={{ color: "var(--accent)" }}
                              >
                                Equals {hint}
                              </span>
                            )}
                          </div>
                          {entry.type === "json" || entry.draft.length > 72 ? (
                            <textarea
                              id={fid}
                              rows={3}
                              value={entry.draft}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFields((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, draft: val } : it))
                                );
                              }}
                              className="field w-full px-3 py-2 text-[13.5px]"
                            />
                          ) : entry.type === "boolean" ? (
                            <select
                              id={fid}
                              value={entry.draft}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFields((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, draft: val } : it))
                                );
                              }}
                              className="field w-full px-3 py-2 text-[13.5px]"
                            >
                              <option value="true">Yes (true)</option>
                              <option value="false">No (false)</option>
                            </select>
                          ) : (
                            <input
                              id={fid}
                              type={entry.type === "number" ? "number" : "text"}
                              value={entry.draft}
                              onChange={(e) => {
                                const val = e.target.value;
                                setFields((prev) =>
                                  prev.map((it, i) => (i === idx ? { ...it, draft: val } : it))
                                );
                              }}
                              className="field w-full px-3 py-2 text-[13.5px]"
                            />
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}

                {editError && (
                  <p role="alert" className="m-0 text-[13px]" style={{ color: "var(--peony-ink)" }}>
                    {editError}
                  </p>
                )}

                <div className="flex items-center gap-2.5 pt-1">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void saveEdit()}
                    className="btn-primary"
                  >
                    Save changes
                  </button>
                  <button type="button" onClick={() => setEditing(false)} className="btn-ghost">
                    Cancel
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="sheet overflow-hidden divide-y"
                style={{ borderColor: "var(--rule)" }}
              >
                {diffKeys.length === 0 ? (
                  <div className="px-4 py-3 text-[13.5px]" style={{ color: "var(--fg-3)" }}>
                    No extra details attached.
                  </div>
                ) : (
                  diffKeys.map((k) => {
                    const origVal = selected.original_arguments[k];
                    const curVal = selected.edited_arguments[k];
                    const changed =
                      selected.was_edited && JSON.stringify(origVal) !== JSON.stringify(curVal);
                    const origHint = humanValueHint(k, origVal);
                    const curHint = humanValueHint(k, curVal);

                    return (
                      <div
                        key={k}
                        className="px-4 py-3 grid grid-cols-1 sm:grid-cols-[160px_1fr] gap-1.5 sm:gap-4 items-baseline"
                        style={{ borderColor: "var(--rule)" }}
                      >
                        <div className="text-[13px] font-medium" style={{ color: "var(--fg-2)" }}>
                          {humanFieldLabel(k)}
                        </div>

                        {changed ? (
                          <div className="space-y-1.5">
                            {origVal !== undefined && (
                              <div
                                className="px-3 py-1.5 rounded-[8px] text-[13px] break-all"
                                style={{
                                  backgroundColor: "var(--peony-wash)",
                                  color: "var(--peony-ink)",
                                }}
                              >
                                <span className="font-semibold mr-2">Was:</span>
                                <span className="font-mono">{formatReadableValue(origVal)}</span>
                                {origHint && <span className="ml-2">({origHint})</span>}
                              </div>
                            )}
                            {curVal !== undefined && (
                              <div
                                className="px-3 py-1.5 rounded-[8px] text-[13px] break-all"
                                style={{
                                  backgroundColor: "var(--celadon-wash)",
                                  color: "var(--celadon-ink)",
                                }}
                              >
                                <span className="font-semibold mr-2">Now:</span>
                                <span className="font-mono">{formatReadableValue(curVal)}</span>
                                {curHint && <span className="ml-2">({curHint})</span>}
                              </div>
                            )}
                          </div>
                        ) : (
                          <div className="text-[13.5px] break-all" style={{ color: "var(--fg)" }}>
                            <span className={k === "sql" || k === "command" || k === "url" ? "font-mono text-[13px]" : ""}>
                              {formatReadableValue(curVal)}
                            </span>
                            {curHint && (
                              <span
                                className="ml-2 text-[12.5px] font-medium"
                                style={{ color: "var(--fg-2)" }}
                              >
                                ({curHint})
                              </span>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            )}
          </div>

          {/* Completed Safely Card */}
          {isDone && selected.upstream_result && (
            <div
              className="p-4 rounded-[14px] space-y-2"
              style={{
                backgroundColor: "var(--celadon-wash)",
                border: "1.5px solid var(--primary-border)",
                boxShadow: "0 3px 0 var(--primary-lip)",
              }}
            >
              <div className="text-[14px] font-semibold" style={{ color: "var(--celadon-ink)" }}>
                Completed safely
              </div>
              <p className="m-0 text-[13.5px] leading-[1.55]" style={{ color: "var(--fg)" }}>
                Ran once at {formatReadableTime(selected.applied_at)}. Fulla saved a safety
                lock so the agent cannot accidentally run this action a second time.
              </p>
            </div>
          )}

          {/* Destructive Type-to-Confirm Gate */}
          {needsDestructiveConfirm && (
            <div
              className="p-4 rounded-[14px] space-y-2"
              style={{
                backgroundColor: "var(--peony-wash)",
                border: "1.5px solid var(--sweet-peony)",
                boxShadow: "0 3px 0 var(--peony-lip)",
              }}
            >
              <label
                htmlFor={
                  isMobileSheet ? "destructive-confirm-input-mobile" : "destructive-confirm-input"
                }
                className="block text-[13.5px]"
                style={{ color: "var(--fg)" }}
              >
                This cannot be undone. Type{" "}
                <code className="font-mono font-semibold" style={{ color: "var(--peony-ink)" }}>
                  {selected.tool_name}
                </code>{" "}
                below to unlock running it:
              </label>
              <input
                ref={isMobileSheet ? undefined : confirmInputRef}
                id={
                  isMobileSheet ? "destructive-confirm-input-mobile" : "destructive-confirm-input"
                }
                type="text"
                value={confirmName}
                onChange={(e) => setConfirmName(e.target.value)}
                placeholder={selected.tool_name}
                autoComplete="off"
                className="field w-full max-w-xs px-3 py-1.5 font-mono text-[13px]"
              />
            </div>
          )}

          {/* Quiet Collapsible Technical Info */}
          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowTech((s) => !s)}
              aria-expanded={showTech}
              className="bg-transparent border-0 p-0 text-[12.5px] cursor-pointer hover:underline underline-offset-4"
              style={{ color: "var(--fg-3)" }}
            >
              {showTech ? "Hide technical details" : "Show technical details"}
            </button>

            {showTech && (
              <dl
                className="mt-3 p-3.5 m-0 grid grid-cols-[auto_1fr] gap-x-5 gap-y-1.5 text-[12px]"
                style={{
                  backgroundColor: "var(--bg-subtle)",
                  border: "1px solid var(--rule)",
                }}
              >
                <dt style={{ color: "var(--fg-3)" }}>Tool ID</dt>
                <dd className="m-0 font-mono" style={{ color: "var(--fg)" }}>
                  {selected.server_name}.{selected.tool_name}
                </dd>
                <dt style={{ color: "var(--fg-3)" }}>Safety lock</dt>
                <dd className="m-0 font-mono break-all" style={{ color: "var(--fg)" }}>
                  {selected.idempotency_key}
                </dd>
                {typeof selected.upstream_result?.receipt_id === "string" && (
                  <>
                    <dt style={{ color: "var(--fg-3)" }}>Receipt ID</dt>
                    <dd className="m-0 font-mono" style={{ color: "var(--fg)" }}>
                      {selected.upstream_result.receipt_id}
                    </dd>
                  </>
                )}
              </dl>
            )}
          </div>
        </div>

        {/* Sticky Bottom Action Bar */}
        <div
          className="sticky bottom-0 px-6 sm:px-9 py-3.5 flex flex-wrap items-center gap-2.5"
          style={{ backgroundColor: "var(--surface)", borderTop: "1px solid var(--rule)" }}
        >
          {isNeedsReview && (
            <>
              <button
                type="button"
                disabled={busy || !destructiveMatched}
                onClick={() => void handleRun(selected)}
                className="btn-primary"
              >
                Allow and run
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleApprove(selected)}
                className="btn-secondary"
              >
                Approve for later
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReject(selected)}
                className="btn-danger"
              >
                Block this
              </button>
            </>
          )}

          {isApproved && (
            <>
              <button
                type="button"
                disabled={busy || !destructiveMatched}
                onClick={() => void handleRun(selected)}
                className="btn-primary"
              >
                Run now
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleMoveBack(selected)}
                className="btn-secondary"
              >
                Move back
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleReject(selected)}
                className="btn-danger"
              >
                Block this
              </button>
            </>
          )}

          {isDone && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleRun(selected)}
              className="btn-secondary"
            >
              Test duplicate lock
            </button>
          )}

          {isRejected && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void handleMoveBack(selected)}
              className="btn-secondary"
            >
              Move back to review
            </button>
          )}

          {isBlocked && (
            <span className="text-[13.5px]" style={{ color: "var(--fg-2)" }}>
              Blocked automatically before reaching your apps.
            </span>
          )}
        </div>
      </div>
    );
  };

  const filterChips: Array<{ id: FilterKey; label: string; count: number }> = [
    { id: "all", label: "All", count: actions.length },
    { id: "needs_review", label: "To review", count: groups.needsReview.length },
    { id: "approved", label: "Ready", count: groups.approved.length },
    { id: "done", label: "Done", count: groups.done.length },
    { id: "blocked", label: "Blocked", count: groups.blocked.length },
  ];

  return (
    <div className="flex-1 min-[900px]:grid min-[900px]:grid-cols-[420px_1fr] min-[900px]:h-[calc(100vh-64px)]">
      <div className="sr-only" aria-live="polite">
        {announcement}
      </div>

      {/* Left Queue */}
      <div
        className="flex flex-col min-[900px]:h-full min-[900px]:overflow-y-auto"
        style={{
          backgroundColor: "var(--surface)",
          borderRight: "1px solid var(--rule)",
        }}
      >
        {/* Integrated Queue Header (Session selector + simple filters in one compact area) */}
        <div
          className="px-4 py-3 space-y-2.5 shrink-0"
          style={{
            backgroundColor: "var(--bg-subtle)",
            borderBottom: "1px solid var(--rule)",
          }}
        >
          {plans.length > 0 && (
            <div className="flex items-center gap-2">
              <label
                htmlFor="active-plan-select"
                className="text-[12.5px] font-medium shrink-0"
                style={{ color: "var(--fg-2)" }}
              >
                Session
              </label>
              <select
                id="active-plan-select"
                value={selectedPlanId}
                onChange={(e) => onSelectPlan(e.target.value)}
                className="field h-8 px-2.5 text-[13px] flex-1 min-w-0 truncate"
              >
                {plans.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.total_actions})
                  </option>
                ))}
              </select>
            </div>
          )}

          <div
            role="group"
            aria-label="Filter paused actions"
            className="flex flex-wrap items-center gap-1"
          >
            {filterChips.map((chip) => {
              const active = filter === chip.id;
              return (
                <button
                  key={chip.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setFilter(chip.id)}
                  className="px-2.5 py-1 rounded-[8px] text-[12px] cursor-pointer tabular"
                  style={{
                    backgroundColor: active ? "var(--french-blue)" : "var(--surface)",
                    color: active ? "#f9f9f9" : "var(--fg-2)",
                    border: active ? "1.5px solid #23215e" : "1.5px solid var(--rule)",
                    fontWeight: active ? 600 : 500,
                  }}
                >
                  {chip.label}
                  {chip.count > 0 || chip.id === "all" ? ` (${chip.count})` : ""}
                </button>
              );
            })}
          </div>
        </div>

        {sections.length === 0 ? (
          <div className="p-6 space-y-4">
            <p className="m-0 text-[14px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
              No actions here yet. Load a sample workflow to try editing details, approving safe
              changes, and watching dangerous requests get stopped.
            </p>
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void onRunScenario("prod_incident")}
                className="btn-primary w-full"
              >
                Try database and Stripe refund
              </button>
              <button
                type="button"
                onClick={() => void onRunScenario("inbox_triage")}
                className="btn-secondary w-full"
              >
                Try email and GitHub cleanup
              </button>
            </div>
          </div>
        ) : (
          <div role="listbox" aria-label="Actions in current session" className="flex-1">
            {sections.map((sec) => (
              <div key={sec.key}>
                <div
                  className="sticky top-0 z-10 px-4 py-1.5 text-[12px] font-semibold"
                  style={{
                    backgroundColor: "var(--bg-subtle)",
                    color: "var(--fg-2)",
                    borderBottom: "1px solid var(--rule)",
                  }}
                >
                  {sec.label} ({sec.items.length})
                </div>

                {sec.items.map((a) => {
                  const isSel = selected?.id === a.id;
                  const title = humanTitle(a.server_name, a.tool_name, a.edited_arguments);
                  const rule = a.redteam_findings[0]?.rule_id;
                  const isBlocked = a.decision === "block";

                  return (
                    <button
                      key={a.id}
                      type="button"
                      role="option"
                      aria-selected={isSel}
                      onClick={() => {
                        setSelectedId(a.id);
                        if (window.innerWidth < 900) {
                          setMobileOpen(true);
                        }
                      }}
                      className="w-full px-4 py-3.5 flex items-start justify-between gap-3 text-left border-0 cursor-pointer hover:bg-[var(--hover)]"
                      style={{
                        backgroundColor: isSel ? "var(--surface-active)" : "transparent",
                        boxShadow: isSel
                          ? `inset 3px 0 0 ${isBlocked ? "var(--sweet-peony)" : "var(--rule-anchor)"}`
                          : "none",
                        borderBottom: "1px solid var(--rule)",
                      }}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-[14px] font-medium truncate" style={{ color: "var(--fg)" }}>
                          {title}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px]">
                          <RiskTag risk={a.risk_level} />
                          <span style={{ color: "var(--fg-3)" }}>{relTime(a.created_at)}</span>
                          {a.was_edited && (
                            <span className="font-semibold" style={{ color: "var(--celadon-ink)" }}>
                              Edited
                            </span>
                          )}
                        </div>
                      </div>

                      <div className="shrink-0 pt-0.5">
                        <StateTag status={a.status} decision={a.decision} ruleId={rule} />
                      </div>
                    </button>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Right Desk Space */}
      <div className="hidden min-[900px]:block h-full overflow-y-auto" style={{ backgroundColor: "var(--bg)" }}>
        {renderDetailContent(false)}
      </div>

      {/* Mobile Full-screen Detail */}
      {mobileOpen && selected && (
        <div
          className="min-[900px]:hidden fixed inset-0 z-40 overflow-y-auto"
          style={{ backgroundColor: "var(--bg)" }}
        >
          {renderDetailContent(true)}
        </div>
      )}
    </div>
  );
}
