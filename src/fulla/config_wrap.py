from __future__ import annotations

import json
import shutil
from pathlib import Path
from typing import Any

_SERVER_CONTAINER_KEYS = ("mcpServers", "mcp", "servers")


def _find_server_map(data: dict[str, Any]) -> tuple[str, dict[str, Any]]:
    for key in _SERVER_CONTAINER_KEYS:
        val = data.get(key)
        if isinstance(val, dict):
            return key, val
    raise ValueError(
        "Could not find an 'mcpServers', 'mcp', or 'servers' object inside the config file."
    )


def _is_already_wrapped(entry: dict[str, Any]) -> bool:
    cmd = str(entry.get("command") or "")
    args = entry.get("args") or []
    if Path(cmd).name.lower().startswith("fulla") and len(args) >= 1 and args[0] == "wrap":
        return True
    if isinstance(entry.get("_fulla_original"), dict):
        return True
    return False


def wrap_mcp_config(
    config_path: Path | str,
    *,
    fulla_bin: str = "fulla",
    only_servers: list[str] | None = None,
    dry_run: bool = False,
) -> dict[str, Any]:
    """Wrap stdio MCP servers in a JSON config file with `fulla wrap`.

    Creates a `.fulla.bak` backup before modifying the file. Already-wrapped
    entries and HTTP/SSE entries without a local command are skipped cleanly.
    """
    path = Path(config_path)
    if not path.exists():
        raise FileNotFoundError(f"MCP config file not found: {path}")

    raw_text = path.read_text(encoding="utf-8")
    data = json.loads(raw_text)
    if not isinstance(data, dict):
        raise ValueError("MCP config root must be a JSON object.")

    container_key, servers = _find_server_map(data)
    target_set = set(only_servers) if only_servers else None

    wrapped: list[str] = []
    skipped: list[str] = []

    for name, entry in servers.items():
        if not isinstance(entry, dict):
            skipped.append(name)
            continue
        if target_set is not None and name not in target_set:
            skipped.append(name)
            continue
        if _is_already_wrapped(entry):
            skipped.append(name)
            continue

        # Support standard {"command": "...", "args": [...]} and OpenCode {"command": ["...", ...]}
        orig_cmd = entry.get("command")
        orig_args = entry.get("args")
        if isinstance(orig_cmd, list) and orig_cmd:
            cmd_parts = [str(x) for x in orig_cmd]
            new_entry = dict(entry)
            new_entry["_fulla_original"] = {"command": orig_cmd}
            new_entry["command"] = [fulla_bin, "wrap", "--name", name, "--", *cmd_parts]
            servers[name] = new_entry
            wrapped.append(name)
        elif isinstance(orig_cmd, str) and orig_cmd.strip():
            args_list = [str(x) for x in orig_args] if isinstance(orig_args, list) else []
            new_entry = dict(entry)
            new_entry["_fulla_original"] = {"command": orig_cmd, "args": args_list}
            new_entry["command"] = fulla_bin
            new_entry["args"] = ["wrap", "--name", name, "--", orig_cmd, *args_list]
            servers[name] = new_entry
            wrapped.append(name)
        else:
            skipped.append(name)

    backup_path = path.with_suffix(path.suffix + ".fulla.bak")
    if not dry_run and wrapped:
        if not backup_path.exists():
            shutil.copy2(path, backup_path)
        data[container_key] = servers
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")

    return {
        "config_path": str(path),
        "backup_path": str(backup_path) if backup_path.exists() else None,
        "container_key": container_key,
        "wrapped": wrapped,
        "skipped": skipped,
        "dry_run": dry_run,
    }


def unwrap_mcp_config(config_path: Path | str, *, dry_run: bool = False) -> dict[str, Any]:
    """Restore original MCP server commands wrapped by Fulla."""
    path = Path(config_path)
    if not path.exists():
        raise FileNotFoundError(f"MCP config file not found: {path}")

    data = json.loads(path.read_text(encoding="utf-8"))
    container_key, servers = _find_server_map(data)

    restored: list[str] = []
    untouched: list[str] = []

    for name, entry in servers.items():
        if not isinstance(entry, dict):
            untouched.append(name)
            continue
        orig = entry.get("_fulla_original")
        if isinstance(orig, dict) and "command" in orig:
            cleaned = {k: v for k, v in entry.items() if k != "_fulla_original"}
            cleaned["command"] = orig["command"]
            if "args" in orig:
                cleaned["args"] = orig["args"]
            else:
                cleaned.pop("args", None)
            servers[name] = cleaned
            restored.append(name)
        else:
            untouched.append(name)

    if not dry_run and restored:
        data[container_key] = servers
        path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")

    return {
        "config_path": str(path),
        "restored": restored,
        "untouched": untouched,
        "dry_run": dry_run,
    }
