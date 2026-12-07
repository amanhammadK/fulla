from __future__ import annotations

import json
import subprocess
import sys
import threading
import time
import uuid
from typing import Any, Callable

from fulla.classifier import classify_tool_call
from fulla.schemas import (
    ActionStatus,
    ClassificationResult,
    DraftPolicy,
    ExecutionEvent,
    RiskLevel,
    StagedAction,
    ToolAnnotations,
    ToolCallRequest,
    utc_now_iso,
)
from fulla.store import DraftStore


def intercept_tool_call(
    store: DraftStore,
    request: ToolCallRequest,
    *,
    policy: DraftPolicy | None = None,
    plan_name: str | None = None,
    source: str = "mcp-proxy",
    upstream_executor: Callable[[ToolCallRequest], dict[str, Any]] | None = None,
) -> tuple[ClassificationResult, StagedAction | None, dict[str, Any] | None]:
    """Classify and handle a single MCP tool call through Fulla.

    Returns (classification, staged_action_or_none, passthrough_result_or_none).
    """
    t0 = time.perf_counter()
    pol = policy or store.get_policy()
    classification = classify_tool_call(request, policy=pol)

    if classification.decision == "pass_through":
        if upstream_executor is not None:
            result = upstream_executor(request)
        else:
            result = {
                "ok": True,
                "mode": "live_passthrough",
                "server": request.server_name,
                "tool": request.tool_name,
                "message": f"Read-only call to {request.server_name}.{request.tool_name} executed live.",
            }
        latency_ms = (time.perf_counter() - t0) * 1000.0
        store.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type="read_passthrough",
                plan_id=request.plan_id,
                server_name=request.server_name,
                tool_name=request.tool_name,
                risk_level=RiskLevel.READ,
                latency_ms=round(latency_ms, 2),
                summary=classification.plain_summary,
                details={"matched_signals": classification.matched_signals},
            )
        )
        return classification, None, result

    # Enforce per-plan staging ceiling
    plan_id = store.ensure_plan(request.plan_id, name=plan_name, source=source)
    existing_in_plan = store.list_actions(plan_id=plan_id)
    if len(existing_in_plan) >= pol.max_staged_actions_per_plan:
        raise RuntimeError(
            f"Plan '{plan_id}' reached the maximum of {pol.max_staged_actions_per_plan} staged actions."
        )

    request_with_plan = request.model_copy(update={"plan_id": plan_id})
    latency_ms = (time.perf_counter() - t0) * 1000.0
    staged = store.stage_action(
        request_with_plan,
        classification,
        plan_name=plan_name,
        source=source,
        latency_ms=latency_ms,
    )
    return classification, staged, None


def _simulate_upstream_apply(action: StagedAction) -> dict[str, Any]:
    """Generate a deterministic, clear receipt for local/demo staged actions."""
    receipt_id = f"rcpt_{uuid.uuid4().hex[:8]}"
    return {
        "ok": True,
        "mode": "local_apply_receipt",
        "receipt_id": receipt_id,
        "idempotency_key": action.idempotency_key,
        "server": action.server_name,
        "tool": action.tool_name,
        "applied_arguments": action.edited_arguments,
        "was_edited_before_apply": action.was_edited,
        "timestamp": utc_now_iso(),
        "message": (
            f"Applied {action.server_name}.{action.tool_name} once with idempotency key "
            f"{action.idempotency_key[:12]}."
        ),
    }


def _replay_via_stdio_command(
    upstream_cmd: list[str], tool_name: str, arguments: dict[str, Any], timeout: float = 30.0
) -> dict[str, Any]:
    """Spawn an upstream stdio MCP server briefly, initialize it, and execute one tools/call."""
    proc = subprocess.Popen(
        upstream_cmd,
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        encoding="utf-8",
    )
    assert proc.stdin is not None and proc.stdout is not None
    try:
        init_req = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2024-11-05",
                "capabilities": {},
                "clientInfo": {"name": "fulla-apply", "version": "0.1.0"},
            },
        }
        proc.stdin.write(json.dumps(init_req) + "\n")
        proc.stdin.flush()
        _ = proc.stdout.readline()

        notif = {"jsonrpc": "2.0", "method": "notifications/initialized", "params": {}}
        proc.stdin.write(json.dumps(notif) + "\n")
        proc.stdin.flush()

        call_req = {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {"name": tool_name, "arguments": arguments},
        }
        proc.stdin.write(json.dumps(call_req) + "\n")
        proc.stdin.flush()

        deadline = time.time() + timeout
        while time.time() < deadline:
            line = proc.stdout.readline()
            if not line:
                break
            try:
                msg = json.loads(line)
            except json.JSONDecodeError:
                continue
            if msg.get("id") == 2:
                if "error" in msg:
                    raise RuntimeError(f"Upstream MCP error: {msg['error']}")
                return msg.get("result", {"ok": True})
        raise TimeoutError(f"Upstream MCP server timed out after {timeout}s.")
    finally:
        try:
            proc.terminate()
            proc.wait(timeout=3)
        except Exception:
            proc.kill()


def execute_approved_action(
    store: DraftStore,
    action_id: str,
    *,
    allow_blocked_override: bool = False,
    upstream_cmd: list[str] | None = None,
    executor: Callable[[StagedAction], dict[str, Any]] | None = None,
) -> tuple[StagedAction, bool]:
    """Apply a staged or approved action exactly once using idempotency receipts.

    Returns (updated_action, duplicate_prevented).
    """
    action = store.get_action(action_id)
    if not action:
        raise KeyError(f"Action '{action_id}' not found.")

    if action.decision == "block" and not allow_blocked_override:
        raise ValueError(
            "This action was blocked by red-team security rules and cannot be applied without "
            "an explicit security override."
        )

    if action.status in (ActionStatus.REJECTED, ActionStatus.DISCARDED):
        raise ValueError(f"Action '{action_id}' is {action.status.value} and cannot be applied.")

    # Idempotency guard: prevent duplicate execution of the exact same payload
    prior_receipt = store.has_applied_receipt(action.idempotency_key)
    if action.status == ActionStatus.APPLIED or prior_receipt is not None:
        store.record_event(
            ExecutionEvent(
                id=f"evt_{uuid.uuid4().hex[:10]}",
                event_type="duplicate_prevented",
                plan_id=action.plan_id,
                action_id=action.id,
                server_name=action.server_name,
                tool_name=action.tool_name,
                risk_level=action.risk_level,
                summary=(
                    f"Prevented duplicate execution of {action.server_name}.{action.tool_name} "
                    f"(idempotency key {action.idempotency_key[:12]} already applied)."
                ),
                details={
                    "idempotency_key": action.idempotency_key,
                    "original_action_id": prior_receipt["action_id"] if prior_receipt else action.id,
                },
            )
        )
        if action.status != ActionStatus.APPLIED and prior_receipt is not None:
            action = store.mark_applied(action.id, prior_receipt["result"], latency_ms=0.0)
        return action, True

    t0 = time.perf_counter()
    try:
        if executor is not None:
            upstream_result = executor(action)
        elif upstream_cmd:
            upstream_result = _replay_via_stdio_command(
                upstream_cmd, action.tool_name, action.edited_arguments
            )
        else:
            upstream_result = _simulate_upstream_apply(action)
        latency_ms = (time.perf_counter() - t0) * 1000.0
        updated = store.mark_applied(action.id, upstream_result, latency_ms=latency_ms)
        return updated, False
    except Exception as exc:
        failed = store.mark_failed(action.id, str(exc))
        raise RuntimeError(f"Failed to apply {failed.server_name}.{failed.tool_name}: {exc}") from exc


class StdioMcpProxy:
    """Real JSON-RPC 2.0 stdio MCP staging proxy.

    Sits transparently between an MCP client (Claude Code, Cursor, OpenCode, OpenClaw)
    and any upstream stdio MCP server command. Reads pass straight through to the real
    upstream server; mutating writes are staged in SQLite and return a clear structured
    draft receipt so the agent can continue planning without executing irreversible writes.
    """

    def __init__(
        self,
        server_name: str,
        upstream_cmd: list[str],
        store: DraftStore,
        *,
        plan_id: str | None = None,
        agent_name: str | None = None,
    ):
        self.server_name = server_name
        self.upstream_cmd = upstream_cmd
        self.store = store
        self.plan_id = store.ensure_plan(
            plan_id, name=f"MCP session ({server_name})", source="mcp-stdio-proxy"
        )
        self.agent_name = agent_name
        self._tool_cache: dict[str, tuple[ToolAnnotations | None, str | None]] = {}
        self._pending_tools_list_ids: set[Any] = set()
        self._write_lock = threading.Lock()
        self._proc: subprocess.Popen[str] | None = None

    def _emit_to_client(self, message: dict[str, Any]) -> None:
        with self._write_lock:
            sys.stdout.write(json.dumps(message, separators=(",", ":")) + "\n")
            sys.stdout.flush()

    def _emit_to_upstream(self, message: dict[str, Any]) -> None:
        assert self._proc is not None and self._proc.stdin is not None
        self._proc.stdin.write(json.dumps(message, separators=(",", ":")) + "\n")
        self._proc.stdin.flush()

    def _cache_tools_from_response(self, msg: dict[str, Any]) -> None:
        result = msg.get("result")
        if not isinstance(result, dict):
            return
        tools = result.get("tools")
        if not isinstance(tools, list):
            return
        for tool in tools:
            if not isinstance(tool, dict) or not tool.get("name"):
                continue
            ann_raw = tool.get("annotations")
            ann = ToolAnnotations.model_validate(ann_raw) if isinstance(ann_raw, dict) else None
            desc = tool.get("description") if isinstance(tool.get("description"), str) else None
            self._tool_cache[str(tool["name"])] = (ann, desc)

    def _pump_upstream_stdout(self) -> None:
        assert self._proc is not None and self._proc.stdout is not None
        for line in self._proc.stdout:
            stripped = line.strip()
            if not stripped:
                continue
            try:
                msg = json.loads(stripped)
            except json.JSONDecodeError:
                continue
            req_id = msg.get("id")
            if req_id in self._pending_tools_list_ids:
                self._pending_tools_list_ids.discard(req_id)
                self._cache_tools_from_response(msg)
            self._emit_to_client(msg)

    def handle_client_message(self, msg: dict[str, Any]) -> None:
        method = msg.get("method")
        req_id = msg.get("id")

        if method == "tools/list" and req_id is not None:
            self._pending_tools_list_ids.add(req_id)
            self._emit_to_upstream(msg)
            return

        if method == "tools/call":
            params = msg.get("params") or {}
            tool_name = str(params.get("name") or "")
            arguments = params.get("arguments") or {}
            if not isinstance(arguments, dict):
                arguments = {"value": arguments}
            ann, desc = self._tool_cache.get(tool_name, (None, None))
            req = ToolCallRequest(
                server_name=self.server_name,
                tool_name=tool_name,
                arguments=arguments,
                annotations=ann,
                description=desc,
                plan_id=self.plan_id,
                agent_name=self.agent_name,
            )
            policy = self.store.get_policy()
            t0 = time.perf_counter()
            classification = classify_tool_call(req, policy=policy)

            if classification.decision == "pass_through":
                self.store.record_event(
                    ExecutionEvent(
                        id=f"evt_{uuid.uuid4().hex[:10]}",
                        event_type="read_passthrough",
                        plan_id=self.plan_id,
                        server_name=self.server_name,
                        tool_name=tool_name,
                        risk_level=RiskLevel.READ,
                        latency_ms=round((time.perf_counter() - t0) * 1000.0, 2),
                        summary=classification.plain_summary,
                        details={"matched_signals": classification.matched_signals},
                    )
                )
                self._emit_to_upstream(msg)
                return

            staged = self.store.stage_action(
                req,
                classification,
                source="mcp-stdio-proxy",
                latency_ms=(time.perf_counter() - t0) * 1000.0,
            )
            if classification.decision == "block":
                text_payload = json.dumps(
                    {
                        "fulla_status": "blocked_by_redteam",
                        "action_id": staged.id,
                        "plan_id": staged.plan_id,
                        "risk_level": staged.risk_level.value,
                        "findings": [f.model_dump() for f in staged.redteam_findings],
                        "message": (
                            "Fulla blocked this call because a critical security rule fired. "
                            "Do not retry with an obfuscated payload."
                        ),
                    },
                    indent=2,
                )
                self._emit_to_client(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "isError": True,
                            "content": [{"type": "text", "text": text_payload}],
                        },
                    }
                )
            else:
                text_payload = json.dumps(
                    {
                        "fulla_status": "staged_for_review",
                        "action_id": staged.id,
                        "plan_id": staged.plan_id,
                        "idempotency_key": staged.idempotency_key,
                        "risk_level": staged.risk_level.value,
                        "reversible": staged.reversible,
                        "summary": staged.plain_summary,
                        "message": (
                            "Fulla staged this write without executing it. A human reviewer "
                            "can inspect, edit arguments, and apply it from 'fulla ui' or "
                            "'fulla apply'."
                        ),
                    },
                    indent=2,
                )
                self._emit_to_client(
                    {
                        "jsonrpc": "2.0",
                        "id": req_id,
                        "result": {
                            "isError": False,
                            "content": [{"type": "text", "text": text_payload}],
                        },
                    }
                )
            return

        # All other MCP methods (initialize, prompts/*, resources/*, notifications) pass through
        self._emit_to_upstream(msg)

    def run_forever(self) -> int:
        self._proc = subprocess.Popen(
            self.upstream_cmd,
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=sys.stderr,
            text=True,
            encoding="utf-8",
            bufsize=1,
        )
        reader = threading.Thread(target=self._pump_upstream_stdout, daemon=True)
        reader.start()

        try:
            for raw_line in sys.stdin:
                stripped = raw_line.strip()
                if not stripped:
                    continue
                try:
                    msg = json.loads(stripped)
                except json.JSONDecodeError:
                    continue
                self.handle_client_message(msg)
        finally:
            if self._proc.stdin:
                try:
                    self._proc.stdin.close()
                except Exception:
                    pass
            try:
                self._proc.wait(timeout=5)
            except Exception:
                self._proc.kill()
        return self._proc.returncode or 0
