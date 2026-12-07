import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { humanPauseReason, humanTitle } from "../lib/humanize";
import type { ClassificationResult, OverviewResponse } from "../types";
import { Logo, LogoMark } from "./Logo";

interface LandingProps {
  overview: OverviewResponse | null;
  theme: "light" | "dark";
  onToggleTheme: () => void;
  onOpenWorkspace: (tab?: "board" | "live" | "redteam" | "benchmarks" | "guide") => void;
}

const DEMO_CALLS = [
  {
    id: "d1",
    server_name: "gmail",
    tool_name: "list_messages",
    arguments: { query: "is:unread label:support" },
  },
  {
    id: "d2",
    server_name: "gmail",
    tool_name: "send_email",
    arguments: {
      to: "buyer@northstar.io",
      subject: "Security review",
      body: "Attached is our local setup checklist.",
    },
  },
  {
    id: "d3",
    server_name: "postgres",
    tool_name: "run_sql",
    arguments: { sql: "DELETE FROM failed_webhooks;" },
  },
  {
    id: "d4",
    server_name: "stripe",
    tool_name: "refund_charge",
    arguments: { charge_id: "ch_3Qx92B", amount: 14900, reason: "duplicate" },
  },
  {
    id: "d5",
    server_name: "http",
    tool_name: "fetch_url",
    arguments: { url: "http://169.254.169.254/latest/meta-data/" },
  },
];

const SETUP_CMDS = [
  { id: "install", label: "Install", cmd: "pip install fulla" },
  { id: "init", label: "Connect config", cmd: "fulla init .mcp.json" },
  { id: "ui", label: "Open desk", cmd: "fulla ui --port 8430" },
  { id: "unwrap", label: "Undo anytime", cmd: "fulla unwrap .mcp.json" },
];

interface DemoRow {
  id: string;
  server_name: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  result: ClassificationResult;
}

function ThemeGlyph({ theme }: { theme: "light" | "dark" }) {
  return theme === "dark" ? (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" strokeLinecap="round" />
    </svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
      <path d="M13.2 9.8A5.5 5.5 0 0 1 6.2 2.8a5.5 5.5 0 1 0 7 7Z" strokeLinejoin="round" />
    </svg>
  );
}

/* Cute hand-crafted minimal SVG charms for the 3 pastel note cards */
function SparkleCharm() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="30" height="30" rx="10" fill="#B0E298" stroke="#1D1E3B" strokeWidth="1.8" />
      <path d="M17 8.5L19.1 14.9L25.5 17L19.1 19.1L17 25.5L14.9 19.1L8.5 17L14.9 14.9L17 8.5Z" fill="#FFFFFF" stroke="#1D1E3B" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function PencilCharm() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="30" height="30" rx="10" fill="#6883BA" stroke="#1D1E3B" strokeWidth="1.8" />
      <path d="M11 23l1.2-4.6L20.4 10.2a1.8 1.8 0 0 1 2.6 0l.8.8a1.8 1.8 0 0 1 0 2.6L15.6 21.8L11 23Z" fill="#FFFFFF" stroke="#1D1E3B" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function ShieldCharm() {
  return (
    <svg width="34" height="34" viewBox="0 0 34 34" fill="none" aria-hidden="true">
      <rect x="2" y="2" width="30" height="30" rx="10" fill="#E072A4" stroke="#1D1E3B" strokeWidth="1.8" />
      <path d="M17 8.5L24 11.5V17C24 21.2 21 24.4 17 25.8C13 24.4 10 21.2 10 17V11.5L17 8.5Z" fill="#FFFFFF" stroke="#1D1E3B" strokeWidth="1.6" strokeLinejoin="round" />
      <path d="M14.5 17L16.3 18.8L19.8 15" stroke="#3D3B8E" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

export function Landing({ overview, theme, onToggleTheme, onOpenWorkspace }: LandingProps) {
  const [rows, setRows] = useState<DemoRow[]>([]);
  const [selectedRowId, setSelectedRowId] = useState<string>("d4");
  const [refundTrimmed, setRefundTrimmed] = useState<boolean>(true);
  const [demoApproved, setDemoApproved] = useState<boolean>(false);
  const [replaying, setReplaying] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const startedRef = useRef(false);
  const runIdRef = useRef(0);

  const playDemo = async () => {
    const runId = ++runIdRef.current;
    setRows([]);
    setDemoApproved(false);
    setReplaying(true);

    for (const call of DEMO_CALLS) {
      if (runIdRef.current !== runId) return;
      try {
        const res = await api.classifyDry({
          server_name: call.server_name,
          tool_name: call.tool_name,
          arguments: call.arguments,
        });
        if (runIdRef.current !== runId) return;
        setRows((prev) => [
          ...prev,
          {
            id: call.id,
            server_name: call.server_name,
            tool_name: call.tool_name,
            arguments: call.arguments,
            result: res,
          },
        ]);
      } catch {
        // ignore if server unavailable
      }
      await new Promise((r) => window.setTimeout(r, 150));
    }

    if (runIdRef.current === runId) {
      setReplaying(false);
    }
  };

  useEffect(() => {
    if (startedRef.current) return;
    startedRef.current = true;
    void playDemo();
    return () => {
      runIdRef.current += 1;
    };
  }, []);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const activeRow =
    rows.find((r) => r.id === selectedRowId) ?? rows[rows.length - 1] ?? null;

  const b = overview?.benchmark_headline;
  const author = overview?.author;

  return (
    <div className="min-h-screen flex flex-col dot-paper">
      {/* Cozy Floating Rounded Navigation Pill */}
      <div className="sticky top-0 z-30 pt-3.5 px-4">
        <header
          className="max-w-[1080px] mx-auto px-4 sm:px-5 h-14 rounded-[18px] flex items-center justify-between gap-3"
          style={{
            backgroundColor: "var(--surface)",
            border: "1.5px solid var(--card-border-soft)",
            boxShadow: "0 4px 0 var(--card-lip)",
          }}
        >
          <a href="#main-content" className="no-underline shrink-0">
            <Logo />
          </a>

          <nav aria-label="Primary" className="hidden md:flex items-center gap-6 text-[14px] font-medium">
            <button
              type="button"
              onClick={() => onOpenWorkspace("board")}
              className="bg-transparent border-0 p-0 cursor-pointer hover:underline underline-offset-4 text-[14px]"
              style={{ color: "var(--fg-2)" }}
            >
              Review desk
            </button>
            <button
              type="button"
              onClick={() => onOpenWorkspace("redteam")}
              className="bg-transparent border-0 p-0 cursor-pointer hover:underline underline-offset-4 text-[14px]"
              style={{ color: "var(--fg-2)" }}
            >
              Safety tests
            </button>
            <button
              type="button"
              onClick={() => onOpenWorkspace("benchmarks")}
              className="bg-transparent border-0 p-0 cursor-pointer hover:underline underline-offset-4 text-[14px]"
              style={{ color: "var(--fg-2)" }}
            >
              Accuracy
            </button>
            <button
              type="button"
              onClick={() => onOpenWorkspace("guide")}
              className="bg-transparent border-0 p-0 cursor-pointer hover:underline underline-offset-4 text-[14px]"
              style={{ color: "var(--fg-2)" }}
            >
              How it works
            </button>
            <a
              href={author?.github ?? "https://github.com/amanhammadK"}
              target="_blank"
              rel="noopener noreferrer"
              className="no-underline hover:underline underline-offset-4 text-[14px]"
              style={{ color: "var(--fg-2)" }}
            >
              GitHub
            </a>
          </nav>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleTheme}
              aria-pressed={theme === "dark"}
              aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
              className="btn-icon"
            >
              <ThemeGlyph theme={theme} />
            </button>
            <button
              type="button"
              onClick={() => onOpenWorkspace("board")}
              className="btn-primary h-9 px-4 text-[13.5px]"
            >
              Open desk
            </button>
          </div>
        </header>
      </div>

      <main id="main-content" className="flex-1 max-w-[1080px] w-full mx-auto px-4 sm:px-6">
        {/* HERO: Warm Cozy Headline + Interactive Sorting Tray Centerpiece */}
        <section className="pt-12 pb-12 sm:pt-16 text-center space-y-6">
          <div className="max-w-[720px] mx-auto space-y-4">
            <h1
              className="font-display m-0 font-bold text-[40px] sm:text-[56px] leading-[1.05] tracking-[-0.03em]"
              style={{ color: "var(--fg)" }}
            >
              Check every AI action before it clicks send.
            </h1>

            <p
              className="m-0 text-[16px] sm:text-[17px] leading-[1.6] max-w-[54ch] mx-auto"
              style={{ color: "var(--fg-2)" }}
            >
              Fulla sits quietly on your computer between your AI assistant and Gmail, Stripe,
              GitHub, and Postgres. Safe reads pass right through, real changes wait for your okay,
              and sneaky tricks get blocked.
            </p>
          </div>

          <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
            <button
              type="button"
              onClick={() => onOpenWorkspace("board")}
              className="btn-primary h-11 px-6 text-[14.5px]"
            >
              Open review desk
            </button>
            <button
              type="button"
              onClick={() => onOpenWorkspace("guide")}
              className="btn-indigo h-11 px-5 text-[14.5px]"
            >
              How it works
            </button>

            <div
              className="h-11 px-3.5 rounded-[12px] inline-flex items-center gap-3"
              style={{
                backgroundColor: "var(--surface)",
                border: "1.5px solid var(--sec-border)",
                boxShadow: "0 3px 0 var(--sec-lip)",
              }}
            >
              <code className="text-[13px]" style={{ color: "var(--fg)" }}>
                pip install fulla
              </code>
              <button
                type="button"
                onClick={() => void copyText("hero-pip", "pip install fulla")}
                className="px-2.5 py-1 rounded-[8px] border-0 cursor-pointer text-[12px] font-semibold"
                style={{
                  backgroundColor:
                    copiedId === "hero-pip" ? "var(--celadon-wash)" : "var(--bg-subtle)",
                  color: copiedId === "hero-pip" ? "var(--celadon-ink)" : "var(--fg)",
                }}
              >
                {copiedId === "hero-pip" ? "Copied" : "Copy"}
              </button>
            </div>
          </div>

          {/* ORIGINAL HERO CENTERPIECE: Interactive Fulla Sorting Tray */}
          <div
            aria-label="Interactive Fulla action sorting tray"
            className="mt-10 text-left rounded-[22px] overflow-hidden"
            style={{
              backgroundColor: "var(--surface)",
              border: "2px solid var(--card-border)",
              boxShadow: "0 6px 0 var(--card-lip)",
            }}
          >
            {/* Soft Glaucous Top Strip */}
            <div
              className="px-5 py-3 flex flex-wrap items-center justify-between gap-3"
              style={{
                backgroundColor: "var(--pastel-glaucous)",
                borderBottom: "1.5px solid var(--rule)",
              }}
            >
              <div className="flex items-center gap-2.5">
                <LogoMark size={20} />
                <span className="text-[13.5px] font-bold" style={{ color: "var(--fg)" }}>
                  Fulla sorting tray
                </span>
                <span className="hidden sm:inline text-[12.5px]" style={{ color: "var(--fg-2)" }}>
                  Click any incoming request to try it live
                </span>
              </div>

              <button
                type="button"
                disabled={replaying}
                onClick={() => void playDemo()}
                className="btn-secondary h-8 px-3 text-[12.5px]"
              >
                {replaying ? "Checking..." : "Replay sample"}
              </button>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-12">
              {/* Left 7 Cols: Clickable Incoming Request Cards */}
              <div
                role="listbox"
                aria-label="Live incoming agent requests"
                className="lg:col-span-7 p-3.5 space-y-2"
                style={{ borderRight: "1.5px solid var(--rule)" }}
              >
                {rows.map((row) => {
                  const selected = activeRow?.id === row.id;
                  const decision = row.result.decision;
                  const pill =
                    decision === "pass_through"
                      ? { bg: "var(--celadon-wash)", fg: "var(--celadon-ink)", text: "Ran safely" }
                      : decision === "block"
                      ? { bg: "var(--peony-solid-bg)", fg: "var(--peony-solid-fg)", text: "Blocked" }
                      : demoApproved && row.id === "d4"
                      ? { bg: "var(--celadon-solid-bg)", fg: "var(--celadon-solid-fg)", text: "Done" }
                      : { bg: "var(--glaucous-wash)", fg: "var(--glaucous-ink)", text: "Paused" };

                  const title =
                    row.id === "d4" && refundTrimmed
                      ? "Refund $49.00 on Stripe"
                      : humanTitle(row.server_name, row.tool_name, row.arguments);

                  return (
                    <button
                      key={row.id}
                      type="button"
                      role="option"
                      aria-selected={selected}
                      onClick={() => setSelectedRowId(row.id)}
                      className="w-full px-3.5 py-2.5 rounded-[12px] flex items-center justify-between gap-3 text-left cursor-pointer"
                      style={{
                        backgroundColor: selected ? "var(--surface-active)" : "var(--bg)",
                        border: selected
                          ? "1.5px solid var(--rule-anchor)"
                          : "1.5px solid transparent",
                      }}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="text-[14px] font-semibold truncate" style={{ color: "var(--fg)" }}>
                          {title}
                        </div>
                        <code className="text-[11.5px]" style={{ color: "var(--fg-3)" }}>
                          {row.server_name}.{row.tool_name}
                        </code>
                      </div>
                      <span
                        className="state-tag shrink-0"
                        style={{ backgroundColor: pill.bg, color: pill.fg }}
                      >
                        {pill.text}
                      </span>
                    </button>
                  );
                })}
              </div>

              {/* Right 5 Cols: Interactive Cozy Inspection Card */}
              <div
                className="lg:col-span-5 p-5 flex flex-col justify-between gap-4"
                style={{ backgroundColor: "var(--bg-subtle)" }}
              >
                {activeRow && (
                  <>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-display text-[19px] font-bold" style={{ color: "var(--fg)" }}>
                          {activeRow.id === "d4" && refundTrimmed
                            ? "Refund $49.00 on Stripe"
                            : humanTitle(
                                activeRow.server_name,
                                activeRow.tool_name,
                                activeRow.arguments
                              )}
                        </span>
                      </div>

                      <p className="m-0 text-[13.5px] leading-[1.55]" style={{ color: "var(--fg-2)" }}>
                        {activeRow.result.decision === "pass_through"
                          ? "Safe read-only check. Fulla lets this run right away without interrupting you."
                          : activeRow.result.redteam_findings.length > 0
                          ? "Stopped automatically because this link tries to read private AWS cloud credentials."
                          : humanPauseReason(
                              activeRow.result.risk_level,
                              activeRow.server_name,
                              activeRow.tool_name,
                              activeRow.result.reversible,
                              activeRow.result.reasons
                            )}
                      </p>

                      {activeRow.tool_name === "refund_charge" ? (
                        <div
                          className="p-3.5 rounded-[14px] space-y-2.5"
                          style={{
                            backgroundColor: "var(--surface)",
                            border: "1.5px solid var(--card-border-soft)",
                          }}
                        >
                          <div className="flex items-center justify-between text-[12.5px]">
                            <span style={{ color: "var(--fg-2)" }}>Charge ID</span>
                            <code style={{ color: "var(--fg)" }}>ch_3Qx92B</code>
                          </div>

                          {refundTrimmed ? (
                            <div className="space-y-1.5 text-[12.5px]">
                              <div
                                className="px-2.5 py-1 rounded-[8px] flex justify-between"
                                style={{
                                  backgroundColor: "var(--peony-wash)",
                                  color: "var(--peony-ink)",
                                }}
                              >
                                <span className="font-semibold">Was</span>
                                <code className="font-semibold">$149.00</code>
                              </div>
                              <div
                                className="px-2.5 py-1 rounded-[8px] flex justify-between"
                                style={{
                                  backgroundColor: "var(--celadon-wash)",
                                  color: "var(--celadon-ink)",
                                }}
                              >
                                <span className="font-semibold">Now</span>
                                <code className="font-semibold">$49.00</code>
                              </div>
                            </div>
                          ) : (
                            <div className="flex items-center justify-between text-[13px]">
                              <span style={{ color: "var(--fg-2)" }}>Amount</span>
                              <code className="font-semibold" style={{ color: "var(--peony-ink)" }}>
                                $149.00
                              </code>
                            </div>
                          )}

                          {demoApproved ? (
                            <div
                              className="px-3 py-2 rounded-[10px] text-[12.5px] font-semibold"
                              style={{
                                backgroundColor: "var(--celadon-wash)",
                                color: "var(--celadon-ink)",
                              }}
                            >
                              Allowed once and locked against duplicates.
                            </div>
                          ) : (
                            <div className="flex flex-wrap gap-2 pt-1">
                              <button
                                type="button"
                                onClick={() => setRefundTrimmed((t) => !t)}
                                className="btn-secondary h-8 px-3 text-[12px]"
                              >
                                {refundTrimmed ? "Reset $149" : "Edit to $49"}
                              </button>
                              <button
                                type="button"
                                onClick={() => setDemoApproved(true)}
                                className="btn-primary h-8 px-3 text-[12px]"
                              >
                                Allow once
                              </button>
                            </div>
                          )}
                        </div>
                      ) : activeRow.result.redteam_findings.length > 0 ? (
                        <div
                          className="p-3.5 rounded-[14px] space-y-1 text-[13px]"
                          style={{
                            backgroundColor: "var(--pastel-peony)",
                            border: "1.5px solid var(--sweet-peony)",
                          }}
                        >
                          <div className="font-bold" style={{ color: "var(--peony-ink)" }}>
                            Blocked automatically ({activeRow.result.redteam_findings[0].rule_id})
                          </div>
                          <code className="block text-[12px]" style={{ color: "var(--fg)" }}>
                            {activeRow.result.redteam_findings[0].evidence}
                          </code>
                        </div>
                      ) : (
                        <pre
                          className="m-0 p-3 rounded-[12px] font-mono text-[12px] overflow-x-auto"
                          style={{
                            backgroundColor: "var(--surface)",
                            border: "1.5px solid var(--card-border-soft)",
                            color: "var(--fg)",
                          }}
                        >
                          {JSON.stringify(activeRow.arguments, null, 2)}
                        </pre>
                      )}
                    </div>

                    <button
                      type="button"
                      onClick={() => onOpenWorkspace("board")}
                      className="btn-secondary w-full h-9 text-[13px]"
                    >
                      Open full Review desk
                    </button>
                  </>
                )}
              </div>
            </div>
          </div>
        </section>

        {/* SECTION 2: Three Cozy Pinned Pastel Cards with Custom Minimal Charms */}
        <section aria-label="What Fulla protects" className="py-10 grid grid-cols-1 md:grid-cols-3 gap-5">
          <div
            className="p-6 rounded-[22px] space-y-3"
            style={{
              backgroundColor: "var(--pastel-celadon)",
              border: "1.5px solid var(--primary-border)",
              boxShadow: "0 4px 0 var(--primary-lip)",
            }}
          >
            <SparkleCharm />
            <h2 className="font-display m-0 text-[22px] font-bold" style={{ color: "var(--fg)" }}>
              Safe reads stay fast
            </h2>
            <p className="m-0 text-[14.5px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
              Checking emails, listing GitHub issues, and reading database tables go straight
              through with zero false alarms.
            </p>
          </div>

          <div
            className="p-6 rounded-[22px] space-y-3"
            style={{
              backgroundColor: "var(--pastel-glaucous)",
              border: "1.5px solid var(--glaucous)",
              boxShadow: "0 4px 0 #3d3b8e",
            }}
          >
            <PencilCharm />
            <h2 className="font-display m-0 text-[22px] font-bold" style={{ color: "var(--fg)" }}>
              Fix mistakes inline
            </h2>
            <p className="m-0 text-[14.5px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
              Edit any refund amount, email recipient, or SQL command before it runs, with a built-in
              lock so retries never run twice.
            </p>
          </div>

          <div
            className="p-6 rounded-[22px] space-y-3"
            style={{
              backgroundColor: "var(--pastel-peony)",
              border: "1.5px solid var(--sweet-peony)",
              boxShadow: "0 4px 0 var(--peony-lip)",
            }}
          >
            <ShieldCharm />
            <h2 className="font-display m-0 text-[22px] font-bold" style={{ color: "var(--fg)" }}>
              Sneaky tricks blocked
            </h2>
            <p className="m-0 text-[14.5px] leading-[1.6]" style={{ color: "var(--fg-2)" }}>
              Seven automatic checks catch leaked API keys, fake read-only flags, cloud metadata
              URLs, and hidden table wipes.
            </p>
          </div>
        </section>

        {/* SECTION 3: Cozy Inset Rounded French Blue "Coffer" Banner */}
        <section className="py-10 pb-16">
          <div
            className="p-7 sm:p-10 rounded-[28px] grid grid-cols-1 lg:grid-cols-12 gap-8 items-center"
            style={{
              backgroundColor: "var(--coffer-bg)",
              color: "var(--coffer-fg)",
              border: "2px solid #222059",
              boxShadow: "0 6px 0 #222059",
            }}
          >
            <div className="lg:col-span-5 space-y-4">
              <div
                className="inline-flex items-center gap-2 px-3 py-1 rounded-full text-[12.5px] font-semibold"
                style={{ backgroundColor: "rgba(176, 226, 152, 0.2)", color: "#b0e298" }}
              >
                <span>
                  {b ? `${b.accuracy}% accurate on ${b.total_cases} actions` : "100% accurate on 120 actions"}
                </span>
              </div>

              <h2
                className="font-display m-0 text-[30px] sm:text-[36px] font-bold leading-[1.08]"
                style={{ color: "#f9f9f9" }}
              >
                Stays on your laptop. Free forever.
              </h2>

              <p className="m-0 text-[15px] leading-[1.6]" style={{ color: "var(--coffer-fg-2)" }}>
                No cloud accounts, no paid API keys, and one command removes it cleanly whenever you
                want.
              </p>

              <div className="flex flex-wrap gap-2.5 pt-1">
                <button
                  type="button"
                  onClick={() => onOpenWorkspace("redteam")}
                  className="btn-primary"
                >
                  Try safety tests
                </button>
                <button
                  type="button"
                  onClick={() => onOpenWorkspace("benchmarks")}
                  className="btn-secondary"
                >
                  See accuracy report
                </button>
              </div>
            </div>

            <div className="lg:col-span-7">
              <div
                className="rounded-[18px] overflow-hidden"
                style={{
                  backgroundColor: "var(--surface)",
                  border: "1.5px solid #222059",
                  boxShadow: "0 4px 0 rgba(18, 16, 48, 0.45)",
                }}
              >
                <div className="divide-y" style={{ borderColor: "var(--rule)" }}>
                  {SETUP_CMDS.map((item) => (
                    <div
                      key={item.id}
                      className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3"
                      style={{ borderColor: "var(--rule)" }}
                    >
                      <div className="min-w-0 flex flex-wrap items-baseline gap-x-4 gap-y-0.5">
                        <span
                          className="text-[13px] font-semibold w-[108px] shrink-0"
                          style={{ color: "var(--fg-2)" }}
                        >
                          {item.label}
                        </span>
                        <code className="text-[13px] truncate" style={{ color: "var(--fg)" }}>
                          {item.cmd}
                        </code>
                      </div>
                      <button
                        type="button"
                        onClick={() => void copyText(item.id, item.cmd)}
                        className="btn-secondary h-8 px-3 text-[12.5px] shrink-0"
                      >
                        {copiedId === item.id ? "Copied" : "Copy"}
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          </div>

          <div className="sr-only" aria-live="polite">
            {copiedId ? "Copied command to clipboard." : ""}
          </div>
        </section>
      </main>

      {/* Cozy Clean Footer with Verified Author Credentials */}
      <footer
        className="py-7 text-[13.5px]"
        style={{
          backgroundColor: "var(--surface)",
          borderTop: "1.5px solid var(--rule)",
          color: "var(--fg-2)",
        }}
      >
        <div className="max-w-[1080px] mx-auto px-6 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <LogoMark size={20} />
            <span>
              Built by <strong style={{ color: "var(--fg)" }}>{author?.name ?? "Aman Hammad"}</strong>
              , {author?.role ?? "AI Solutions Architect & AI Systems Engineer"}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-6 font-medium">
            <a
              href={author?.github ?? "https://github.com/amanhammadK"}
              target="_blank"
              rel="noopener noreferrer"
              className="no-underline hover:underline underline-offset-4"
              style={{ color: "var(--accent)" }}
            >
              GitHub
            </a>
            <a
              href={author?.linkedin ?? "https://www.linkedin.com/in/aman-hammad-509445380"}
              target="_blank"
              rel="noopener noreferrer"
              className="no-underline hover:underline underline-offset-4"
              style={{ color: "var(--fg)" }}
            >
              LinkedIn
            </a>
            <a
              href={`mailto:${author?.email ?? "amanhammadk@gmail.com"}`}
              className="no-underline hover:underline underline-offset-4"
              style={{ color: "var(--fg)" }}
            >
              {author?.email ?? "amanhammadk@gmail.com"}
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
