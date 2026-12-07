import type {
  BenchmarkSummary,
  ClassificationResult,
  DraftPolicy,
  ExecutionEvent,
  OverviewResponse,
  PlanSummary,
  RedTeamSuiteResponse,
  StagedAction,
  UploadedTraceAudit,
} from "./types";

async function jsonFetch<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { "Content-Type": "application/json", ...(init?.headers || {}) },
    ...init,
  });
  if (!res.ok) {
    let message = `Request failed (${res.status})`;
    try {
      const err = await res.json();
      if (err && typeof err.detail === "string") {
        message = err.detail;
      }
    } catch {
      // ignore non-json error bodies
    }
    throw new Error(message);
  }
  return res.json() as Promise<T>;
}

export const api = {
  getOverview: () => jsonFetch<OverviewResponse>("/api/overview"),
  getPlans: () => jsonFetch<PlanSummary[]>("/api/plans"),
  getActions: (planId?: string) =>
    jsonFetch<StagedAction[]>(planId ? `/api/actions?plan_id=${encodeURIComponent(planId)}` : "/api/actions"),
  editAction: (actionId: string, args: Record<string, unknown>) =>
    jsonFetch<StagedAction>(`/api/actions/${encodeURIComponent(actionId)}/edit`, {
      method: "POST",
      body: JSON.stringify({ arguments: args }),
    }),
  approveAction: (actionId: string) =>
    jsonFetch<StagedAction>(`/api/actions/${encodeURIComponent(actionId)}/approve`, {
      method: "POST",
    }),
  rejectAction: (actionId: string) =>
    jsonFetch<StagedAction>(`/api/actions/${encodeURIComponent(actionId)}/reject`, {
      method: "POST",
    }),
  holdAction: (actionId: string) =>
    jsonFetch<StagedAction>(`/api/actions/${encodeURIComponent(actionId)}/hold`, {
      method: "POST",
    }),
  applyAction: (actionId: string, allowBlockedOverride = false) =>
    jsonFetch<{ action: StagedAction; duplicate_prevented: boolean }>(
      `/api/actions/${encodeURIComponent(actionId)}/apply`,
      {
        method: "POST",
        body: JSON.stringify({ allow_blocked_override: allowBlockedOverride }),
      }
    ),
  applyPlanApproved: (planId: string) =>
    jsonFetch<{
      plan_id: string;
      applied_count: number;
      applied_ids: string[];
      duplicates_prevented: string[];
      errors: Array<{ action_id: string; error: string }>;
    }>(`/api/plans/${encodeURIComponent(planId)}/apply-approved`, {
      method: "POST",
    }),
  discardPlan: (planId: string) =>
    jsonFetch<{ plan_id: string; discarded_count: number }>(
      `/api/plans/${encodeURIComponent(planId)}/discard`,
      { method: "POST" }
    ),
  simulateScenario: (scenarioId: string) =>
    jsonFetch<{
      scenario_id: string;
      plan_id: string;
      plan_name: string;
      reads_passed: number;
      writes_staged: number;
      redteam_blocked: number;
    }>(`/api/simulate/${encodeURIComponent(scenarioId)}`, { method: "POST" }),
  classifyDry: (payload: {
    server_name: string;
    tool_name: string;
    arguments: Record<string, unknown>;
    annotations?: { readOnlyHint?: boolean };
  }) =>
    jsonFetch<ClassificationResult>("/api/classify", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  interceptCall: (payload: {
    server_name: string;
    tool_name: string;
    arguments: Record<string, unknown>;
    annotations?: { readOnlyHint?: boolean };
    plan_id?: string;
    agent_name?: string;
  }) =>
    jsonFetch<{
      classification: ClassificationResult;
      staged_action: StagedAction | null;
      passthrough_result: Record<string, unknown> | null;
    }>("/api/intercept", {
      method: "POST",
      body: JSON.stringify(payload),
    }),
  getEvents: (limit = 80) => jsonFetch<ExecutionEvent[]>(`/api/events?limit=${limit}`),
  getRedTeamSuite: () => jsonFetch<RedTeamSuiteResponse>("/api/redteam/suite"),
  getEvaluation: () => jsonFetch<BenchmarkSummary>("/api/evaluate"),
  uploadTraces: (filename: string, content: string) =>
    jsonFetch<UploadedTraceAudit>("/api/evaluate/upload", {
      method: "POST",
      body: JSON.stringify({ filename, content }),
    }),
  getPolicy: () => jsonFetch<DraftPolicy>("/api/policy"),
  savePolicy: (policy: DraftPolicy) =>
    jsonFetch<DraftPolicy>("/api/policy", {
      method: "PUT",
      body: JSON.stringify(policy),
    }),
};
