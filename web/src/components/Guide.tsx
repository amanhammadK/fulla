import { useState } from "react";

interface GuideProps {
  onNavigate: (tab: "board" | "live" | "redteam" | "benchmarks") => void;
  onRunScenario: (scenarioId: string) => Promise<void>;
}

const SETUP_CMDS = [
  { id: "install", label: "Install", cmd: "pip install fulla" },
  { id: "init", label: "Connect config", cmd: "fulla init .mcp.json" },
  { id: "ui", label: "Open desk", cmd: "fulla ui --port 8430" },
  { id: "unwrap", label: "Undo anytime", cmd: "fulla unwrap .mcp.json" },
];

const SCREENS: Array<{
  tab: "board" | "live" | "redteam" | "benchmarks";
  name: string;
  short: string;
}> = [
  { tab: "board", name: "Review", short: "Edit, approve, or block paused actions." },
  { tab: "live", name: "Activity", short: "Live log of everything your agent ran." },
  { tab: "redteam", name: "Safety tests", short: "Run attack checks and edit rules." },
  { tab: "benchmarks", name: "Accuracy", short: "120-action scorecard and log upload." },
];

export function Guide({ onNavigate, onRunScenario }: GuideProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [loadingDemo, setLoadingDemo] = useState(false);

  const copyCmd = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId((prev) => (prev === id ? null : prev)), 1500);
    } catch {
      // clipboard unavailable
    }
  };

  const launchDemo = async () => {
    setLoadingDemo(true);
    try {
      await onRunScenario("prod_incident");
    } finally {
      setLoadingDemo(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Compact Header */}
      <div
        className="flex flex-wrap items-center justify-between gap-4 pb-3"
        style={{ borderBottom: "1px solid var(--rule)" }}
      >
        <h1
          className="font-display m-0 text-[28px] font-semibold tracking-[-0.025em]"
          style={{ color: "var(--fg)" }}
        >
          How it works
        </h1>

        <button
          type="button"
          disabled={loadingDemo}
          onClick={() => void launchDemo()}
          className="btn-primary"
        >
          {loadingDemo ? "Loading..." : "Try live example"}
        </button>
      </div>

      {/* Visual Flow Diagram (Replaces Multi-Paragraph Explanation) */}
      <section
        aria-label="How Fulla routes every agent action"
        className="sheet p-5 sm:p-6"
      >
        <div className="grid grid-cols-1 lg:grid-cols-[1fr_auto_1.1fr_auto_1.35fr] gap-4 items-center">
          {/* Node 1: AI Agent */}
          <div
            className="p-4 rounded-[12px] space-y-1"
            style={{ backgroundColor: "var(--bg-subtle)", border: "1.5px solid var(--rule)" }}
          >
            <div className="font-display text-[16px]" style={{ color: "var(--fg)" }}>
              1. Your AI agent
            </div>
            <div className="text-[13px]" style={{ color: "var(--fg-2)" }}>
              Tries Gmail, Stripe, SQL, or files
            </div>
          </div>

          <div
            aria-hidden="true"
            className="hidden lg:flex items-center justify-center"
            style={{ color: "var(--rule-strong)" }}
          >
            <svg width="28" height="16" viewBox="0 0 28 16" fill="none">
              <path d="M1 8h24M20 3l5 5-5 5" stroke="currentColor" strokeWidth="1.8" />
            </svg>
          </div>

          {/* Node 2: Fulla Local Check */}
          <div
            className="p-4 rounded-[14px] space-y-1"
            style={{
              backgroundColor: "var(--coffer-bg)",
              color: "var(--coffer-fg)",
              border: "1.5px solid #222059",
              boxShadow: "0 4px 0 #222059",
            }}
          >
            <div className="font-display text-[17px] font-bold" style={{ color: "#b0e298" }}>
              2. Fulla (on your PC)
            </div>
            <div className="text-[13px]" style={{ color: "var(--coffer-fg-2)" }}>
              Reads real payload + 7 safety checks
            </div>
          </div>

          <div
            aria-hidden="true"
            className="hidden lg:flex items-center justify-center"
            style={{ color: "var(--rule-strong)" }}
          >
            <svg width="28" height="72" viewBox="0 0 28 72" fill="none">
              <path d="M1 36h10M11 10v52M11 10h14M11 36h14M11 62h14" stroke="currentColor" strokeWidth="1.6" />
            </svg>
          </div>

          {/* Node 3: Three Visual Branches */}
          <div className="space-y-2">
            <div
              className="px-3.5 py-2.5 rounded-[10px] flex items-center justify-between gap-3 text-[13.5px]"
              style={{
                backgroundColor: "var(--celadon-wash)",
                border: "1.5px solid var(--primary-border)",
              }}
            >
              <strong style={{ color: "var(--celadon-ink)" }}>Safe reads</strong>
              <span style={{ color: "var(--fg)" }}>Run right away</span>
            </div>

            <div
              className="px-3.5 py-2.5 rounded-[10px] flex items-center justify-between gap-3 text-[13.5px]"
              style={{
                backgroundColor: "var(--glaucous-wash)",
                border: "1.5px solid var(--glaucous)",
              }}
            >
              <strong style={{ color: "var(--glaucous-ink)" }}>Real changes</strong>
              <span style={{ color: "var(--fg)" }}>Pause here to edit or allow</span>
            </div>

            <div
              className="px-3.5 py-2.5 rounded-[10px] flex items-center justify-between gap-3 text-[13.5px]"
              style={{
                backgroundColor: "var(--peony-wash)",
                border: "1.5px solid var(--sweet-peony)",
              }}
            >
              <strong style={{ color: "var(--peony-ink)" }}>Attack tricks</strong>
              <span style={{ color: "var(--fg)" }}>Blocked automatically</span>
            </div>
          </div>
        </div>
      </section>

      {/* Clickable 4-Screen Quick Map */}
      <section aria-label="Workspace screens" className="space-y-3">
        <h2 className="font-display m-0 text-[18px] font-semibold">Where to go</h2>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {SCREENS.map((item) => (
            <button
              key={item.tab}
              type="button"
              onClick={() => onNavigate(item.tab)}
              className="sheet text-left p-4 space-y-1 cursor-pointer hover:bg-[var(--hover)]"
            >
              <div className="font-display text-[16px] font-semibold" style={{ color: "var(--accent)" }}>
                {item.name}
              </div>
              <div className="text-[13.5px]" style={{ color: "var(--fg-2)" }}>
                {item.short}
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Compact Local Setup + Safety Guarantees */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
        <section aria-label="Setup commands" className="lg:col-span-7 space-y-3">
          <h2 className="font-display m-0 text-[18px] font-semibold">Quick setup</h2>

          <div className="sheet overflow-hidden divide-y" style={{ borderColor: "var(--rule)" }}>
            {SETUP_CMDS.map((item) => (
              <div
                key={item.id}
                className="px-4 py-2.5 flex items-center justify-between gap-3"
                style={{ borderColor: "var(--rule)" }}
              >
                <div className="min-w-0 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                  <span className="text-[13px] font-medium w-[108px] shrink-0" style={{ color: "var(--fg-2)" }}>
                    {item.label}
                  </span>
                  <code className="text-[12.5px] truncate" style={{ color: "var(--fg)" }}>
                    {item.cmd}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={() => void copyCmd(item.id, item.cmd)}
                  className="btn-ghost h-7 px-2.5 text-[12.5px] shrink-0"
                >
                  {copiedId === item.id ? "Copied" : "Copy"}
                </button>
              </div>
            ))}
          </div>
        </section>

        <section aria-label="Built-in safeguards" className="lg:col-span-5 space-y-3">
          <h2 className="font-display m-0 text-[18px] font-semibold">Built-in safeguards</h2>

          <ul
            className="sheet m-0 p-4 list-none space-y-2.5 text-[13.5px]"
            style={{ color: "var(--fg-2)" }}
          >
            <li>
              <strong style={{ color: "var(--fg)" }}>100% local:</strong> Runs on your machine with
              no cloud account or API keys.
            </li>
            <li>
              <strong style={{ color: "var(--fg)" }}>Edit before running:</strong> Fix any amount,
              recipient, or query before allowing it.
            </li>
            <li>
              <strong style={{ color: "var(--fg)" }}>Duplicate lock:</strong> Approved actions lock
              once run so retries never double-charge.
            </li>
            <li>
              <strong style={{ color: "var(--fg)" }}>Delete protection:</strong> Permanent actions
              require typing the tool name first.
            </li>
          </ul>
        </section>
      </div>

      <div className="sr-only" aria-live="polite">
        {copiedId ? "Copied command to clipboard." : ""}
      </div>
    </div>
  );
}
