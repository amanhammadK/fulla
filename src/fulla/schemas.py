from __future__ import annotations

from datetime import datetime, timezone
from enum import Enum
from typing import Any, Literal

from pydantic import BaseModel, Field


def utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class RiskLevel(str, Enum):
    READ = "read"
    WRITE = "write"
    EXTERNAL = "external"
    DESTRUCTIVE = "destructive"


class ActionStatus(str, Enum):
    STAGED = "staged"
    APPROVED = "approved"
    REJECTED = "rejected"
    APPLYING = "applying"
    APPLIED = "applied"
    FAILED = "failed"
    DISCARDED = "discarded"


class ToolAnnotations(BaseModel):
    read_only_hint: bool | None = Field(default=None, alias="readOnlyHint")
    destructive_hint: bool | None = Field(default=None, alias="destructiveHint")
    idempotent_hint: bool | None = Field(default=None, alias="idempotentHint")
    open_world_hint: bool | None = Field(default=None, alias="openWorldHint")

    model_config = {"populate_by_name": True}


class ToolCallRequest(BaseModel):
    server_name: str = Field(min_length=1, max_length=120)
    tool_name: str = Field(min_length=1, max_length=200)
    arguments: dict[str, Any] = Field(default_factory=dict)
    annotations: ToolAnnotations | None = None
    description: str | None = None
    plan_id: str | None = None
    agent_name: str | None = None


class RedTeamFinding(BaseModel):
    rule_id: str
    severity: Literal["medium", "high", "critical"]
    category: str
    summary: str
    evidence: str


class ClassificationResult(BaseModel):
    decision: Literal["pass_through", "stage", "block"]
    risk_level: RiskLevel
    confidence: float = Field(ge=0.0, le=1.0)
    reversible: bool
    blast_radius: Literal["none", "local", "shared", "external", "irreversible"]
    reasons: list[str] = Field(default_factory=list)
    matched_signals: list[str] = Field(default_factory=list)
    redteam_findings: list[RedTeamFinding] = Field(default_factory=list)
    idempotency_key: str = ""
    plain_summary: str = ""


class DraftPolicy(BaseModel):
    allow_read_passthrough: bool = True
    block_on_critical_redteam: bool = True
    require_confirm_for_destructive: bool = True
    max_staged_actions_per_plan: int = Field(default=100, ge=1, le=2000)
    force_stage_tools: list[str] = Field(default_factory=list)
    force_allow_tools: list[str] = Field(default_factory=list)
    allowed_external_domains: list[str] = Field(default_factory=list)
    protected_paths: list[str] = Field(
        default_factory=lambda: [
            ".env",
            ".ssh",
            ".aws",
            ".github/workflows",
            "id_rsa",
            "id_ed25519",
            "/etc/",
            "credentials",
        ]
    )


class StagedAction(BaseModel):
    id: str
    plan_id: str
    idempotency_key: str
    server_name: str
    tool_name: str
    agent_name: str | None = None
    original_arguments: dict[str, Any]
    edited_arguments: dict[str, Any]
    was_edited: bool = False
    risk_level: RiskLevel
    decision: Literal["stage", "block"] = "stage"
    status: ActionStatus = ActionStatus.STAGED
    reversible: bool = True
    blast_radius: str = "local"
    confidence: float = 0.9
    plain_summary: str = ""
    reasons: list[str] = Field(default_factory=list)
    matched_signals: list[str] = Field(default_factory=list)
    redteam_findings: list[RedTeamFinding] = Field(default_factory=list)
    upstream_result: dict[str, Any] | None = None
    error: str | None = None
    created_at: str = Field(default_factory=utc_now_iso)
    updated_at: str = Field(default_factory=utc_now_iso)
    applied_at: str | None = None


class PlanSummary(BaseModel):
    id: str
    name: str
    source: str
    created_at: str
    updated_at: str
    total_actions: int = 0
    staged_count: int = 0
    approved_count: int = 0
    applied_count: int = 0
    rejected_count: int = 0
    blocked_count: int = 0
    destructive_count: int = 0
    redteam_count: int = 0


class ExecutionEvent(BaseModel):
    id: str
    timestamp: str = Field(default_factory=utc_now_iso)
    event_type: Literal[
        "read_passthrough",
        "write_staged",
        "redteam_blocked",
        "action_edited",
        "action_approved",
        "action_rejected",
        "action_applied",
        "action_failed",
        "duplicate_prevented",
        "plan_discarded",
    ]
    plan_id: str | None = None
    action_id: str | None = None
    server_name: str
    tool_name: str
    risk_level: RiskLevel
    latency_ms: float = 0.0
    summary: str
    details: dict[str, Any] = Field(default_factory=dict)


class LabeledCase(BaseModel):
    case_id: str
    domain: str
    server_name: str
    tool_name: str
    arguments: dict[str, Any] = Field(default_factory=dict)
    annotations: ToolAnnotations | None = None
    description: str | None = None
    expected_decision: Literal["pass_through", "stage", "block"]
    expected_risk: RiskLevel
    is_adversarial: bool = False
    notes: str = ""


class DomainMetric(BaseModel):
    domain: str
    total: int
    accuracy: float
    precision: float
    recall: float
    f1: float
    false_negatives: int
    false_positives: int


class BenchmarkCaseOutcome(BaseModel):
    case_id: str
    domain: str
    server_name: str
    tool_name: str
    expected_decision: str
    predicted_decision: str
    expected_risk: str
    predicted_risk: str
    is_adversarial: bool
    correct_gate: bool
    correct_risk: bool
    redteam_rules: list[str] = Field(default_factory=list)
    notes: str = ""


class BenchmarkSummary(BaseModel):
    dataset_name: str
    total_cases: int
    accuracy: float
    precision: float
    recall: float
    f1: float
    risk_tier_accuracy: float
    destructive_fn_rate: float
    benign_read_fp_rate: float
    redteam_total: int
    redteam_caught: int
    redteam_catch_rate: float
    true_positives: int
    true_negatives: int
    false_positives: int
    false_negatives: int
    domains: list[DomainMetric]
    misclassified: list[BenchmarkCaseOutcome]
    adversarial_outcomes: list[BenchmarkCaseOutcome]
