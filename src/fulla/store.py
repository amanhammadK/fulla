from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import uuid
from pathlib import Path
from typing import Any, AsyncIterator

from fulla.schemas import (
    ActionStatus,
    ClassificationResult,
    DraftPolicy,
    ExecutionEvent,
    PlanSummary,
    RedTeamFinding,
    RiskLevel,
    StagedAction,
    ToolCallRequest,
    utc_now_iso,
)


def default_db_path() -> Path:
    base = Path.home() / ".fulla"
    base.mkdir(parents=True, exist_ok=True)
    return base / "fulla.db"


class DraftStore:
    """Thread-safe SQLite staging ledger, idempotency registry, and live SSE event bus."""

    def __init__(self, db_path: Path | str | None = None):
        if db_path == ":memory:":
            self.db_path = ":memory:"
        else:
            path = Path(db_path) if db_path is not None else default_db_path()
            path.parent.mkdir(parents=True, exist_ok=True)
            self.db_path = str(path)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self.db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._subscribers: list[tuple[asyncio.AbstractEventLoop, asyncio.Queue[ExecutionEvent]]] = []
        self._init_schema()

    def close(self) -> None:
        with self._lock:
            self._conn.close()

    def _init_schema(self) -> None:
        with self._lock:
            if self.db_path != ":memory:":
                self._conn.execute("PRAGMA journal_mode=WAL;")
            self._conn.execute("PRAGMA foreign_keys=ON;")
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS plans (
                    id TEXT PRIMARY KEY,
                    name TEXT NOT NULL,
                    source TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS staged_actions (
                    id TEXT PRIMARY KEY,
                    plan_id TEXT NOT NULL,
                    idempotency_key TEXT NOT NULL,
                    server_name TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    agent_name TEXT,
                    original_arguments TEXT NOT NULL,
                    edited_arguments TEXT NOT NULL,
                    was_edited INTEGER NOT NULL DEFAULT 0,
                    risk_level TEXT NOT NULL,
                    decision TEXT NOT NULL,
                    status TEXT NOT NULL,
                    reversible INTEGER NOT NULL DEFAULT 1,
                    blast_radius TEXT NOT NULL,
                    confidence REAL NOT NULL,
                    plain_summary TEXT NOT NULL,
                    reasons TEXT NOT NULL,
                    matched_signals TEXT NOT NULL,
                    redteam_findings TEXT NOT NULL,
                    upstream_result TEXT,
                    error TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    applied_at TEXT,
                    FOREIGN KEY (plan_id) REFERENCES plans(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS applied_receipts (
                    idempotency_key TEXT PRIMARY KEY,
                    action_id TEXT NOT NULL,
                    server_name TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    result_json TEXT NOT NULL,
                    applied_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS events (
                    id TEXT PRIMARY KEY,
                    timestamp TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    plan_id TEXT,
                    action_id TEXT,
                    server_name TEXT NOT NULL,
                    tool_name TEXT NOT NULL,
                    risk_level TEXT NOT NULL,
                    latency_ms REAL NOT NULL DEFAULT 0.0,
                    summary TEXT NOT NULL,
                    details TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS settings (
                    key TEXT PRIMARY KEY,
                    value TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_actions_plan ON staged_actions(plan_id);
                CREATE INDEX IF NOT EXISTS idx_actions_status ON staged_actions(status);
                CREATE INDEX IF NOT EXISTS idx_events_ts ON events(timestamp DESC);
                """
            )
            self._conn.commit()

    # --- Policy persistence ---

    def get_policy(self) -> DraftPolicy:
        with self._lock:
            row = self._conn.execute(
                "SELECT value FROM settings WHERE key = 'policy'"
            ).fetchone()
            if not row:
                return DraftPolicy()
            return DraftPolicy.model_validate_json(row["value"])

    def save_policy(self, policy: DraftPolicy) -> DraftPolicy:
        with self._lock:
            self._conn.execute(
                "INSERT INTO settings(key, value) VALUES('policy', ?) "
                "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                (policy.model_dump_json(),),
            )
            self._conn.commit()
            return policy

    # --- Plans ---

    def ensure_plan(
        self, plan_id: str | None = None, name: str | None = None, source: str = "mcp-proxy"
    ) -> str:
        with self._lock:
            if plan_id:
                row = self._conn.execute(
                    "SELECT id FROM plans WHERE id = ?", (plan_id,)
                ).fetchone()
                if row:
                    return row["id"]
            pid = plan_id or f"plan_{uuid.uuid4().hex[:8]}"
            now = utc_now_iso()
            self._conn.execute(
                "INSERT INTO plans(id, name, source, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
                (pid, name or f"Session {pid[-4:]}", source, now, now),
            )
            self._conn.commit()
            return pid

    def list_plans(self) -> list[PlanSummary]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM plans ORDER BY updated_at DESC LIMIT 50"
            ).fetchall()
            summaries: list[PlanSummary] = []
            for r in rows:
                actions = self.list_actions(plan_id=r["id"])
                summaries.append(
                    PlanSummary(
                        id=r["id"],
                        name=r["name"],
                        source=r["source"],
                        created_at=r["created_at"],
                        updated_at=r["updated_at"],
                        total_actions=len(actions),
                        staged_count=sum(a.status == ActionStatus.STAGED for a in actions),
                        approved_count=sum(a.status == ActionStatus.APPROVED for a in actions),
                        applied_count=sum(a.status == ActionStatus.APPLIED for a in actions),
                        rejected_count=sum(
                            a.status in (ActionStatus.REJECTED, ActionStatus.DISCARDED)
                            for a in actions
                        ),
                        blocked_count=sum(a.decision == "block" for a in actions),
                        destructive_count=sum(
                            a.risk_level == RiskLevel.DESTRUCTIVE for a in actions
                        ),
                        redteam_count=sum(len(a.redteam_findings) > 0 for a in actions),
                    )
                )
            return summaries

    # --- Staged Actions & Idempotency ---

    def has_applied_receipt(self, idempotency_key: str) -> dict[str, Any] | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM applied_receipts WHERE idempotency_key = ?",
                (idempotency_key,),
            ).fetchone()
            if not row:
                return None
            return {
                "action_id": row["action_id"],
                "applied_at": row["applied_at"],
                "result": json.loads(row["result_json"]),
            }

    def stage_action(
        self,
        request: ToolCallRequest,
        classification: ClassificationResult,
        *,
        plan_name: str | None = None,
        source: str = "mcp-proxy",
        latency_ms: float = 0.0,
    ) -> StagedAction:
        with self._lock:
            plan_id = self.ensure_plan(request.plan_id, name=plan_name, source=source)
            action_id = f"act_{uuid.uuid4().hex[:10]}"
            now = utc_now_iso()
            decision = "block" if classification.decision == "block" else "stage"
            status = ActionStatus.REJECTED if decision == "block" else ActionStatus.STAGED

            action = StagedAction(
                id=action_id,
                plan_id=plan_id,
                idempotency_key=classification.idempotency_key,
                server_name=request.server_name,
                tool_name=request.tool_name,
                agent_name=request.agent_name,
                original_arguments=request.arguments,
                edited_arguments=request.arguments,
                was_edited=False,
                risk_level=classification.risk_level,
                decision=decision,
                status=status,
                reversible=classification.reversible,
                blast_radius=classification.blast_radius,
                confidence=classification.confidence,
                plain_summary=classification.plain_summary,
                reasons=classification.reasons,
                matched_signals=classification.matched_signals,
                redteam_findings=classification.redteam_findings,
                created_at=now,
                updated_at=now,
            )

            self._conn.execute(
                """
                INSERT INTO staged_actions (
                    id, plan_id, idempotency_key, server_name, tool_name, agent_name,
                    original_arguments, edited_arguments, was_edited, risk_level,
                    decision, status, reversible, blast_radius, confidence,
                    plain_summary, reasons, matched_signals, redteam_findings,
                    upstream_result, error, created_at, updated_at, applied_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    action.id,
                    action.plan_id,
                    action.idempotency_key,
                    action.server_name,
                    action.tool_name,
                    action.agent_name,
                    json.dumps(action.original_arguments, sort_keys=True, default=str),
                    json.dumps(action.edited_arguments, sort_keys=True, default=str),
                    0,
                    action.risk_level.value,
                    action.decision,
                    action.status.value,
                    1 if action.reversible else 0,
                    action.blast_radius,
                    action.confidence,
                    action.plain_summary,
                    json.dumps(action.reasons),
                    json.dumps(action.matched_signals),
                    json.dumps([f.model_dump() for f in action.redteam_findings]),
                    None,
                    None,
                    action.created_at,
                    action.updated_at,
                    None,
                ),
            )
            self._conn.execute(
                "UPDATE plans SET updated_at = ? WHERE id = ?", (now, plan_id)
            )
            self._conn.commit()

        self.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type="redteam_blocked" if decision == "block" else "write_staged",
                plan_id=plan_id,
                action_id=action.id,
                server_name=action.server_name,
                tool_name=action.tool_name,
                risk_level=action.risk_level,
                latency_ms=round(latency_ms, 2),
                summary=action.plain_summary,
                details={
                    "idempotency_key": action.idempotency_key,
                    "redteam_rules": [f.rule_id for f in action.redteam_findings],
                },
            )
        )
        return action

    def _row_to_action(self, row: sqlite3.Row) -> StagedAction:
        return StagedAction(
            id=row["id"],
            plan_id=row["plan_id"],
            idempotency_key=row["idempotency_key"],
            server_name=row["server_name"],
            tool_name=row["tool_name"],
            agent_name=row["agent_name"],
            original_arguments=json.loads(row["original_arguments"]),
            edited_arguments=json.loads(row["edited_arguments"]),
            was_edited=bool(row["was_edited"]),
            risk_level=RiskLevel(row["risk_level"]),
            decision=row["decision"],
            status=ActionStatus(row["status"]),
            reversible=bool(row["reversible"]),
            blast_radius=row["blast_radius"],
            confidence=float(row["confidence"]),
            plain_summary=row["plain_summary"],
            reasons=json.loads(row["reasons"]),
            matched_signals=json.loads(row["matched_signals"]),
            redteam_findings=[
                RedTeamFinding.model_validate(item)
                for item in json.loads(row["redteam_findings"])
            ],
            upstream_result=(
                json.loads(row["upstream_result"]) if row["upstream_result"] else None
            ),
            error=row["error"],
            created_at=row["created_at"],
            updated_at=row["updated_at"],
            applied_at=row["applied_at"],
        )

    def get_action(self, action_id: str) -> StagedAction | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM staged_actions WHERE id = ?", (action_id,)
            ).fetchone()
            return self._row_to_action(row) if row else None

    def list_actions(
        self,
        *,
        plan_id: str | None = None,
        status: ActionStatus | None = None,
        risk_level: RiskLevel | None = None,
    ) -> list[StagedAction]:
        clauses: list[str] = []
        params: list[Any] = []
        if plan_id:
            clauses.append("plan_id = ?")
            params.append(plan_id)
        if status:
            clauses.append("status = ?")
            params.append(status.value)
        if risk_level:
            clauses.append("risk_level = ?")
            params.append(risk_level.value)

        sql = "SELECT * FROM staged_actions"
        if clauses:
            sql += " WHERE " + " AND ".join(clauses)
        sql += " ORDER BY created_at DESC"
        with self._lock:
            rows = self._conn.execute(sql, params).fetchall()
            return [self._row_to_action(r) for r in rows]

    def edit_action_arguments(
        self, action_id: str, new_arguments: dict[str, Any]
    ) -> StagedAction:
        with self._lock:
            existing = self.get_action(action_id)
            if not existing:
                raise KeyError(f"Action '{action_id}' not found.")
            if existing.status == ActionStatus.APPLIED:
                raise ValueError("Cannot edit an action that has already been applied.")
            now = utc_now_iso()
            was_edited = new_arguments != existing.original_arguments
            self._conn.execute(
                """
                UPDATE staged_actions
                SET edited_arguments = ?, was_edited = ?, updated_at = ?
                WHERE id = ?
                """,
                (
                    json.dumps(new_arguments, sort_keys=True, default=str),
                    1 if was_edited else 0,
                    now,
                    action_id,
                ),
            )
            self._conn.execute(
                "UPDATE plans SET updated_at = ? WHERE id = ?", (now, existing.plan_id)
            )
            self._conn.commit()
            updated = self.get_action(action_id)
            assert updated is not None

        self.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type="action_edited",
                plan_id=updated.plan_id,
                action_id=updated.id,
                server_name=updated.server_name,
                tool_name=updated.tool_name,
                risk_level=updated.risk_level,
                summary=f"Reviewer edited arguments for {updated.server_name}.{updated.tool_name}.",
                details={"changed_keys": sorted(new_arguments.keys())},
            )
        )
        return updated

    def set_action_status(self, action_id: str, status: ActionStatus) -> StagedAction:
        with self._lock:
            existing = self.get_action(action_id)
            if not existing:
                raise KeyError(f"Action '{action_id}' not found.")
            if existing.status == ActionStatus.APPLIED:
                raise ValueError("Action has already been applied and cannot change status.")
            now = utc_now_iso()
            self._conn.execute(
                "UPDATE staged_actions SET status = ?, updated_at = ? WHERE id = ?",
                (status.value, now, action_id),
            )
            self._conn.execute(
                "UPDATE plans SET updated_at = ? WHERE id = ?", (now, existing.plan_id)
            )
            self._conn.commit()
            updated = self.get_action(action_id)
            assert updated is not None

        evt_type = (
            "action_approved"
            if status == ActionStatus.APPROVED
            else "action_rejected"
            if status in (ActionStatus.REJECTED, ActionStatus.DISCARDED)
            else "write_staged"
        )
        self.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type=evt_type,
                plan_id=updated.plan_id,
                action_id=updated.id,
                server_name=updated.server_name,
                tool_name=updated.tool_name,
                risk_level=updated.risk_level,
                summary=f"Marked {updated.server_name}.{updated.tool_name} as {status.value}.",
            )
        )
        return updated

    def mark_applied(
        self, action_id: str, upstream_result: dict[str, Any], *, latency_ms: float = 0.0
    ) -> StagedAction:
        with self._lock:
            existing = self.get_action(action_id)
            if not existing:
                raise KeyError(f"Action '{action_id}' not found.")
            now = utc_now_iso()
            res_json = json.dumps(upstream_result, sort_keys=True, default=str)
            self._conn.execute(
                """
                UPDATE staged_actions
                SET status = ?, upstream_result = ?, error = NULL, updated_at = ?, applied_at = ?
                WHERE id = ?
                """,
                (ActionStatus.APPLIED.value, res_json, now, now, action_id),
            )
            self._conn.execute(
                """
                INSERT OR IGNORE INTO applied_receipts
                (idempotency_key, action_id, server_name, tool_name, result_json, applied_at)
                VALUES (?, ?, ?, ?, ?, ?)
                """,
                (
                    existing.idempotency_key,
                    existing.id,
                    existing.server_name,
                    existing.tool_name,
                    res_json,
                    now,
                ),
            )
            self._conn.execute(
                "UPDATE plans SET updated_at = ? WHERE id = ?", (now, existing.plan_id)
            )
            self._conn.commit()
            updated = self.get_action(action_id)
            assert updated is not None

        self.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type="action_applied",
                plan_id=updated.plan_id,
                action_id=updated.id,
                server_name=updated.server_name,
                tool_name=updated.tool_name,
                risk_level=updated.risk_level,
                latency_ms=round(latency_ms, 2),
                summary=f"Applied {updated.server_name}.{updated.tool_name} to upstream server.",
                details={"idempotency_key": updated.idempotency_key},
            )
        )
        return updated

    def mark_failed(self, action_id: str, error_msg: str) -> StagedAction:
        with self._lock:
            existing = self.get_action(action_id)
            if not existing:
                raise KeyError(f"Action '{action_id}' not found.")
            now = utc_now_iso()
            self._conn.execute(
                "UPDATE staged_actions SET status = ?, error = ?, updated_at = ? WHERE id = ?",
                (ActionStatus.FAILED.value, error_msg, now, action_id),
            )
            self._conn.commit()
            updated = self.get_action(action_id)
            assert updated is not None

        self.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type="action_failed",
                plan_id=updated.plan_id,
                action_id=updated.id,
                server_name=updated.server_name,
                tool_name=updated.tool_name,
                risk_level=updated.risk_level,
                summary=f"Execution failed for {updated.server_name}.{updated.tool_name}: {error_msg}",
            )
        )
        return updated

    def discard_plan(self, plan_id: str) -> int:
        with self._lock:
            now = utc_now_iso()
            cur = self._conn.execute(
                """
                UPDATE staged_actions
                SET status = ?, updated_at = ?
                WHERE plan_id = ? AND status IN (?, ?)
                """,
                (
                    ActionStatus.DISCARDED.value,
                    now,
                    plan_id,
                    ActionStatus.STAGED.value,
                    ActionStatus.APPROVED.value,
                ),
            )
            self._conn.execute(
                "UPDATE plans SET updated_at = ? WHERE id = ?", (now, plan_id)
            )
            self._conn.commit()
            count = cur.rowcount

        if count > 0:
            self.record_event(
                ExecutionEvent(
                    id=f"evt_{uuid.uuid4().hex[:10]}",
                    event_type="plan_discarded",
                    plan_id=plan_id,
                    server_name="fulla",
                    tool_name="discard_plan",
                    risk_level=RiskLevel.READ,
                    summary=f"Discarded {count} pending action(s) in plan {plan_id}.",
                )
            )
        return count

    # --- Live Events & SSE Pub/Sub ---

    def record_event(self, event: ExecutionEvent) -> ExecutionEvent:
        with self._lock:
            self._conn.execute(
                """
                INSERT INTO events (
                    id, timestamp, event_type, plan_id, action_id, server_name,
                    tool_name, risk_level, latency_ms, summary, details
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    event.id,
                    event.timestamp,
                    event.event_type,
                    event.plan_id,
                    event.action_id,
                    event.server_name,
                    event.tool_name,
                    event.risk_level.value,
                    event.latency_ms,
                    event.summary,
                    json.dumps(event.details, default=str),
                ),
            )
            self._conn.commit()
            subs = list(self._subscribers)

        for loop, queue in subs:
            if not loop.is_closed():
                loop.call_soon_threadsafe(self._enqueue_nowait, queue, event)
        return event

    @staticmethod
    def _enqueue_nowait(queue: asyncio.Queue[ExecutionEvent], event: ExecutionEvent) -> None:
        try:
            queue.put_nowait(event)
        except asyncio.QueueFull:
            pass

    def list_events(self, limit: int = 80) -> list[ExecutionEvent]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM events ORDER BY timestamp DESC LIMIT ?", (limit,)
            ).fetchall()
            return [
                ExecutionEvent(
                    id=r["id"],
                    timestamp=r["timestamp"],
                    event_type=r["event_type"],
                    plan_id=r["plan_id"],
                    action_id=r["action_id"],
                    server_name=r["server_name"],
                    tool_name=r["tool_name"],
                    risk_level=RiskLevel(r["risk_level"]),
                    latency_ms=float(r["latency_ms"]),
                    summary=r["summary"],
                    details=json.loads(r["details"]),
                )
                for r in rows
            ]

    async def subscribe_events(self) -> AsyncIterator[ExecutionEvent]:
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[ExecutionEvent] = asyncio.Queue(maxsize=200)
        entry = (loop, queue)
        with self._lock:
            self._subscribers.append(entry)
        try:
            while True:
                event = await queue.get()
                yield event
        finally:
            with self._lock:
                if entry in self._subscribers:
                    self._subscribers.remove(entry)
