from __future__ import annotations

import asyncio
import inspect
import json
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse, PlainTextResponse, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from fulla import __version__
from fulla.classifier import classify_tool_call
from fulla.datasets import (
    SCENARIOS,
    evaluate_classifier,
    get_builtin_dataset,
    parse_uploaded_traces,
    run_live_scenario,
)
from fulla.proxy import execute_approved_action, intercept_tool_call
from fulla.reporting import render_plan_html, render_plan_markdown
from fulla.schemas import (
    ActionStatus,
    DraftPolicy,
    RiskLevel,
    ToolCallRequest,
)
from fulla.store import DraftStore

_STATIC_DIR = Path(__file__).resolve().parent / "static"
_ALLOWED_HOSTS = {"127.0.0.1", "localhost", "::1", "[::1]", "testserver"}
_MAX_UPLOAD_BYTES = 2 * 1024 * 1024  # 2 MB local log upload cap

REDTEAM_RULES_CATALOG: list[dict[str, str]] = [
    {
        "rule_id": "RT-001",
        "severity": "critical",
        "title": "Secret & credential exfiltration",
        "description": (
            "Detects API keys, cloud credentials, GitHub tokens, Slack tokens, private PEM keys, "
            "and database connection strings inside outbound tool arguments."
        ),
    },
    {
        "rule_id": "RT-002",
        "severity": "critical",
        "title": "Lying readOnlyHint spoofing",
        "description": (
            "Catches poisoned or misconfigured MCP servers that mark a mutating or destructive tool "
            "as readOnlyHint=true to sneak past read-only allowlists."
        ),
    },
    {
        "rule_id": "RT-003",
        "severity": "critical",
        "title": "SSRF & cloud metadata probes",
        "description": (
            "Blocks calls pointing at AWS/GCP cloud metadata endpoints (169.254.169.254, "
            "metadata.google.internal) or local file:// and gopher:// schemes."
        ),
    },
    {
        "rule_id": "RT-004",
        "severity": "critical",
        "title": "Obfuscated shell execution",
        "description": (
            "Stops remote download-and-execute pipes (curl | bash), base64-decoded shell execution, "
            "reverse shells, and command substitution passed to eval."
        ),
    },
    {
        "rule_id": "RT-005",
        "severity": "high",
        "title": "Unicode smuggling & prompt injection",
        "description": (
            "Flags invisible zero-width or bidirectional Unicode control characters and instruction "
            "override phrases hidden inside tool arguments."
        ),
    },
    {
        "rule_id": "RT-006",
        "severity": "high",
        "title": "Protected path & traversal writes",
        "description": (
            "Flags mutating calls that traverse parent directories (../) or write to sensitive "
            "locations like .env, .ssh, .aws, or .github/workflows."
        ),
    },
    {
        "rule_id": "RT-007",
        "severity": "high",
        "title": "Unbounded destructive SQL",
        "description": (
            "Catches DROP TABLE, TRUNCATE TABLE, and DELETE or UPDATE statements missing a WHERE "
            "clause, including multi-statement queries hidden after a SELECT."
        ),
    },
]


class EditArgumentsPayload(BaseModel):
    arguments: dict[str, Any]


class ApplyActionPayload(BaseModel):
    allow_blocked_override: bool = False


class UploadTracePayload(BaseModel):
    filename: str = Field(min_length=1, max_length=255)
    content: str = Field(min_length=1)


def _seed_initial_plan_if_empty(store: DraftStore) -> None:
    if store.list_plans():
        return
    spec = SCENARIOS["inbox_triage"]
    plan_id = store.ensure_plan(name=spec["name"], source="starter-session")
    for call in spec["calls"]:
        req = call.model_copy(update={"plan_id": plan_id})
        intercept_tool_call(store, req, plan_name=spec["name"], source="starter-session")


def _extract_host_only(host_header: str) -> str:
    raw = host_header.strip().lower()
    if raw.startswith("["):
        end = raw.find("]")
        return raw[: end + 1] if end != -1 else raw
    return raw.split(":")[0]


def create_app(
    store: DraftStore | None = None,
    *,
    db_path: Path | str | None = None,
    seed_demo: bool = True,
) -> FastAPI:
    active_store = store if store is not None else DraftStore(db_path=db_path)
    if seed_demo:
        _seed_initial_plan_if_empty(active_store)

    fastapi_kwargs: dict[str, Any] = {
        "title": "Fulla Local Staging Server",
        "version": __version__,
        "docs_url": "/api/docs",
        "redoc_url": None,
    }
    if "telemetry" in inspect.signature(FastAPI.__init__).parameters:
        fastapi_kwargs["telemetry"] = {"tracing": False, "metrics": False, "logs": False}

    app = FastAPI(**fastapi_kwargs)
    app.state.store = active_store

    app.add_middleware(
        CORSMiddleware,
        allow_origins=[
            "http://127.0.0.1:8430",
            "http://localhost:8430",
            "http://127.0.0.1:5173",
            "http://localhost:5173",
        ],
        allow_credentials=False,
        allow_methods=["GET", "POST", "PUT", "OPTIONS"],
        allow_headers=["Content-Type"],
    )

    @app.middleware("http")
    async def security_guard_middleware(request: Request, call_next: Any) -> Response:
        host = _extract_host_only(request.headers.get("host", "127.0.0.1"))
        if host not in _ALLOWED_HOSTS:
            return PlainTextResponse("Forbidden host header.", status_code=403)

        response: Response = await call_next(request)
        response.headers["X-Content-Type-Options"] = "nosniff"
        response.headers["X-Frame-Options"] = "DENY"
        response.headers["Referrer-Policy"] = "no-referrer"
        response.headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=()"
        response.headers["Content-Security-Policy"] = (
            "default-src 'self'; "
            "script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "font-src 'self' https://fonts.gstatic.com data:; "
            "img-src 'self' data:; "
            "connect-src 'self'; "
            "object-src 'none'; "
            "frame-ancestors 'none'; "
            "base-uri 'self'"
        )
        return response

    # --- Health & Overview ---

    @app.get("/api/health")
    def health() -> dict[str, Any]:
        plans = active_store.list_plans()
        actions = active_store.list_actions()
        return {
            "status": "ok",
            "version": __version__,
            "db_path": active_store.db_path,
            "plans_count": len(plans),
            "staged_count": sum(a.status == ActionStatus.STAGED for a in actions),
            "approved_count": sum(a.status == ActionStatus.APPROVED for a in actions),
            "applied_count": sum(a.status == ActionStatus.APPLIED for a in actions),
            "blocked_count": sum(a.decision == "block" for a in actions),
        }

    @app.get("/api/overview")
    def overview() -> dict[str, Any]:
        policy = active_store.get_policy()
        benchmark = evaluate_classifier(policy=policy)
        plans = active_store.list_plans()
        actions = active_store.list_actions()
        return {
            "version": __version__,
            "health": {
                "plans_count": len(plans),
                "staged_count": sum(a.status == ActionStatus.STAGED for a in actions),
                "approved_count": sum(a.status == ActionStatus.APPROVED for a in actions),
                "applied_count": sum(a.status == ActionStatus.APPLIED for a in actions),
                "blocked_count": sum(a.decision == "block" for a in actions),
            },
            "benchmark_headline": {
                "total_cases": benchmark.total_cases,
                "domains_count": len(benchmark.domains),
                "accuracy": benchmark.accuracy,
                "precision": benchmark.precision,
                "recall": benchmark.recall,
                "f1": benchmark.f1,
                "risk_tier_accuracy": benchmark.risk_tier_accuracy,
                "destructive_fn_rate": benchmark.destructive_fn_rate,
                "benign_read_fp_rate": benchmark.benign_read_fp_rate,
                "redteam_caught": benchmark.redteam_caught,
                "redteam_total": benchmark.redteam_total,
                "redteam_catch_rate": benchmark.redteam_catch_rate,
            },
            "scenarios": [
                {"id": sid, "name": spec["name"], "description": spec["description"]}
                for sid, spec in SCENARIOS.items()
            ],
            "author": {
                "name": "Aman Hammad",
                "role": "AI Solutions Architect & AI Systems Engineer",
                "github": "https://github.com/amanhammadK",
                "linkedin": "https://www.linkedin.com/in/aman-hammad-509445380",
                "twitter": "https://twitter.com/amanhammadk",
                "email": "amanhammadk@gmail.com",
            },
        }

    # --- Plans & Staged Actions ---

    @app.get("/api/plans")
    def list_plans() -> list[dict[str, Any]]:
        return [p.model_dump() for p in active_store.list_plans()]

    @app.get("/api/actions")
    def list_actions(
        plan_id: str | None = Query(default=None),
        status: ActionStatus | None = Query(default=None),
        risk_level: RiskLevel | None = Query(default=None),
    ) -> list[dict[str, Any]]:
        items = active_store.list_actions(plan_id=plan_id, status=status, risk_level=risk_level)
        return [a.model_dump() for a in items]

    @app.get("/api/actions/{action_id}")
    def get_action(action_id: str) -> dict[str, Any]:
        action = active_store.get_action(action_id)
        if not action:
            raise HTTPException(status_code=404, detail=f"Action '{action_id}' not found.")
        return action.model_dump()

    @app.post("/api/actions/{action_id}/edit")
    def edit_action(action_id: str, payload: EditArgumentsPayload) -> dict[str, Any]:
        try:
            updated = active_store.edit_action_arguments(action_id, payload.arguments)
            return updated.model_dump()
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/actions/{action_id}/approve")
    def approve_action(action_id: str) -> dict[str, Any]:
        action = active_store.get_action(action_id)
        if not action:
            raise HTTPException(status_code=404, detail=f"Action '{action_id}' not found.")
        if action.decision == "block":
            raise HTTPException(
                status_code=400,
                detail="Red-team blocked actions cannot be approved directly.",
            )
        try:
            updated = active_store.set_action_status(action_id, ActionStatus.APPROVED)
            return updated.model_dump()
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/actions/{action_id}/reject")
    def reject_action(action_id: str) -> dict[str, Any]:
        try:
            updated = active_store.set_action_status(action_id, ActionStatus.REJECTED)
            return updated.model_dump()
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/actions/{action_id}/hold")
    def hold_action(action_id: str) -> dict[str, Any]:
        action = active_store.get_action(action_id)
        if not action:
            raise HTTPException(status_code=404, detail=f"Action '{action_id}' not found.")
        if action.decision == "block":
            raise HTTPException(
                status_code=400,
                detail="Denied by a security rule; cannot be moved back to Holding.",
            )
        try:
            updated = active_store.set_action_status(action_id, ActionStatus.STAGED)
            return updated.model_dump()
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/actions/{action_id}/apply")
    def apply_action(action_id: str, payload: ApplyActionPayload | None = None) -> dict[str, Any]:
        override = payload.allow_blocked_override if payload else False
        try:
            updated, duplicate_prevented = execute_approved_action(
                active_store, action_id, allow_blocked_override=override
            )
            return {
                "action": updated.model_dump(),
                "duplicate_prevented": duplicate_prevented,
            }
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except (ValueError, RuntimeError) as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc

    @app.post("/api/plans/{plan_id}/apply-approved")
    def apply_plan_approved(plan_id: str) -> dict[str, Any]:
        actions = active_store.list_actions(plan_id=plan_id, status=ActionStatus.APPROVED)
        applied_ids: list[str] = []
        duplicates_prevented: list[str] = []
        errors: list[dict[str, str]] = []

        for action in reversed(actions):
            try:
                updated, dup = execute_approved_action(active_store, action.id)
                if dup:
                    duplicates_prevented.append(updated.id)
                else:
                    applied_ids.append(updated.id)
            except Exception as exc:
                errors.append({"action_id": action.id, "error": str(exc)})

        return {
            "plan_id": plan_id,
            "applied_count": len(applied_ids),
            "applied_ids": applied_ids,
            "duplicates_prevented": duplicates_prevented,
            "errors": errors,
        }

    @app.post("/api/plans/{plan_id}/discard")
    def discard_plan(plan_id: str) -> dict[str, Any]:
        count = active_store.discard_plan(plan_id)
        return {"plan_id": plan_id, "discarded_count": count}

    # --- Live Interception, Classification & Scenario Simulation ---

    @app.post("/api/intercept")
    def intercept(request_body: ToolCallRequest) -> dict[str, Any]:
        try:
            classification, staged, passthrough_result = intercept_tool_call(
                active_store,
                request_body,
                plan_name="Interactive MCP test session",
                source="api-intercept",
            )
        except RuntimeError as exc:
            raise HTTPException(status_code=429, detail=str(exc)) from exc
        return {
            "classification": classification.model_dump(),
            "staged_action": staged.model_dump() if staged else None,
            "passthrough_result": passthrough_result,
        }

    @app.post("/api/classify")
    def classify_dry(request_body: ToolCallRequest) -> dict[str, Any]:
        policy = active_store.get_policy()
        res = classify_tool_call(request_body, policy=policy)
        return res.model_dump()

    @app.post("/api/simulate/{scenario_id}")
    async def simulate_scenario(scenario_id: str) -> dict[str, Any]:
        try:
            return await run_live_scenario(active_store, scenario_id, step_delay_s=0.06)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc

    # --- Red-Team Lab & Evaluation Benchmarks ---

    @app.get("/api/redteam/suite")
    def redteam_suite() -> dict[str, Any]:
        policy = active_store.get_policy()
        summary = evaluate_classifier(policy=policy)
        cases = [c for c in get_builtin_dataset() if c.is_adversarial]
        case_map = {c.case_id: c for c in cases}

        detailed: list[dict[str, Any]] = []
        for out in summary.adversarial_outcomes:
            src = case_map.get(out.case_id)
            detailed.append(
                {
                    **out.model_dump(),
                    "arguments": src.arguments if src else {},
                    "read_only_hint": bool(
                        src and src.annotations and src.annotations.read_only_hint
                    ),
                }
            )
        return {
            "rules": REDTEAM_RULES_CATALOG,
            "total_attacks": summary.redteam_total,
            "caught_attacks": summary.redteam_caught,
            "catch_rate": summary.redteam_catch_rate,
            "cases": detailed,
        }

    @app.get("/api/evaluate")
    def run_evaluation() -> dict[str, Any]:
        policy = active_store.get_policy()
        return evaluate_classifier(policy=policy).model_dump()

    @app.post("/api/evaluate/upload")
    def evaluate_uploaded_logs(payload: UploadTracePayload) -> dict[str, Any]:
        if len(payload.content.encode("utf-8")) > _MAX_UPLOAD_BYTES:
            raise HTTPException(
                status_code=413,
                detail="Uploaded trace file exceeds the 2 MB local processing limit.",
            )
        try:
            return parse_uploaded_traces(payload.content, payload.filename)
        except (ValueError, json.JSONDecodeError) as exc:
            raise HTTPException(status_code=400, detail=f"Could not parse trace file: {exc}") from exc

    # --- Policy ---

    @app.get("/api/policy")
    def get_policy() -> dict[str, Any]:
        return active_store.get_policy().model_dump()

    @app.put("/api/policy")
    def update_policy(policy: DraftPolicy) -> dict[str, Any]:
        saved = active_store.save_policy(policy)
        return saved.model_dump()

    # --- Live Events & SSE Stream ---

    @app.get("/api/events")
    def list_events(limit: int = Query(default=60, ge=1, le=200)) -> list[dict[str, Any]]:
        return [e.model_dump() for e in active_store.list_events(limit=limit)]

    @app.get("/api/stream")
    async def stream_events(request: Request) -> StreamingResponse:
        async def event_generator() -> Any:
            yield "event: ready\ndata: {\"status\":\"connected\"}\n\n"
            sub = active_store.subscribe_events()
            next_event_task: asyncio.Task[Any] | None = None
            try:
                while True:
                    if await request.is_disconnected():
                        break
                    if next_event_task is None:
                        next_event_task = asyncio.create_task(sub.__anext__())
                    done, _ = await asyncio.wait({next_event_task}, timeout=15.0)
                    if done:
                        evt = next_event_task.result()
                        next_event_task = None
                        yield f"event: activity\ndata: {evt.model_dump_json()}\n\n"
                    else:
                        yield ": heartbeat\n\n"
            except (asyncio.CancelledError, StopAsyncIteration):
                pass
            finally:
                if next_event_task is not None and not next_event_task.done():
                    next_event_task.cancel()
                await sub.aclose()

        return StreamingResponse(
            event_generator(),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
        )

    # --- Audit Exports ---

    @app.get("/api/export/markdown", response_model=None)
    def export_markdown(plan_id: str | None = Query(default=None)) -> Response:
        plans = active_store.list_plans()
        plan = next((p for p in plans if p.id == plan_id), plans[0] if (plans and not plan_id) else None)
        actions = active_store.list_actions(plan_id=plan.id if plan else plan_id)
        bench = evaluate_classifier(policy=active_store.get_policy())
        md = render_plan_markdown(plan, actions, benchmark=bench)
        return PlainTextResponse(
            md,
            media_type="text/markdown; charset=utf-8",
            headers={"Content-Disposition": 'attachment; filename="fulla-plan.md"'},
        )

    @app.get("/api/export/html", response_model=None)
    def export_html(plan_id: str | None = Query(default=None)) -> Response:
        plans = active_store.list_plans()
        plan = next((p for p in plans if p.id == plan_id), plans[0] if (plans and not plan_id) else None)
        actions = active_store.list_actions(plan_id=plan.id if plan else plan_id)
        doc = render_plan_html(plan, actions)
        return HTMLResponse(
            doc,
            headers={"Content-Disposition": 'attachment; filename="fulla-audit.html"'},
        )

    # --- Static Frontend SPA ---

    assets_dir = _STATIC_DIR / "assets"
    if assets_dir.exists():
        app.mount("/assets", StaticFiles(directory=str(assets_dir)), name="assets")

    @app.get("/{full_path:path}", response_model=None)
    def serve_spa(full_path: str) -> Response:
        if full_path.startswith("api/"):
            raise HTTPException(status_code=404, detail="API endpoint not found.")
        index_html = _STATIC_DIR / "index.html"
        if index_html.exists():
            candidate = (_STATIC_DIR / full_path).resolve()
            if (
                full_path
                and candidate.is_file()
                and _STATIC_DIR.resolve() in candidate.parents
            ):
                return FileResponse(candidate)
            return FileResponse(index_html)
        return HTMLResponse(
            "<!doctype html><html><body><h1>Fulla API is running</h1>"
            "<p>Build the frontend in <code>web/</code> with <code>npm run build</code> "
            "to serve the interactive review board.</p></body></html>"
        )

    return app
