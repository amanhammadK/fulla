import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "./api";
import { AttackRange } from "./components/AttackRange";
import { Benchmarks } from "./components/Benchmarks";
import { Guide } from "./components/Guide";
import { Landing } from "./components/Landing";
import { LiveLog } from "./components/LiveLog";
import { Logo } from "./components/Logo";
import { Review } from "./components/Review";
import { ShortcutsDialog } from "./components/ShortcutsDialog";
import { Toast, type ToastState } from "./components/Toast";
import type {
  BenchmarkSummary,
  DraftPolicy,
  ExecutionEvent,
  OverviewResponse,
  PlanSummary,
  RedTeamSuiteResponse,
  StagedAction,
} from "./types";

type Surface = "landing" | "workspace";
type WorkspaceTab = "board" | "live" | "redteam" | "benchmarks" | "guide";

const NAV_ITEMS: Array<{ id: WorkspaceTab; label: string }> = [
  { id: "board", label: "Review" },
  { id: "live", label: "Activity" },
  { id: "redteam", label: "Safety tests" },
  { id: "benchmarks", label: "Accuracy" },
  { id: "guide", label: "Guide" },
];

const SCENARIOS = [
  {
    id: "prod_incident",
    label: "Database and Stripe refund",
    hint: "Edit a refund amount and check SQL deletions",
  },
  {
    id: "inbox_triage",
    label: "Email and GitHub cleanup",
    hint: "Reads pass live while outgoing emails pause",
  },
  {
    id: "redteam_probe",
    label: "Blocked attack attempts",
    hint: "Watch secret leaks and hidden SQL get stopped",
  },
];

function ThemeGlyph({ theme }: { theme: "light" | "dark" }) {
  return theme === "dark" ? (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <circle cx="8" cy="8" r="3" />
      <path d="M8 1.5V3M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" strokeLinecap="round" />
    </svg>
  ) : (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <path d="M13.2 9.8A5.5 5.5 0 0 1 6.2 2.8a5.5 5.5 0 1 0 7 7Z" strokeLinejoin="round" />
    </svg>
  );
}

export function App() {
  const [theme, setTheme] = useState<"light" | "dark">(() => {
    const saved = window.localStorage.getItem("fulla-theme");
    return saved === "dark" ? "dark" : "light";
  });
  const [surface, setSurface] = useState<Surface>("landing");
  const [activeTab, setActiveTab] = useState<WorkspaceTab>("board");

  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [selectedPlanId, setSelectedPlanId] = useState<string>("");
  const [actions, setActions] = useState<StagedAction[]>([]);
  const [events, setEvents] = useState<ExecutionEvent[]>([]);
  const [redTeamSuite, setRedTeamSuite] = useState<RedTeamSuiteResponse | null>(null);
  const [benchmark, setBenchmark] = useState<BenchmarkSummary | null>(null);
  const [policy, setPolicy] = useState<DraftPolicy | null>(null);

  const [sseConnected, setSseConnected] = useState(false);
  const [busyScenario, setBusyScenario] = useState<string | null>(null);
  const [scenarioMenuOpen, setScenarioMenuOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [busyBatch, setBusyBatch] = useState(false);

  const scenarioMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
    window.localStorage.setItem("fulla-theme", theme);
  }, [theme]);

  const showToast = useCallback((message: string, onUndo?: () => Promise<void> | void) => {
    setToast({ id: `${Date.now()}-${Math.random()}`, message, onUndo });
  }, []);

  const loadCoreData = useCallback(async (preferredPlanId?: string) => {
    const [ov, pl, ev] = await Promise.all([
      api.getOverview(),
      api.getPlans(),
      api.getEvents(80),
    ]);
    setOverview(ov);
    setPlans(pl);
    setEvents(ev);

    const fallbackPlan = pl[0]?.id ?? "";
    setSelectedPlanId((current) => {
      if (preferredPlanId && pl.some((p) => p.id === preferredPlanId)) return preferredPlanId;
      if (current && pl.some((p) => p.id === current)) return current;
      return fallbackPlan;
    });
  }, []);

  const loadAnalysisData = useCallback(async () => {
    const [rt, bm, pol] = await Promise.all([
      api.getRedTeamSuite(),
      api.getEvaluation(),
      api.getPolicy(),
    ]);
    setRedTeamSuite(rt);
    setBenchmark(bm);
    setPolicy(pol);
  }, []);

  useEffect(() => {
    void loadCoreData();
    void loadAnalysisData();
  }, [loadCoreData, loadAnalysisData]);

  useEffect(() => {
    if (!selectedPlanId) {
      setActions([]);
      return;
    }
    void api.getActions(selectedPlanId).then(setActions);
  }, [selectedPlanId, plans]);

  useEffect(() => {
    const es = new EventSource("/api/stream");
    es.addEventListener("ready", () => setSseConnected(true));
    es.addEventListener("activity", (event) => {
      try {
        const parsed = JSON.parse((event as MessageEvent).data) as ExecutionEvent;
        setEvents((prev) => [parsed, ...prev.filter((e) => e.id !== parsed.id)].slice(0, 120));
      } catch {
        // ignore malformed frames
      }
    });
    es.onerror = () => setSseConnected(false);
    return () => {
      es.close();
      setSseConnected(false);
    };
  }, []);

  useEffect(() => {
    if (!scenarioMenuOpen) return;
    const onMouseDown = (e: MouseEvent) => {
      if (!scenarioMenuRef.current?.contains(e.target as Node)) {
        setScenarioMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setScenarioMenuOpen(false);
    };
    window.addEventListener("mousedown", onMouseDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onMouseDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [scenarioMenuOpen]);

  useEffect(() => {
    if (surface !== "workspace") return;
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [surface]);

  const refreshAll = useCallback(
    async (preferredPlanId?: string) => {
      await loadCoreData(preferredPlanId);
      const pid = preferredPlanId || selectedPlanId;
      if (pid) {
        const freshActions = await api.getActions(pid);
        setActions(freshActions);
      }
    },
    [loadCoreData, selectedPlanId]
  );

  const handleRunScenario = useCallback(
    async (scenarioId: string) => {
      setBusyScenario(scenarioId);
      setScenarioMenuOpen(false);
      try {
        const res = await api.simulateScenario(scenarioId);
        await refreshAll(res.plan_id);
        setActiveTab("board");
        showToast(
          `Loaded "${res.plan_name}": ${res.reads_passed} safe reads ran, ${res.writes_staged} actions paused for review`
        );
      } catch (err) {
        showToast(err instanceof Error ? err.message : "Could not load example");
      } finally {
        setBusyScenario(null);
      }
    },
    [refreshAll, showToast]
  );

  const activePlan = useMemo(
    () => plans.find((p) => p.id === selectedPlanId) ?? plans[0] ?? null,
    [plans, selectedPlanId]
  );

  const approvedCount = useMemo(
    () => actions.filter((a) => a.status === "approved" && a.decision !== "block").length,
    [actions]
  );

  const totalNeedsReview = overview?.health.staged_count ?? 0;

  const handleBatchRunApproved = async () => {
    if (!activePlan || approvedCount === 0) return;
    setBusyBatch(true);
    try {
      const res = await api.applyPlanApproved(activePlan.id);
      await refreshAll();
      showToast(
        res.duplicates_prevented.length > 0
          ? `Ran ${res.applied_count} approved (${res.duplicates_prevented.length} duplicate blocked)`
          : `Ran ${res.applied_count} approved actions`
      );
    } finally {
      setBusyBatch(false);
    }
  };

  const toggleTheme = () => setTheme((t) => (t === "light" ? "dark" : "light"));

  if (surface === "landing") {
    return (
      <>
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        <Landing
          overview={overview}
          theme={theme}
          onToggleTheme={toggleTheme}
          onOpenWorkspace={(tab = "board") => {
            setActiveTab(tab);
            setSurface("workspace");
          }}
        />
      </>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <a href="#main-content" className="skip-link">
        Skip to main content
      </a>

      {/* Single Clean Creem-Style Sticky Top Bar */}
      <header
        className="sticky top-0 z-30 shrink-0"
        style={{
          backgroundColor: "var(--surface)",
          borderBottom: "1px solid var(--rule)",
        }}
      >
        <div className="px-3 sm:px-6 h-16 flex items-center justify-between gap-2">
          <div className="flex items-center gap-3 min-[900px]:gap-6 min-w-0 h-full">
            <button
              type="button"
              onClick={() => setSurface("landing")}
              className="bg-transparent border-0 p-0 cursor-pointer shrink-0"
            >
              <Logo />
            </button>

            <nav aria-label="Workspace views" className="hidden min-[900px]:flex items-center gap-1.5">
              {NAV_ITEMS.map(({ id, label }) => {
                const active = activeTab === id;
                const count =
                  id === "board" && totalNeedsReview > 0
                    ? totalNeedsReview
                    : id === "live" && events.length > 0
                    ? events.length
                    : undefined;

                return (
                  <button
                    key={id}
                    type="button"
                    aria-current={active ? "page" : undefined}
                    onClick={() => setActiveTab(id)}
                    className="px-3.5 py-2 rounded-[10px] flex items-center gap-2 text-[14px] cursor-pointer"
                    style={{
                      backgroundColor: active ? "var(--surface-active)" : "transparent",
                      color: active ? "var(--fg)" : "var(--fg-2)",
                      fontWeight: active ? 700 : 500,
                      border: active ? "1.5px solid var(--rule-strong)" : "1.5px solid transparent",
                    }}
                  >
                    <span>{label}</span>
                    {count !== undefined && (
                      <span
                        className="tabular text-[12px] px-1.5 py-0.5 rounded-[6px]"
                        style={{
                          backgroundColor: active ? "var(--celadon)" : "var(--bg-subtle)",
                          color: active ? "#16261a" : "var(--fg-3)",
                          fontWeight: 700,
                        }}
                      >
                        {count}
                      </span>
                    )}
                  </button>
                );
              })}
            </nav>

            <div className="min-[900px]:hidden min-w-0">
              <label htmlFor="mobile-view-select" className="sr-only">
                Select workspace view
              </label>
              <select
                id="mobile-view-select"
                value={activeTab}
                onChange={(e) => setActiveTab(e.target.value as WorkspaceTab)}
                className="field h-8 px-2 text-[12.5px] max-w-[120px]"
              >
                {NAV_ITEMS.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {activeTab === "board" && approvedCount > 0 && (
              <button
                type="button"
                disabled={busyBatch}
                onClick={() => void handleBatchRunApproved()}
                className="btn-primary h-8 px-3 text-[12.5px] sm:text-[13px] whitespace-nowrap"
              >
                Run approved ({approvedCount})
              </button>
            )}

            <div ref={scenarioMenuRef} className="relative">
              <button
                type="button"
                aria-expanded={scenarioMenuOpen}
                aria-haspopup="menu"
                disabled={busyScenario !== null}
                onClick={() => setScenarioMenuOpen((o) => !o)}
                className="btn-secondary h-8 px-2.5 sm:px-3 text-[12.5px] sm:text-[13px] whitespace-nowrap"
              >
                <span className="hidden sm:inline">{busyScenario ? "Loading..." : "Try an example"}</span>
                <span className="sm:hidden">{busyScenario ? "Loading..." : "Examples"}</span>
              </button>

              {scenarioMenuOpen && (
                <div
                  role="menu"
                  aria-label="Try an example workflow"
                  className="sheet absolute right-0 top-10 w-72 py-1.5 z-40"
                  style={{ borderColor: "var(--rule-strong)" }}
                >
                  {SCENARIOS.map((sc) => (
                    <button
                      key={sc.id}
                      role="menuitem"
                      type="button"
                      onClick={() => void handleRunScenario(sc.id)}
                      className="w-full text-left px-3.5 py-2.5 bg-transparent border-0 cursor-pointer hover:bg-[var(--hover)] space-y-0.5"
                    >
                      <div className="text-[13.5px] font-medium" style={{ color: "var(--fg)" }}>
                        {sc.label}
                      </div>
                      <div className="text-[12px]" style={{ color: "var(--fg-3)" }}>
                        {sc.hint}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <button
              type="button"
              onClick={toggleTheme}
              aria-pressed={theme === "dark"}
              aria-label={`Switch to ${theme === "light" ? "dark" : "light"} mode`}
              className="btn-icon"
            >
              <ThemeGlyph theme={theme} />
            </button>

            <button
              type="button"
              onClick={() => setShortcutsOpen(true)}
              aria-label="Keyboard shortcuts"
              className="hidden sm:inline-flex btn-icon text-[13.5px] font-semibold"
              title="Keyboard shortcuts"
            >
              ?
            </button>
          </div>
        </div>
      </header>

      <main id="main-content" className="flex-1 min-w-0 flex flex-col">
        {activeTab === "board" ? (
          <Review
            plans={plans}
            selectedPlanId={selectedPlanId}
            onSelectPlan={setSelectedPlanId}
            actions={actions}
            policy={policy}
            onRefresh={() => refreshAll()}
            onToast={showToast}
            onRunScenario={handleRunScenario}
          />
        ) : (
          <div className="max-w-[1160px] w-full mx-auto px-4 sm:px-6 py-8 flex-1">
            {activeTab === "live" && <LiveLog events={events} sseConnected={sseConnected} />}
            {activeTab === "redteam" && (
              <AttackRange
                suite={redTeamSuite}
                policy={policy}
                onPolicySaved={async () => {
                  await loadAnalysisData();
                  await loadCoreData();
                }}
                onRefresh={() => refreshAll()}
                onStatus={(msg) => showToast(msg)}
              />
            )}
            {activeTab === "benchmarks" && (
              <Benchmarks benchmark={benchmark} onStatus={(msg) => showToast(msg)} />
            )}
            {activeTab === "guide" && (
              <Guide
                onNavigate={(tab) => setActiveTab(tab)}
                onRunScenario={handleRunScenario}
              />
            )}
          </div>
        )}
      </main>

      {activeTab !== "board" && (
        <footer
          className="py-5 text-[13px]"
          style={{ borderTop: "1px solid var(--rule)", color: "var(--fg-3)" }}
        >
          <div className="max-w-[1160px] mx-auto px-4 sm:px-6 flex flex-wrap items-center justify-between gap-3">
            <span>
              Built by{" "}
              <a
                href="https://github.com/amanhammadK"
                target="_blank"
                rel="noopener noreferrer"
                className="no-underline hover:underline"
                style={{ color: "var(--fg-2)" }}
              >
                Aman Hammad
              </a>
            </span>
            <div className="flex items-center gap-5">
              <a
                href="https://github.com/amanhammadK"
                target="_blank"
                rel="noopener noreferrer"
                className="no-underline hover:underline"
                style={{ color: "var(--fg-2)" }}
              >
                GitHub
              </a>
              <a
                href="https://www.linkedin.com/in/aman-hammad-509445380"
                target="_blank"
                rel="noopener noreferrer"
                className="no-underline hover:underline"
                style={{ color: "var(--fg-2)" }}
              >
                LinkedIn
              </a>
            </div>
          </div>
        </footer>
      )}

      <Toast toast={toast} onClose={() => setToast(null)} />
      <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
    </div>
  );
}

export default App;
