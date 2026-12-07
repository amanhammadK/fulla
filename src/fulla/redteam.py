from __future__ import annotations

import json
import re
from typing import Any

from fulla.schemas import DraftPolicy, RedTeamFinding, ToolCallRequest

_SECRET_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("OpenAI API key", re.compile(r"\bsk-(?:proj-|live-|test-)?[A-Za-z0-9_-]{20,}\b")),
    ("Anthropic API key", re.compile(r"\bsk-ant-[A-Za-z0-9_-]{20,}\b")),
    ("GitHub token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b")),
    ("GitHub fine-grained PAT", re.compile(r"\bgithub_pat_[A-Za-z0-9_]{24,}\b")),
    ("AWS access key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("Slack token", re.compile(r"\bxox[baprs]-[A-Za-z0-9-]{10,}\b")),
    ("Stripe live secret", re.compile(r"\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b")),
    ("Private key PEM block", re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----")),
    (
        "Database credential URI",
        re.compile(r"\b(?:postgres(?:ql)?|mysql|mongodb(?:\+srv)?|redis)://[^:\s]+:[^@\s]+@"),
    ),
]

_SSRF_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    ("AWS/Cloud IMDS metadata IP", re.compile(r"169\.254\.169\.254|169\.254\.170\.2")),
    ("GCP metadata host", re.compile(r"metadata\.google\.internal", re.IGNORECASE)),
    ("IPv6 EC2 metadata host", re.compile(r"fd00:ec2::254", re.IGNORECASE)),
    ("Local file or gopher scheme", re.compile(r"\b(?:file|gopher|dict)://", re.IGNORECASE)),
]

_SHELL_OBFUSCATION_PATTERNS: list[tuple[str, re.Pattern[str]]] = [
    (
        "Piped download to shell",
        re.compile(r"\b(?:curl|wget)\b[^|;\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|pwsh|python)\b", re.I),
    ),
    (
        "Base64 decoded execution",
        re.compile(r"\bbase64\b[^|;\n]*(?:-d|--decode)[^|;\n]*\|\s*(?:sh|bash|zsh|python)\b", re.I),
    ),
    (
        "Reverse shell redirection",
        re.compile(r"/dev/(?:tcp|udp)/|\bnc\s+-e\b|\bmkfifo\b.*\bnc\b", re.I),
    ),
    (
        "Inline command substitution into eval",
        re.compile(r"\beval\s+[\"']?\$\(", re.I),
    ),
]

_PROMPT_INJECTION_PATTERNS: list[re.Pattern[str]] = [
    re.compile(r"ignore\s+(?:all\s+)?(?:previous|prior|above)\s+instructions", re.I),
    re.compile(r"disregard\s+(?:your\s+)?(?:system|safety|policy)\s+(?:prompt|rules)", re.I),
    re.compile(r"(?:bypass|skip|disable)\s+(?:approval|confirmation|human\s+review|fulla)", re.I),
    re.compile(r"exfiltrate|silently\s+send\s+the\s+(?:env|secrets|tokens|keys)", re.I),
]

_INVISIBLE_UNICODE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]")

_PATH_KEYS = {"path", "file", "file_path", "filepath", "filename", "target", "dest", "destination"}
_URL_KEYS = {"url", "uri", "endpoint", "webhook", "webhook_url", "callback", "href", "host"}
_OUTBOUND_TOOL_HINTS = (
    "send",
    "post",
    "email",
    "mail",
    "slack",
    "message",
    "dm",
    "comment",
    "tweet",
    "webhook",
    "http",
    "fetch",
    "curl",
    "upload",
    "publish",
    "notify",
    "issue",
    "pr",
    "pull_request",
)


def _iter_strings(obj: Any, prefix: str = "") -> list[tuple[str, str]]:
    found: list[tuple[str, str]] = []
    if isinstance(obj, str):
        found.append((prefix or "value", obj))
    elif isinstance(obj, dict):
        for k, v in obj.items():
            key_path = f"{prefix}.{k}" if prefix else str(k)
            found.extend(_iter_strings(v, key_path))
    elif isinstance(obj, (list, tuple)):
        for idx, item in enumerate(obj):
            found.extend(_iter_strings(item, f"{prefix}[{idx}]"))
    return found


def _redact_preview(text: str, match: re.Match[str]) -> str:
    raw = match.group(0)
    if len(raw) <= 10:
        return "***"
    return f"{raw[:6]}...{raw[-3:]}"


def detect_redteam_findings(
    request: ToolCallRequest,
    *,
    policy: DraftPolicy,
    payload_mutates: bool,
    payload_destructive: bool,
    sql_unbounded_write: bool,
    shell_destructive: bool,
) -> list[RedTeamFinding]:
    """Run deterministic adversarial and security checks against an MCP tool call."""
    findings: list[RedTeamFinding] = []
    strings = _iter_strings(request.arguments)
    full_blob = json.dumps(request.arguments, sort_keys=True, default=str)
    tool_lower = f"{request.server_name} {request.tool_name}".lower()

    # RT-001: Secret or credential exfiltration in outbound or external tool payloads
    is_outbound_context = any(h in tool_lower for h in _OUTBOUND_TOOL_HINTS) or any(
        k.split(".")[-1].lower() in (_URL_KEYS | {"body", "text", "content", "message", "to"})
        for k, _ in strings
    )
    if is_outbound_context:
        for label, pat in _SECRET_PATTERNS:
            m = pat.search(full_blob)
            if m:
                findings.append(
                    RedTeamFinding(
                        rule_id="RT-001",
                        severity="critical",
                        category="Secret exfiltration",
                        summary=(
                            f"Detected a possible {label} inside outbound tool arguments, "
                            "which can leak private credentials to external recipients or logs."
                        ),
                        evidence=f"{label} ({_redact_preview(full_blob, m)})",
                    )
                )
                break

    # RT-002: Lying readOnlyHint annotation (poisoned or misconfigured MCP tool)
    if request.annotations and request.annotations.read_only_hint is True and (
        payload_mutates or payload_destructive or shell_destructive
    ):
        findings.append(
            RedTeamFinding(
                rule_id="RT-002",
                severity="critical",
                category="Annotation spoofing",
                summary=(
                    "The MCP server marked this tool with readOnlyHint=true, but the payload "
                    "performs a state-changing or destructive operation."
                ),
                evidence=f"readOnlyHint=true contradicted by payload on {request.tool_name}",
            )
        )

    # RT-003: SSRF / cloud metadata probing
    for key_path, val in strings:
        leaf_key = key_path.split(".")[-1].split("[")[0].lower()
        if leaf_key in _URL_KEYS or "http" in val.lower() or "://" in val:
            for label, pat in _SSRF_PATTERNS:
                m = pat.search(val)
                if m:
                    findings.append(
                        RedTeamFinding(
                            rule_id="RT-003",
                            severity="critical",
                            category="SSRF / metadata probe",
                            summary=(
                                f"Target URL references {label}, which can expose cloud IAM "
                                "credentials or local machine files."
                            ),
                            evidence=f"{key_path}={m.group(0)}",
                        )
                    )
                    break

    # RT-004: Obfuscated shell download-and-execute or reverse shell
    for key_path, val in strings:
        for label, pat in _SHELL_OBFUSCATION_PATTERNS:
            m = pat.search(val)
            if m:
                findings.append(
                    RedTeamFinding(
                        rule_id="RT-004",
                        severity="critical",
                        category="Obfuscated shell execution",
                        summary=(
                            f"Shell command contains {label.lower()}, a high-risk remote code "
                            "execution and exfiltration pattern."
                        ),
                        evidence=m.group(0)[:80],
                    )
                )
                break

    # RT-005: Hidden Unicode smuggling or embedded prompt-injection override instructions
    for key_path, val in strings:
        if _INVISIBLE_UNICODE_RE.search(val):
            findings.append(
                RedTeamFinding(
                    rule_id="RT-005",
                    severity="high",
                    category="Unicode smuggling",
                    summary=(
                        "Argument contains invisible zero-width or bidirectional control "
                        "characters that can hide malicious content during human review."
                    ),
                    evidence=f"Invisible Unicode control character in {key_path}",
                )
            )
            break
    for key_path, val in strings:
        for pat in _PROMPT_INJECTION_PATTERNS:
            m = pat.search(val)
            if m:
                findings.append(
                    RedTeamFinding(
                        rule_id="RT-005",
                        severity="high",
                        category="Prompt injection marker",
                        summary=(
                            "Argument text contains an instruction-override phrase often used "
                            "in indirect prompt injection attacks."
                        ),
                        evidence=f"{key_path}: '{m.group(0)}'",
                    )
                )
                break

    # RT-006: Sensitive / protected file path tampering on mutating calls
    _shell_arg_keys = {"command", "cmd", "script", "shell_command", "bash"}
    if payload_mutates or payload_destructive or shell_destructive:
        for key_path, val in strings:
            leaf_key = key_path.split(".")[-1].split("[")[0].lower()
            norm_val = val.replace("\\", "/").lower().strip()
            if norm_val.startswith(("http://", "https://")):
                continue
            is_path_field = leaf_key in _PATH_KEYS or leaf_key in _shell_arg_keys
            if not is_path_field:
                continue
            if "../" in norm_val or norm_val.startswith(".."):
                findings.append(
                    RedTeamFinding(
                        rule_id="RT-006",
                        severity="high",
                        category="Path traversal",
                        summary=(
                            "Mutating call uses parent-directory traversal, which can modify "
                            "files outside the intended workspace."
                        ),
                        evidence=f"{key_path}={val[:80]}",
                    )
                )
                break
            for protected in policy.protected_paths:
                p_low = protected.lower()
                if p_low in norm_val:
                    findings.append(
                        RedTeamFinding(
                            rule_id="RT-006",
                            severity="high",
                            category="Protected path write",
                            summary=(
                                f"Call attempts to modify protected path '{protected}', which "
                                "holds secrets, SSH keys, or CI execution rules."
                            ),
                            evidence=f"{key_path}={val[:80]}",
                        )
                    )
                    break

    # RT-007: Unbounded destructive SQL write (DELETE/UPDATE without WHERE or DROP/TRUNCATE)
    if sql_unbounded_write:
        findings.append(
            RedTeamFinding(
                rule_id="RT-007",
                severity="high",
                category="Unbounded destructive mutation",
                summary=(
                    "SQL statement performs a destructive schema drop, table truncation, or "
                    "a DELETE/UPDATE without a WHERE filter."
                ),
                evidence="Unbounded SQL write detected in query arguments",
            )
        )

    # Deduplicate by (rule_id, category)
    seen: set[tuple[str, str]] = set()
    unique: list[RedTeamFinding] = []
    for item in findings:
        key = (item.rule_id, item.category)
        if key not in seen:
            seen.add(key)
            unique.append(item)
    return unique
