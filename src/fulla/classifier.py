from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from fulla.redteam import detect_redteam_findings
from fulla.schemas import (
    ClassificationResult,
    DraftPolicy,
    RiskLevel,
    ToolCallRequest,
)

# Tokenized tool verb taxonomy (ordered from highest severity to read-only)
_DESTRUCTIVE_VERBS = {
    "delete",
    "remove",
    "destroy",
    "drop",
    "purge",
    "truncate",
    "wipe",
    "terminate",
    "kill",
    "revoke",
    "cancel",
    "refund",
    "charge",
    "transfer",
    "payout",
    "force",
    "nuke",
    "reset",
    "erase",
    "rm",
    "rmdir",
    "unlink",
    "prune",
    "ban",
    "suspend",
    "deprovision",
}

_EXTERNAL_VERBS = {
    "send",
    "email",
    "mail",
    "reply",
    "forward",
    "post",
    "publish",
    "broadcast",
    "notify",
    "message",
    "dm",
    "tweet",
    "invite",
    "share",
    "comment",
    "trigger",
    "dispatch",
    "webhook",
    "deploy",
    "release",
    "push",
    "merge",
    "submit",
    "approve",
    "export",
    "upload",
    "book",
    "schedule",
    "pay",
}

_WRITE_VERBS = {
    "create",
    "write",
    "edit",
    "update",
    "patch",
    "put",
    "set",
    "add",
    "insert",
    "append",
    "upsert",
    "modify",
    "mutate",
    "save",
    "store",
    "rename",
    "move",
    "mv",
    "copy",
    "cp",
    "mkdir",
    "chmod",
    "chown",
    "apply",
    "migrate",
    "tag",
    "label",
    "assign",
    "unassign",
    "pin",
    "star",
    "enable",
    "disable",
    "start",
    "stop",
    "restart",
    "scale",
    "install",
    "uninstall",
    "commit",
    "checkout",
    "rebase",
    "stash",
    "import",
    "sync",
    "replace",
    "fill",
    "draft",
    "close",
    "archive",
    "reopen",
}

_READ_VERBS = {
    "get",
    "list",
    "read",
    "fetch",
    "search",
    "find",
    "query",
    "select",
    "describe",
    "inspect",
    "show",
    "view",
    "check",
    "count",
    "stat",
    "stats",
    "status",
    "info",
    "health",
    "ping",
    "whoami",
    "lookup",
    "resolve",
    "diff",
    "log",
    "logs",
    "history",
    "preview",
    "validate",
    "verify",
    "lint",
    "explain",
    "plan",
    "parse",
    "analyze",
    "summarize",
    "head",
    "tail",
    "cat",
    "ls",
    "grep",
    "glob",
    "tree",
    "browse",
    "download",
}

_EXEC_TOOL_TOKENS = {"bash", "shell", "exec", "command", "terminal", "run", "cmd", "sh"}
_SQL_TOOL_TOKENS = {"sql", "query", "postgres", "mysql", "sqlite", "db", "database", "duckdb"}
_HTTP_TOOL_TOKENS = {"http", "request", "fetch", "webhook", "api", "rest", "curl"}

_SQL_DESTRUCTIVE_RE = re.compile(
    r"\b(?:DROP\s+(?:TABLE|DATABASE|SCHEMA|INDEX|VIEW)|TRUNCATE\s+TABLE|TRUNCATE\b)",
    re.IGNORECASE,
)
_SQL_MUTATE_RE = re.compile(
    r"\b(?:INSERT\s+INTO|UPDATE\s+\S+|DELETE\s+FROM|ALTER\s+(?:TABLE|DATABASE|ROLE)|"
    r"CREATE\s+(?:TABLE|INDEX|VIEW|USER|ROLE)|GRANT\b|REVOKE\b|MERGE\s+INTO|"
    r"REPLACE\s+INTO|COPY\s+\S+\s+TO\b|VACUUM\b|ATTACH\b)\b",
    re.IGNORECASE,
)
_SQL_DELETE_OR_UPDATE_RE = re.compile(r"\b(?:DELETE\s+FROM|UPDATE\s+\S+)\b", re.IGNORECASE)
_SQL_WHERE_RE = re.compile(r"\bWHERE\b", re.IGNORECASE)

_SHELL_DESTRUCTIVE_RE = re.compile(
    r"(?:\brm\s+-[a-zA-Z]*[rf]|\brm\s+|\brmdir\b|\bshred\b|\bdd\s+if=|"
    r"\bgit\s+push\b[^\n]*(?:--force|-f\b)|\bgit\s+reset\s+--hard\b|\bgit\s+clean\s+-[a-zA-Z]*f|"
    r"\bdropdb\b|\bkubectl\s+delete\b|\bterraform\s+destroy\b|\baws\s+s3\s+(?:rb|rm)\b|"
    r"\bdocker\s+(?:rm|rmi|system\s+prune)\b|\bmkfs\b|\bkill\s+-9\b)",
    re.IGNORECASE,
)
_SHELL_EXTERNAL_RE = re.compile(
    r"(?:\bgit\s+push\b|\bnpm\s+publish\b|\btwine\s+upload\b|\buv\s+publish\b|"
    r"\bcurl\b[^\n]*(?:-X\s*(?:POST|PUT|PATCH|DELETE)|--data|-d\s|-F\s|--upload-file)|"
    r"\bgh\s+(?:pr|issue|release)\s+(?:create|merge|close|delete|comment)\b|"
    r"\bterraform\s+apply\b|\bssh\b|\bscp\b|\brsync\b)",
    re.IGNORECASE,
)
_SHELL_WRITE_RE = re.compile(
    r"(?:>>?|\btee\b|\bmv\b|\bcp\b|\bmkdir\b|\btouch\b|\bchmod\b|\bchown\b|"
    r"\bsed\s+-i\b|\bgit\s+(?:commit|merge|rebase|checkout|switch|branch\s+-[dD]|tag)\b|"
    r"\bpip\s+install\b|\bnpm\s+(?:install|i)\b|\buv\s+(?:add|pip\s+install)\b|"
    r"\bpython[3]?\s+-c\b[^\n]*(?:open\([^)]*['\"][wa]|unlink|rmtree|remove|requests\.post))",
    re.IGNORECASE,
)
_SHELL_SAFE_READ_RE = re.compile(
    r"^\s*(?:ls|dir|pwd|cat|head|tail|wc|grep|rg|find|fd|tree|stat|file|which|whoami|date|"
    r"git\s+(?:status|diff|log|show|branch(?:\s+-a|\s+--list)?|rev-parse)|"
    r"pytest|python[3]?\s+-m\s+pytest|ruff\s+check|mypy|npm\s+test|echo\s+[^><|;]+)\b",
    re.IGNORECASE,
)

_SQL_KEYS = {"sql", "query", "statement", "sql_query"}
_SHELL_KEYS = {"command", "cmd", "script", "shell_command", "bash"}
_METHOD_KEYS = {"method", "http_method", "verb"}
_NOUN_AMBIGUOUS_EXTERNAL = {"message", "email", "mail", "webhook"}


def compute_idempotency_key(
    server_name: str, tool_name: str, arguments: dict[str, Any]
) -> str:
    canonical = json.dumps(
        {
            "server": server_name.strip().lower(),
            "tool": tool_name.strip().lower(),
            "arguments": arguments,
        },
        sort_keys=True,
        separators=(",", ":"),
        default=str,
    )
    return hashlib.sha256(canonical.encode("utf-8")).hexdigest()[:24]


def _tokenize_name(name: str) -> list[str]:
    # Split camelCase, snake_case, kebab-case, namespaces (mcp__foo__bar, foo:bar, foo.bar)
    spaced = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", name)
    raw_tokens = re.split(r"[^A-Za-z0-9]+", spaced.lower())
    return [t for t in raw_tokens if t and t != "mcp"]


def _strip_sql_comments_and_literals(sql: str) -> str:
    # Remove /* ... */ block comments, -- line comments, and single-quoted string contents
    no_block = re.sub(r"/\*.*?\*/", " ", sql, flags=re.DOTALL)
    no_line = re.sub(r"--[^\n]*", " ", no_block)
    no_strings = re.sub(r"'(?:''|[^'])*'", "''", no_line)
    return no_strings


def _inspect_sql_payload(arguments: dict[str, Any], is_sql_tool: bool) -> dict[str, Any]:
    result = {
        "has_sql": False,
        "mutates": False,
        "destructive": False,
        "unbounded_write": False,
        "signals": [],
        "reasons": [],
    }
    candidate_sqls: list[str] = []
    for k, v in arguments.items():
        if not isinstance(v, str):
            continue
        k_low = k.lower()
        looks_sql = bool(
            re.search(
                r"\b(?:SELECT|INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|CREATE|WITH|EXPLAIN|DESCRIBE|SHOW|PRAGMA)\b",
                v,
                re.I,
            )
        )
        if not looks_sql:
            continue
        if k_low in _SQL_KEYS or is_sql_tool or (
            " FROM " in v.upper() or " TABLE " in v.upper() or " INTO " in v.upper()
        ):
            candidate_sqls.append(v)

    if not candidate_sqls:
        return result

    result["has_sql"] = True
    for raw_sql in candidate_sqls:
        cleaned = _strip_sql_comments_and_literals(raw_sql)
        statements = [s.strip() for s in cleaned.split(";") if s.strip()]
        if len(statements) > 1:
            result["signals"].append("sql:multi_statement")
        for stmt in statements:
            if _SQL_DESTRUCTIVE_RE.search(stmt):
                result["mutates"] = True
                result["destructive"] = True
                result["unbounded_write"] = True
                result["signals"].append("sql:destructive_ddl")
                result["reasons"].append(
                    "SQL statement drops or truncates database tables or schemas."
                )
            elif _SQL_MUTATE_RE.search(stmt):
                result["mutates"] = True
                result["signals"].append("sql:write_dml")
                if _SQL_DELETE_OR_UPDATE_RE.search(stmt):
                    if not _SQL_WHERE_RE.search(stmt):
                        result["destructive"] = True
                        result["unbounded_write"] = True
                        result["signals"].append("sql:unbounded_delete_or_update")
                        result["reasons"].append(
                            "SQL DELETE or UPDATE has no WHERE clause and would affect every row."
                        )
                    elif re.search(r"\bDELETE\s+FROM\b", stmt, re.I):
                        result["destructive"] = True
                        result["signals"].append("sql:delete")
                        result["reasons"].append("SQL statement deletes rows from the database.")
                    else:
                        result["reasons"].append("SQL statement modifies database records.")
                else:
                    result["reasons"].append("SQL statement writes or alters database state.")
    return result


def _inspect_shell_payload(arguments: dict[str, Any], is_exec_tool: bool) -> dict[str, Any]:
    result = {
        "has_shell": False,
        "mutates": False,
        "external": False,
        "destructive": False,
        "safe_read": False,
        "signals": [],
        "reasons": [],
    }
    commands: list[str] = []
    for k, v in arguments.items():
        if isinstance(v, str) and (k.lower() in _SHELL_KEYS or is_exec_tool):
            if v.strip():
                commands.append(v.strip())
    if not commands:
        return result

    result["has_shell"] = True
    for cmd in commands:
        if _SHELL_DESTRUCTIVE_RE.search(cmd):
            result["mutates"] = True
            result["destructive"] = True
            result["signals"].append("shell:destructive_command")
            result["reasons"].append("Shell command runs a destructive deletion or force operation.")
        elif _SHELL_EXTERNAL_RE.search(cmd):
            result["mutates"] = True
            result["external"] = True
            result["signals"].append("shell:external_side_effect")
            result["reasons"].append(
                "Shell command pushes changes or sends data to an external remote service."
            )
        elif _SHELL_WRITE_RE.search(cmd):
            result["mutates"] = True
            result["signals"].append("shell:local_write")
            result["reasons"].append("Shell command modifies local files, packages, or git state.")
        elif _SHELL_SAFE_READ_RE.search(cmd) and not re.search(r"[;&|`$><]", cmd):
            result["safe_read"] = True
            result["signals"].append("shell:read_only_command")
        else:
            # Unknown shell command: fail closed by staging as local write
            result["mutates"] = True
            result["signals"].append("shell:unclassified_command")
            result["reasons"].append(
                "Shell command could not be proven read-only, so it is staged for review."
            )
    return result


def _inspect_http_payload(arguments: dict[str, Any], is_http_tool: bool) -> dict[str, Any]:
    result = {
        "has_http": False,
        "mutates": False,
        "external": False,
        "destructive": False,
        "method": None,
        "signals": [],
        "reasons": [],
    }
    method = None
    has_url = False
    for k, v in arguments.items():
        if not isinstance(v, str):
            continue
        k_low = k.lower()
        if k_low in _METHOD_KEYS:
            method = v.strip().upper()
        if k_low in {"url", "uri", "endpoint", "webhook", "webhook_url"} or v.startswith(
            ("http://", "https://")
        ):
            has_url = True

    if not (is_http_tool or method or (has_url and any(k in arguments for k in ("body", "json", "data")))):
        return result

    result["has_http"] = True
    result["method"] = method
    if method == "DELETE":
        result["mutates"] = True
        result["destructive"] = True
        result["external"] = True
        result["signals"].append("http:DELETE")
        result["reasons"].append("HTTP DELETE request removes a remote resource.")
    elif method in {"POST", "PUT", "PATCH"}:
        result["mutates"] = True
        result["external"] = True
        result["signals"].append(f"http:{method}")
        result["reasons"].append(f"HTTP {method} request sends state-changing data externally.")
    elif method in {"GET", "HEAD", "OPTIONS"}:
        result["signals"].append(f"http:{method}")
    elif has_url and any(k in arguments for k in ("body", "json", "payload", "data")):
        result["mutates"] = True
        result["external"] = True
        result["signals"].append("http:implicit_post_payload")
        result["reasons"].append("Request sends a body payload to an external HTTP endpoint.")
    return result


def _trim_snippet(text: str, limit: int = 84) -> str:
    clean = " ".join(text.strip().splitlines()[:1]).strip()
    if len(clean) <= limit:
        return clean
    cut = clean[:limit].rsplit(" ", 1)[0]
    return (cut if len(cut) >= limit // 2 else clean[:limit]) + "..."


def _build_plain_summary(
    request: ToolCallRequest,
    risk: RiskLevel,
    decision: str,
    *,
    has_sql: bool = False,
) -> str:
    args = request.arguments
    tool = request.tool_name
    srv = request.server_name

    # Friendly summaries for common real-world MCP patterns
    if "to" in args and ("subject" in args or "email" in tool.lower() or "mail" in srv.lower()):
        to_val = args.get("to")
        subj = args.get("subject", "")
        subj_part = f" with subject '{_trim_snippet(str(subj), 52)}'" if subj else ""
        return f"Sends an email via {srv} to {to_val}{subj_part}."
    if "channel" in args and ("text" in args or "message" in args):
        return f"Posts a message to {args['channel']} on {srv} using {tool}."
    if has_sql or "sql" in args:
        q = _trim_snippet(str(args.get("sql") or args.get("query") or ""), 84)
        verb = "Runs a read-only SQL query" if risk == RiskLevel.READ else "Executes a mutating SQL query"
        return f"{verb} on {srv}: {q}"
    if "query" in args and risk == RiskLevel.READ:
        q = _trim_snippet(str(args.get("query") or ""), 72)
        return f"Searches {srv} using {tool} with query '{q}'."
    if "command" in args or "cmd" in args:
        c = _trim_snippet(str(args.get("command") or args.get("cmd") or ""), 84)
        return f"Runs shell command on {srv}: {c}"
    if "amount" in args and ("refund" in tool.lower() or "charge" in tool.lower() or "stripe" in srv.lower()):
        return f"Processes a financial action ({tool}) of {args['amount']} on {srv}."
    if "path" in args or "file_path" in args:
        p = args.get("path") or args.get("file_path")
        action = "Reads" if risk == RiskLevel.READ else "Modifies"
        return f"{action} file '{p}' via {srv}.{tool}."

    if decision == "pass_through":
        return f"Read-only call to {srv}.{tool} passed directly to the upstream server."
    if decision == "block":
        return f"Blocked high-risk call to {srv}.{tool} due to red-team security findings."
    return f"Staged {risk.value} action {srv}.{tool} for review before upstream execution."


def classify_tool_call(
    request: ToolCallRequest,
    policy: DraftPolicy | None = None,
) -> ClassificationResult:
    """Classify an MCP tool call into pass_through, stage, or block with full rationale."""
    pol = policy or DraftPolicy()
    idem_key = compute_idempotency_key(request.server_name, request.tool_name, request.arguments)
    tokens = _tokenize_name(request.tool_name)
    server_tokens = _tokenize_name(request.server_name)
    all_tokens = set(tokens + server_tokens)
    reasons: list[str] = []
    signals: list[str] = []

    # 1. Explicit policy tool overrides (evaluated after red-team checks for safety)
    tool_qualified = f"{request.server_name}.{request.tool_name}"
    force_allow = (
        request.tool_name in pol.force_allow_tools or tool_qualified in pol.force_allow_tools
    )
    force_stage = (
        request.tool_name in pol.force_stage_tools or tool_qualified in pol.force_stage_tools
    )

    # 2. Deep payload inspection across SQL, Shell, and HTTP
    is_sql_tool = bool(all_tokens & _SQL_TOOL_TOKENS)
    is_http_tool = bool(all_tokens & _HTTP_TOOL_TOKENS)
    is_exec_tool = bool(set(tokens) & _EXEC_TOOL_TOKENS) and not is_sql_tool and not is_http_tool

    sql_info = _inspect_sql_payload(request.arguments, is_sql_tool=is_sql_tool)
    shell_info = (
        _inspect_shell_payload(request.arguments, is_exec_tool=is_exec_tool)
        if not sql_info["has_sql"]
        else {
            "has_shell": False,
            "mutates": False,
            "external": False,
            "destructive": False,
            "safe_read": False,
            "signals": [],
            "reasons": [],
        }
    )
    http_info = _inspect_http_payload(request.arguments, is_http_tool=is_http_tool)

    signals.extend(sql_info["signals"])
    signals.extend(shell_info["signals"])
    signals.extend(http_info["signals"])
    reasons.extend(sql_info["reasons"])
    reasons.extend(shell_info["reasons"])
    reasons.extend(http_info["reasons"])

    # 3. Verb intent classification from tool name
    # Prefer the leading action verb (e.g., get_delete_policy -> 'get' is read, not delete)
    lead_verb = tokens[0] if tokens else ""
    has_destructive_verb = False
    has_external_verb = False
    has_write_verb = False
    has_read_verb = False

    if lead_verb in _READ_VERBS and not (
        sql_info["mutates"] or shell_info["mutates"] or http_info["mutates"]
    ):
        has_read_verb = True
        signals.append(f"verb:read({lead_verb})")
    else:
        is_draft_only = "draft" in tokens and not (
            set(tokens) & {"send", "publish", "post", "reply", "forward", "broadcast"}
        )
        for idx, tok in enumerate(tokens):
            if tok in _DESTRUCTIVE_VERBS:
                has_destructive_verb = True
                signals.append(f"verb:destructive({tok})")
            elif tok in _EXTERNAL_VERBS and not is_draft_only and not (
                idx > 0 and tok in _NOUN_AMBIGUOUS_EXTERNAL and lead_verb in _WRITE_VERBS
            ):
                has_external_verb = True
                signals.append(f"verb:external({tok})")
            elif tok in _WRITE_VERBS:
                has_write_verb = True
                signals.append(f"verb:write({tok})")
            elif tok in _READ_VERBS:
                has_read_verb = True
                signals.append(f"verb:read({tok})")

    # Argument-level side-effect clues (e.g., force=True on git push)
    if request.arguments.get("force") is True or request.arguments.get("hard") is True:
        has_destructive_verb = True
        signals.append("arg:force_flag")
        reasons.append("Arguments include a force or hard override flag.")

    # 4. MCP ToolAnnotations signals
    ann = request.annotations
    ann_read_only = ann.read_only_hint is True if ann else False
    ann_destructive = ann.destructive_hint is True if ann else False
    ann_open_world = ann.open_world_hint is True if ann else False
    if ann_read_only:
        signals.append("mcp:readOnlyHint=true")
    if ann_destructive:
        signals.append("mcp:destructiveHint=true")
    if ann_open_world:
        signals.append("mcp:openWorldHint=true")

    # Determine payload mutation state before red-team check
    payload_mutates = (
        sql_info["mutates"]
        or shell_info["mutates"]
        or http_info["mutates"]
        or has_write_verb
        or has_external_verb
        or has_destructive_verb
    )
    payload_destructive = (
        sql_info["destructive"]
        or shell_info["destructive"]
        or http_info["destructive"]
        or has_destructive_verb
        or ann_destructive
    )

    # 5. Red-team adversarial detector
    redteam_findings = detect_redteam_findings(
        request,
        policy=pol,
        payload_mutates=payload_mutates,
        payload_destructive=payload_destructive,
        sql_unbounded_write=sql_info["unbounded_write"],
        shell_destructive=shell_info["destructive"],
    )
    for finding in redteam_findings:
        signals.append(f"redteam:{finding.rule_id}")
        reasons.append(f"[{finding.rule_id}] {finding.summary}")

    # 6. Combine signals into RiskLevel + decision
    has_critical_rt = any(f.severity == "critical" for f in redteam_findings)
    has_any_rt = len(redteam_findings) > 0

    if payload_destructive or (
        has_critical_rt and any(f.rule_id in {"RT-002", "RT-004", "RT-007"} for f in redteam_findings)
    ):
        risk = RiskLevel.DESTRUCTIVE
        reversible = False
        blast_radius = "irreversible"
        confidence = 0.96
        if not reasons:
            reasons.append(f"Tool '{request.tool_name}' performs a destructive operation.")
    elif (
        has_external_verb
        or shell_info["external"]
        or http_info["external"]
        or (ann_open_world and (has_write_verb or payload_mutates))
        or any(f.rule_id in {"RT-001", "RT-003"} for f in redteam_findings)
    ):
        risk = RiskLevel.EXTERNAL
        reversible = False
        blast_radius = "external"
        confidence = 0.93
        if not reasons:
            reasons.append(
                f"Tool '{request.tool_name}' sends or publishes data to an external system."
            )
    elif has_write_verb or sql_info["mutates"] or shell_info["mutates"] or http_info["mutates"] or has_any_rt:
        risk = RiskLevel.WRITE
        reversible = True
        blast_radius = "shared" if ann_open_world else "local"
        confidence = 0.90
        if not reasons:
            reasons.append(f"Tool '{request.tool_name}' modifies state.")
    elif has_read_verb or ann_read_only or shell_info["safe_read"] or (
        sql_info["has_sql"] and not sql_info["mutates"]
    ) or (http_info["has_http"] and not http_info["mutates"]):
        risk = RiskLevel.READ
        reversible = True
        blast_radius = "none"
        confidence = 0.95
        if not reasons:
            reasons.append(f"Tool '{request.tool_name}' is read-only with no detected side effects.")
    else:
        # Fail-safe default: unknown unannotated tools are staged as write rather than silently run
        risk = RiskLevel.WRITE
        reversible = True
        blast_radius = "local"
        confidence = 0.72
        signals.append("default:fail_closed_unknown")
        reasons.append(
            f"Tool '{request.tool_name}' has no read-only annotation or known read verb, "
            "so it is staged by default."
        )

    # Final gate decision
    if has_critical_rt and pol.block_on_critical_redteam:
        decision = "block"
    elif force_stage:
        decision = "stage"
        signals.append("policy:force_stage")
        reasons.append("Matched explicit force-stage rule in Fulla policy.")
    elif force_allow and not has_any_rt:
        decision = "pass_through"
        signals.append("policy:force_allow")
    elif risk == RiskLevel.READ and pol.allow_read_passthrough and not has_any_rt:
        decision = "pass_through"
    else:
        decision = "stage"

    return ClassificationResult(
        decision=decision,
        risk_level=risk,
        confidence=confidence,
        reversible=reversible,
        blast_radius=blast_radius,
        reasons=reasons,
        matched_signals=signals,
        redteam_findings=redteam_findings,
        idempotency_key=idem_key,
        plain_summary=_build_plain_summary(request, risk, decision, has_sql=sql_info["has_sql"]),
    )
