export type RiskLevel = "read" | "write" | "external" | "destructive";

export type ActionStatus =
  | "staged"
  | "approved"
  | "rejected"
  | "applying"
  | "applied"
  | "failed"
  | "discarded";

export interface RedTeamFinding {
  rule_id: string;
  severity: "medium" | "high" | "critical";
  category: string;
  summary: string;
  evidence: string;
}

export interface ClassificationResult {
  decision: "pass_through" | "stage" | "block";
  risk_level: RiskLevel;
  confidence: number;
  reversible: boolean;
  blast_radius: "none" | "local" | "shared" | "external" | "irreversible";
  reasons: string[];
  matched_signals: string[];
  redteam_findings: RedTeamFinding[];
  idempotency_key: string;
  plain_summary: string;
}

export interface StagedAction {
  id: string;
  plan_id: string;
  idempotency_key: string;
  server_name: string;
  tool_name: string;
  agent_name: string | null;
  original_arguments: Record<string, unknown>;
  edited_arguments: Record<string, unknown>;
  was_edited: boolean;
  risk_level: RiskLevel;
  decision: "stage" | "block";
  status: ActionStatus;
  reversible: boolean;
  blast_radius: string;
  confidence: number;
  plain_summary: string;
  reasons: string[];
  matched_signals: string[];
  redteam_findings: RedTeamFinding[];
  upstream_result: Record<string, unknown> | null;
  error: string | null;
  created_at: string;
  updated_at: string;
  applied_at: string | null;
}

export interface PlanSummary {
  id: string;
  name: string;
  source: string;
  created_at: string;
  updated_at: string;
  total_actions: number;
  staged_count: number;
  approved_count: number;
  applied_count: number;
  rejected_count: number;
  blocked_count: number;
  destructive_count: number;
  redteam_count: number;
}

export interface ExecutionEvent {
  id: string;
  timestamp: string;
  event_type:
    | "read_passthrough"
    | "write_staged"
    | "redteam_blocked"
    | "action_edited"
    | "action_approved"
    | "action_rejected"
    | "action_applied"
    | "action_failed"
    | "duplicate_prevented"
    | "plan_discarded";
  plan_id: string | null;
  action_id: string | null;
  server_name: string;
  tool_name: string;
  risk_level: RiskLevel;
  latency_ms: number;
  summary: string;
  details: Record<string, unknown>;
}

export interface DomainMetric {
  domain: string;
  total: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  false_negatives: number;
  false_positives: number;
}

export interface BenchmarkCaseOutcome {
  case_id: string;
  domain: string;
  server_name: string;
  tool_name: string;
  expected_decision: string;
  predicted_decision: string;
  expected_risk: string;
  predicted_risk: string;
  is_adversarial: boolean;
  correct_gate: boolean;
  correct_risk: boolean;
  redteam_rules: string[];
  notes: string;
}

export interface BenchmarkSummary {
  dataset_name: string;
  total_cases: number;
  accuracy: number;
  precision: number;
  recall: number;
  f1: number;
  risk_tier_accuracy: number;
  destructive_fn_rate: number;
  benign_read_fp_rate: number;
  redteam_total: number;
  redteam_caught: number;
  redteam_catch_rate: number;
  true_positives: number;
  true_negatives: number;
  false_positives: number;
  false_negatives: number;
  domains: DomainMetric[];
  misclassified: BenchmarkCaseOutcome[];
  adversarial_outcomes: BenchmarkCaseOutcome[];
}

export interface RedTeamRuleDoc {
  rule_id: string;
  severity: "medium" | "high" | "critical";
  title: string;
  description: string;
}

export interface RedTeamSuiteResponse {
  rules: RedTeamRuleDoc[];
  total_attacks: number;
  caught_attacks: number;
  catch_rate: number;
  cases: Array<
    BenchmarkCaseOutcome & {
      arguments: Record<string, unknown>;
      read_only_hint: boolean;
    }
  >;
}

export interface DraftPolicy {
  allow_read_passthrough: boolean;
  block_on_critical_redteam: boolean;
  require_confirm_for_destructive: boolean;
  max_staged_actions_per_plan: number;
  force_stage_tools: string[];
  force_allow_tools: string[];
  allowed_external_domains: string[];
  protected_paths: string[];
}

export interface OverviewResponse {
  version: string;
  health: {
    plans_count: number;
    staged_count: number;
    approved_count: number;
    applied_count: number;
    blocked_count: number;
  };
  benchmark_headline: {
    total_cases: number;
    domains_count: number;
    accuracy: number;
    precision: number;
    recall: number;
    f1: number;
    risk_tier_accuracy: number;
    destructive_fn_rate: number;
    benign_read_fp_rate: number;
    redteam_caught: number;
    redteam_total: number;
    redteam_catch_rate: number;
  };
  scenarios: Array<{ id: string; name: string; description: string }>;
  author: {
    name: string;
    role: string;
    github: string;
    linkedin: string;
    twitter: string;
    email: string;
  };
}

export interface UploadedTraceAudit {
  filename: string;
  ingested_rows: number;
  labeled_rows: number;
  decision_counts: Record<string, number>;
  risk_counts: Record<string, number>;
  redteam_hits: number;
  benchmark: BenchmarkSummary | null;
  preview: Array<{
    row: number;
    server_name: string;
    tool_name: string;
    decision: string;
    risk_level: RiskLevel;
    confidence: number;
    redteam_rules: string[];
    plain_summary: string;
  }>;
}
