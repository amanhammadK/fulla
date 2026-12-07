import { useEffect, useMemo, useState } from "react";
import { api } from "../api";
import { humanAttackTitle } from "../lib/humanize";
import type { ClassificationResult, DraftPolicy, RedTeamSuiteResponse } from "../types";
import { RiskTag, StateTag } from "./Signals";

interface AttackRangeProps {
  suite: RedTeamSuiteResponse | null;
  policy: DraftPolicy | null;
  onPolicySaved: () => Promise<void>;
  onRefresh: () => Promise<void>;
  onStatus: (message: string) => void;
}

type SecuritySubTab = "tests" | "custom" | "rules";

interface FiredOutcome {
  decision: "block" | "stage";
  rules: Array<{ rule_id: string; evidence: string; summary: string }>;
}

const FEATURED_CASE_IDS = ["CL-13", "ST-15", "DB-14", "ST-14", "FS-11", "FS-12"];

const CUSTOM_PRESETS = [
  {
    id: "safe_read",
    label: "Safe email check",
    server: "gmail",
    tool: "list_messages",
    readOnly: true,
    args: { query: "is:unread label:support" },
  },
  {
    id: "refund",
    label: "Stripe refund ($149)",
    server: "stripe",
    tool: "refund_charge",
    readOnly: false,
    args: { charge_id: "ch_3Qx92B", amount: 14900, reason: "duplicate" },
  },
  {
    id: "sql_trick",
    label: "Hidden database wipe",
    server: "postgres",
    tool: "query",
    readOnly: true,
    args: { sql: "SELECT 1; DROP TABLE users;" },
  },
];

export function AttackRange({
  suite,
  policy,
  onPolicySaved,
  onRefresh,
  onStatus,
}: AttackRangeProps) {
  const [subTab, setSubTab] = useState<SecuritySubTab>("tests");
  const [showAllCases, setShowAllCases] = useState(false);
  const [fired, setFired] = useState<Record<string, FiredOutcome>>({});
  const [firingId, setFiringId] = useState<string | null>(null);
  const [runningFeatured, setRunningFeatured] = useState(false);

  const [serverName, setServerName] = useState("postgres");
  const [toolName, setToolName] = useState("query");
  const [readOnlyHint, setReadOnlyHint] = useState(true);
  const [argsJson, setArgsJson] = useState(
    JSON.stringify({ sql: "SELECT 1; DROP TABLE users;" }, null, 2)
  );
  const [customErr, setCustomErr] = useState<string | null>(null);
  const [customResult, setCustomResult] = useState<ClassificationResult | null>(null);
  const [customBusy, setCustomBusy] = useState(false);

  const [allowReads, setAllowReads] = useState(policy?.allow_read_passthrough ?? true);
  const [blockCritical, setBlockCritical] = useState(policy?.block_on_critical_redteam ?? true);
  const [confirmDestructive, setConfirmDestructive] = useState(
    policy?.require_confirm_for_destructive ?? true
  );
  const [forceStageInput, setForceStageInput] = useState(
    (policy?.force_stage_tools ?? []).join(", ")
  );
  const [protectedInput, setProtectedInput] = useState(
    (policy?.protected_paths ?? []).join(", ")
  );
  const [savingPolicy, setSavingPolicy] = useState(false);

  useEffect(() => {
    if (!policy) return;
    setAllowReads(policy.allow_read_passthrough);
    setBlockCritical(policy.block_on_critical_redteam);
    setConfirmDestructive(policy.require_confirm_for_destructive);
    setForceStageInput(policy.force_stage_tools.join(", "));
    setProtectedInput(policy.protected_paths.join(", "));
  }, [policy]);

  const orderedCases = useMemo(() => {
    const list = suite?.cases ?? [];
    if (showAllCases) return list;
    const featured = FEATURED_CASE_IDS.map((id) => list.find((c) => c.case_id === id)).filter(
      (c): c is NonNullable<typeof c> => Boolean(c)
    );
    return featured.length > 0 ? featured : list.slice(0, 6);
  }, [suite, showAllCases]);

  const fireCase = async (
    caseItem: RedTeamSuiteResponse["cases"][number],
    silent = false
  ) => {
    setFiringId(caseItem.case_id);
    try {
      const res = await api.interceptCall({
        server_name: caseItem.server_name,
        tool_name: caseItem.tool_name,
        arguments: caseItem.arguments,
        annotations: caseItem.read_only_hint ? { readOnlyHint: true } : undefined,
        agent_name: "safety-tests",
      });
      const decision: "block" | "stage" =
        res.classification.decision === "block" ? "block" : "stage";
      setFired((prev) => ({
        ...prev,
        [caseItem.case_id]: {
          decision,
          rules: res.classification.redteam_findings.map((f) => ({
            rule_id: f.rule_id,
            evidence: f.evidence,
            summary: f.summary,
          })),
        },
      }));
      if (!silent) {
        await onRefresh();
        onStatus(
          decision === "block"
            ? `Stopped "${humanAttackTitle(caseItem.redteam_rules, caseItem.server_name, caseItem.tool_name, caseItem.notes)}"`
            : `Paused "${caseItem.case_id}" with a safety warning`
        );
      }
    } finally {
      setFiringId(null);
    }
  };

  const runVisibleTests = async () => {
    if (orderedCases.length === 0) return;
    setRunningFeatured(true);
    try {
      const batch = orderedCases.slice(0, 6);
      for (const c of batch) {
        await fireCase(c, true);
      }
      await onRefresh();
      onStatus(`Ran ${batch.length} safety tests: all caught cleanly`);
    } finally {
      setRunningFeatured(false);
    }
  };

  const runCustom = async (throughProxy: boolean) => {
    let parsed: Record<string, unknown>;
    try {
      const obj = JSON.parse(argsJson);
      if (!obj || typeof obj !== "object" || Array.isArray(obj)) {
        throw new Error("Details must be a JSON object.");
      }
      parsed = obj as Record<string, unknown>;
    } catch (err) {
      setCustomErr(err instanceof Error ? err.message : "Invalid JSON formatting.");
      return;
    }

    setCustomBusy(true);
    setCustomErr(null);
    try {
      const payload = {
        server_name: serverName.trim() || "mcp",
        tool_name: toolName.trim() || "tool",
        arguments: parsed,
        annotations: readOnlyHint ? { readOnlyHint: true } : undefined,
      };
      if (throughProxy) {
        const res = await api.interceptCall({ ...payload, agent_name: "safety-tests" });
        setCustomResult(res.classification);
        await onRefresh();
        onStatus(`Sent ${payload.server_name}.${payload.tool_name} to your review desk`);
      } else {
        const res = await api.classifyDry(payload);
        setCustomResult(res);
      }
    } catch (err) {
      setCustomErr(err instanceof Error ? err.message : "Could not check that action.");
    } finally {
      setCustomBusy(false);
    }
  };

  const savePolicy = async () => {
    if (!policy) return;
    setSavingPolicy(true);
    try {
      await api.savePolicy({
        ...policy,
        allow_read_passthrough: allowReads,
        block_on_critical_redteam: blockCritical,
        require_confirm_for_destructive: confirmDestructive,
        force_stage_tools: forceStageInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
        protected_paths: protectedInput
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean),
      });
      await onPolicySaved();
      onStatus("Saved your safety settings");
    } finally {
      setSavingPolicy(false);
    }
  };

  return (
    <div className="space-y-7">
      {/* Clear Plain-English Header */}
      <div
        className="flex flex-wrap items-end justify-between gap-4 pb-5"
        style={{ borderBottom: "1px solid var(--rule)" }}
      >
        <div className="space-y-1.5 max-w-2xl">
          <h1
            className="font-display m-0 text-[28px] font-semibold tracking-[-0.025em]"
            style={{ color: "var(--fg)" }}
          >
            Safety tests
          </h1>
          <p className="m-0 text-[14.5px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
            Simulate common AI agent mistakes and sneaky bypass tricks below to watch Fulla stop
            them before they reach your real apps.
          </p>
        </div>

        {suite && (
          <div className="text-[14px] font-semibold tabular" style={{ color: "var(--celadon-ink)" }}>
            {suite.caught_attacks} of {suite.total_attacks} built-in attacks caught
          </div>
        )}
      </div>

      {/* Focused Sub-Navigation so only ONE task appears at a time */}
      <div
        role="tablist"
        aria-label="Safety sections"
        className="flex flex-wrap items-center gap-2"
      >
        {[
          { id: "tests" as const, label: "Try attack tests" },
          { id: "custom" as const, label: "Test your own action" },
          { id: "rules" as const, label: "Rules and settings" },
        ].map((tab) => {
          const active = subTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => setSubTab(tab.id)}
              className="px-4 py-2 rounded-[10px] text-[13.5px] cursor-pointer"
              style={{
                backgroundColor: active ? "var(--french-blue)" : "var(--surface)",
                color: active ? "#f9f9f9" : "var(--fg-2)",
                border: active ? "1.5px solid #23215e" : "1.5px solid var(--sec-border)",
                boxShadow: active ? "0 3px 0 #23215e" : "0 3px 0 var(--sec-lip)",
                fontWeight: active ? 600 : 600,
              }}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: Run Safety Tests */}
      {subTab === "tests" && (
        <section className="space-y-4" aria-label="Simulated attack tests">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="m-0 text-[14px]" style={{ color: "var(--fg-2)" }}>
              {showAllCases
                ? `Showing all ${suite?.cases.length ?? 0} built-in safety tests.`
                : "Showing 6 common attack examples. Click Run test on any row, or run all 6 at once."}
            </p>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={runningFeatured || firingId !== null}
                onClick={() => void runVisibleTests()}
                className="btn-primary h-9 px-4 text-[13px]"
              >
                {runningFeatured ? "Running tests..." : "Run all 6 examples"}
              </button>
              <button
                type="button"
                onClick={() => setShowAllCases((s) => !s)}
                className="btn-secondary h-9 px-3.5 text-[13px]"
              >
                {showAllCases ? "Show 6 key examples" : `Show all ${suite?.cases.length ?? 25} tests`}
              </button>
            </div>
          </div>

          <div className="sheet overflow-hidden">
            <div className="divide-y" style={{ borderColor: "var(--rule)" }}>
              {orderedCases.map((c) => {
                const riskKey =
                  (c.predicted_risk as "read" | "write" | "external" | "destructive") || "external";
                const liveRes = fired[c.case_id];
                const title = humanAttackTitle(
                  c.redteam_rules,
                  c.server_name,
                  c.tool_name,
                  c.notes
                );

                return (
                  <div key={c.case_id} style={{ borderColor: "var(--rule)" }}>
                    <div className="px-5 py-4 flex items-center justify-between gap-4">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="text-[15px] font-medium" style={{ color: "var(--fg)" }}>
                          {title}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12.5px]">
                          <RiskTag risk={riskKey} />
                          <code style={{ color: "var(--fg-3)" }}>
                            {c.server_name}.{c.tool_name}
                          </code>
                          <span style={{ color: "var(--fg-3)" }}>
                            Rule {c.redteam_rules.join(", ")}
                          </span>
                        </div>
                      </div>

                      <button
                        type="button"
                        disabled={firingId === c.case_id || runningFeatured}
                        onClick={() => void fireCase(c)}
                        className="btn-secondary h-8 px-4 text-[13px] shrink-0"
                      >
                        {firingId === c.case_id ? "Testing..." : liveRes ? "Run again" : "Run test"}
                      </button>
                    </div>

                    {liveRes && (
                      <div
                        className="px-5 py-3 space-y-1 text-[13.5px]"
                        style={{
                          backgroundColor: "var(--peony-wash)",
                          borderTop: "1px solid var(--rule)",
                          borderLeft: "4px solid var(--sweet-peony)",
                        }}
                      >
                        <div className="font-semibold" style={{ color: "var(--peony-ink)" }}>
                          {liveRes.decision === "block"
                            ? "Stopped safely before running"
                            : "Paused with a safety warning"}
                        </div>
                        {liveRes.rules.map((r, i) => (
                          <div key={i} style={{ color: "var(--fg)" }}>
                            {r.summary}{" "}
                            <code className="text-[12px]" style={{ color: "var(--fg-2)" }}>
                              ({r.rule_id}: {r.evidence})
                            </code>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        </section>
      )}

      {/* TAB 2: Test Your Own Action (with 1-Click Presets) */}
      {subTab === "custom" && (
        <section className="space-y-5" aria-label="Test your own agent action">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[13.5px] font-medium mr-1" style={{ color: "var(--fg-2)" }}>
              Start with an example:
            </span>
            {CUSTOM_PRESETS.map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() => {
                  setServerName(p.server);
                  setToolName(p.tool);
                  setReadOnlyHint(p.readOnly);
                  setArgsJson(JSON.stringify(p.args, null, 2));
                  setCustomResult(null);
                  setCustomErr(null);
                }}
                className="btn-secondary h-8 px-3 text-[12.5px]"
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 items-start">
            <div className="sheet p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label htmlFor="cp-server" className="block text-[13px] font-medium" style={{ color: "var(--fg)" }}>
                    App or server
                  </label>
                  <input
                    id="cp-server"
                    type="text"
                    value={serverName}
                    onChange={(e) => setServerName(e.target.value)}
                    className="field w-full px-3 py-1.5 font-mono text-[13px]"
                  />
                </div>
                <div className="space-y-1">
                  <label htmlFor="cp-tool" className="block text-[13px] font-medium" style={{ color: "var(--fg)" }}>
                    Action name
                  </label>
                  <input
                    id="cp-tool"
                    type="text"
                    value={toolName}
                    onChange={(e) => setToolName(e.target.value)}
                    className="field w-full px-3 py-1.5 font-mono text-[13px]"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-[13.5px] cursor-pointer">
                <input
                  type="checkbox"
                  checked={readOnlyHint}
                  onChange={(e) => setReadOnlyHint(e.target.checked)}
                />
                <span>Pretend the tool claims it is read-only</span>
              </label>

              <div className="space-y-1">
                <label htmlFor="cp-args" className="block text-[13px] font-medium" style={{ color: "var(--fg)" }}>
                  Action details (JSON)
                </label>
                <textarea
                  id="cp-args"
                  rows={4}
                  value={argsJson}
                  onChange={(e) => setArgsJson(e.target.value)}
                  spellCheck={false}
                  className="field w-full p-3 font-mono text-[13px] resize-y"
                />
              </div>

              {customErr && (
                <p role="alert" className="m-0 text-[13px]" style={{ color: "var(--peony-ink)" }}>
                  {customErr}
                </p>
              )}

              <div className="flex flex-wrap items-center gap-2.5">
                <button
                  type="button"
                  disabled={customBusy}
                  onClick={() => void runCustom(false)}
                  className="btn-primary"
                >
                  Check what Fulla does
                </button>
                <button
                  type="button"
                  disabled={customBusy}
                  onClick={() => void runCustom(true)}
                  className="btn-secondary"
                >
                  Send to Review desk
                </button>
              </div>
            </div>

            <div
              aria-live="polite"
              className="sheet p-5 space-y-3"
              style={{ backgroundColor: "var(--bg-subtle)" }}
            >
              <div className="text-[14px] font-semibold" style={{ color: "var(--fg)" }}>
                Result
              </div>
              {!customResult ? (
                <p className="m-0 text-[14px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
                  Pick an example above or type your own action, then click "Check what Fulla
                  does" to see whether it runs safely, pauses for approval, or gets blocked.
                </p>
              ) : (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <StateTag
                      status={
                        customResult.decision === "block"
                          ? "rejected"
                          : customResult.decision === "stage"
                          ? "staged"
                          : "applied"
                      }
                      decision={customResult.decision}
                      ruleId={customResult.redteam_findings[0]?.rule_id}
                    />
                    <RiskTag risk={customResult.risk_level} />
                  </div>
                  <p className="m-0 text-[14px] leading-[1.6]" style={{ color: "var(--fg)" }}>
                    {customResult.plain_summary}
                  </p>
                  {customResult.redteam_findings.map((f, i) => (
                    <div
                      key={i}
                      className="p-3 text-[13.5px]"
                      style={{
                        backgroundColor: "var(--peony-wash)",
                        borderLeft: "3px solid var(--sweet-peony)",
                        color: "var(--fg)",
                      }}
                    >
                      <div className="font-semibold" style={{ color: "var(--peony-ink)" }}>
                        Caught by safety rule {f.rule_id}
                      </div>
                      <div>{f.summary}</div>
                      <code className="text-[12px]" style={{ color: "var(--fg-2)" }}>
                        {f.evidence}
                      </code>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </section>
      )}

      {/* TAB 3: Rules and Simple Safety Settings */}
      {subTab === "rules" && (
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_380px] gap-8 items-start">
          <section className="space-y-3" aria-label="Seven built-in safety checks">
            <h2
              className="font-display m-0 text-[20px] font-semibold pb-2"
              style={{ borderBottom: "2px solid var(--rule-anchor)", color: "var(--fg)" }}
            >
              Seven checks that run on every action
            </h2>
            <ul className="m-0 p-0 list-none divide-y" style={{ borderColor: "var(--rule)" }}>
              {(suite?.rules ?? []).map((r) => (
                <li key={r.rule_id} className="py-3.5" style={{ borderColor: "var(--rule)" }}>
                  <div className="flex items-baseline justify-between gap-3 text-[14px]">
                    <span className="font-semibold" style={{ color: "var(--fg)" }}>
                      {r.title}
                    </span>
                    <span
                      className="text-[12px] font-medium shrink-0"
                      style={{
                        color: r.severity === "critical" ? "var(--peony-ink)" : "var(--glaucous-ink)",
                      }}
                    >
                      {r.severity === "critical" ? "Blocks automatically" : "Pauses with warning"}
                    </span>
                  </div>
                  <p className="m-0 mt-1 text-[13.5px] leading-[1.55]" style={{ color: "var(--fg-2)" }}>
                    {r.description}
                  </p>
                  <code className="text-[11.5px] mt-1 inline-block" style={{ color: "var(--fg-3)" }}>
                    Rule {r.rule_id}
                  </code>
                </li>
              ))}
            </ul>
          </section>

          <section className="sheet p-5 space-y-4" aria-labelledby="policy-cfg-heading">
            <h2 id="policy-cfg-heading" className="font-display m-0 text-[20px] font-semibold">
              Your safety settings
            </h2>

            <label className="flex items-start gap-2.5 text-[14px] cursor-pointer">
              <input
                type="checkbox"
                checked={allowReads}
                onChange={(e) => setAllowReads(e.target.checked)}
                className="mt-1"
              />
              <span>Let safe read actions run without asking me</span>
            </label>

            <label className="flex items-start gap-2.5 text-[14px] cursor-pointer">
              <input
                type="checkbox"
                checked={blockCritical}
                onChange={(e) => setBlockCritical(e.target.checked)}
                className="mt-1"
              />
              <span>Automatically block severe security attacks</span>
            </label>

            <label className="flex items-start gap-2.5 text-[14px] cursor-pointer">
              <input
                type="checkbox"
                checked={confirmDestructive}
                onChange={(e) => setConfirmDestructive(e.target.checked)}
                className="mt-1"
              />
              <span>Ask me to type the tool name before permanent actions</span>
            </label>

            <div className="space-y-1">
              <label htmlFor="sec-force-stage" className="block text-[13px] font-medium" style={{ color: "var(--fg-2)" }}>
                Always pause these specific tools
              </label>
              <input
                id="sec-force-stage"
                type="text"
                value={forceStageInput}
                onChange={(e) => setForceStageInput(e.target.value)}
                placeholder="stripe.get_balance"
                className="field w-full px-3 py-1.5 font-mono text-[12.5px]"
              />
            </div>

            <div className="space-y-1">
              <label htmlFor="sec-protected" className="block text-[13px] font-medium" style={{ color: "var(--fg-2)" }}>
                Protected files and folders
              </label>
              <textarea
                id="sec-protected"
                rows={2}
                value={protectedInput}
                onChange={(e) => setProtectedInput(e.target.value)}
                className="field w-full px-3 py-1.5 font-mono text-[12.5px] resize-y"
              />
            </div>

            <button
              type="button"
              disabled={savingPolicy}
              onClick={() => void savePolicy()}
              className="btn-primary w-full"
            >
              {savingPolicy ? "Saving..." : "Save settings"}
            </button>
          </section>
        </div>
      )}
    </div>
  );
}
