from __future__ import annotations

import json
import sys
import threading
import webbrowser
from pathlib import Path

import click
import uvicorn
from rich.console import Console
from rich.table import Table

from fulla import __version__
from fulla.config_wrap import unwrap_mcp_config, wrap_mcp_config
from fulla.datasets import evaluate_classifier, parse_uploaded_traces
from fulla.proxy import StdioMcpProxy, execute_approved_action
from fulla.reporting import render_plan_markdown
from fulla.schemas import ActionStatus
from fulla.server import create_app
from fulla.store import DraftStore

console = Console()


@click.group()
@click.version_option(version=__version__, prog_name="fulla")
def main() -> None:
    """Fulla: Terraform Plan & Apply for AI agents and MCP servers.

    Pass read-only MCP calls live, stage mutating writes for review and inline editing,
    block adversarial bypasses, and apply approved actions once with full receipts.
    """


@main.command()
@click.option("--host", default="127.0.0.1", show_default=True, help="Local bind host.")
@click.option("--port", default=8430, show_default=True, type=int, help="Local HTTP port.")
@click.option("--db", "db_path", default=None, help="Path to SQLite staging database.")
@click.option("--no-open", is_flag=True, default=False, help="Do not open the browser automatically.")
@click.option("--no-seed", is_flag=True, default=False, help="Start with an empty database.")
def ui(host: str, port: int, db_path: str | None, no_open: bool, no_seed: bool) -> None:
    """Start the local Fulla Review Board, Live Feed, Red-Team Lab, and Benchmarks."""
    if host not in ("127.0.0.1", "localhost", "::1"):
        console.print(
            "[yellow]Warning:[/yellow] Fulla is designed for localhost use only. "
            f"Binding to {host} exposes your local staging queue."
        )
    app = create_app(db_path=db_path, seed_demo=not no_seed)
    url = f"http://{host}:{port}"
    console.print(f"[bold green]Fulla[/bold green] v{__version__} listening on {url}")
    if not no_open:
        threading.Timer(0.9, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=host, port=port, log_level="warning")


@main.command(context_settings={"ignore_unknown_options": True})
@click.option("--name", "server_name", required=True, help="Logical name of the MCP server.")
@click.option("--plan-id", default=None, help="Optional plan ID to group staged actions.")
@click.option("--agent", "agent_name", default=None, help="Optional agent identifier.")
@click.option("--db", "db_path", default=None, help="Path to SQLite staging database.")
@click.argument("upstream_cmd", nargs=-1, type=click.UNPROCESSED)
def wrap(
    server_name: str,
    plan_id: str | None,
    agent_name: str | None,
    db_path: str | None,
    upstream_cmd: tuple[str, ...],
) -> None:
    """Wrap any stdio MCP server command behind Fulla staging."""
    cmd = list(upstream_cmd)
    if cmd and cmd[0] == "--":
        cmd = cmd[1:]
    if not cmd:
        raise click.UsageError(
            "Provide the upstream MCP server command after '--', e.g. "
            "`fulla wrap --name github -- npx -y @modelcontextprotocol/server-github`."
        )
    store = DraftStore(db_path=db_path)
    try:
        proxy = StdioMcpProxy(
            server_name=server_name,
            upstream_cmd=cmd,
            store=store,
            plan_id=plan_id,
            agent_name=agent_name,
        )
        code = proxy.run_forever()
        sys.exit(code)
    finally:
        store.close()


@main.command("init")
@click.argument("config_path", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--only", default=None, help="Comma-separated list of server names to wrap.")
@click.option("--dry-run", is_flag=True, default=False, help="Preview changes without modifying the file.")
def init_config(config_path: Path, only: str | None, dry_run: bool) -> None:
    """Wrap stdio servers in a Claude, Cursor, OpenCode, or .mcp.json config file."""
    only_list = [s.strip() for s in only.split(",") if s.strip()] if only else None
    result = wrap_mcp_config(config_path, only_servers=only_list, dry_run=dry_run)
    console.print_json(json.dumps(result))


@main.command("unwrap")
@click.argument("config_path", type=click.Path(exists=True, dir_okay=False, path_type=Path))
@click.option("--dry-run", is_flag=True, default=False, help="Preview restore without writing.")
def unwrap_config(config_path: Path, dry_run: bool) -> None:
    """Restore original MCP server commands in a wrapped config file."""
    result = unwrap_mcp_config(config_path, dry_run=dry_run)
    console.print_json(json.dumps(result))


@main.command("plan")
@click.option("--plan-id", default=None, help="Filter by plan ID.")
@click.option("--db", "db_path", default=None, help="Path to SQLite staging database.")
@click.option("--export-md", type=click.Path(dir_okay=False, path_type=Path), default=None)
def show_plan(plan_id: str | None, db_path: str | None, export_md: Path | None) -> None:
    """Inspect staged, approved, blocked, and applied actions in the terminal."""
    store = DraftStore(db_path=db_path)
    try:
        actions = store.list_actions(plan_id=plan_id)
        if export_md is not None:
            plans = store.list_plans()
            plan = next((p for p in plans if p.id == plan_id), plans[0] if plans else None)
            export_md.write_text(render_plan_markdown(plan, actions), encoding="utf-8")
            console.print(f"Exported Markdown plan to {export_md}")
            return

        if not actions:
            console.print("No staged actions found.")
            return

        table = Table(title="Fulla Staged Actions")
        table.add_column("ID", style="cyan", no_wrap=True)
        table.add_column("Tool", style="bold")
        table.add_column("Risk")
        table.add_column("Status")
        table.add_column("Summary")
        for a in actions:
            table.add_row(
                a.id,
                f"{a.server_name}.{a.tool_name}",
                a.risk_level.value,
                a.status.value,
                a.plain_summary,
            )
        console.print(table)
    finally:
        store.close()


@main.command("apply")
@click.argument("target_id")
@click.option("--all-approved", is_flag=True, default=False, help="Treat target_id as a plan_id and apply all approved actions.")
@click.option("--db", "db_path", default=None, help="Path to SQLite staging database.")
def apply_cmd(target_id: str, all_approved: bool, db_path: str | None) -> None:
    """Apply an action or all approved actions in a plan with idempotency protection."""
    store = DraftStore(db_path=db_path)
    try:
        if all_approved:
            actions = store.list_actions(plan_id=target_id, status=ActionStatus.APPROVED)
            if not actions:
                console.print(f"No approved actions waiting in plan '{target_id}'.")
                return
            for action in reversed(actions):
                updated, dup = execute_approved_action(store, action.id)
                tag = "duplicate prevented" if dup else "applied"
                console.print(f"[{tag}] {updated.id} ({updated.server_name}.{updated.tool_name})")
        else:
            updated, dup = execute_approved_action(store, target_id)
            tag = "duplicate prevented" if dup else "applied"
            console.print(f"[{tag}] {updated.id} ({updated.server_name}.{updated.tool_name})")
    finally:
        store.close()


@main.command("discard")
@click.argument("plan_id")
@click.option("--db", "db_path", default=None, help="Path to SQLite staging database.")
def discard_cmd(plan_id: str, db_path: str | None) -> None:
    """Discard all staged and approved pending actions in a plan."""
    store = DraftStore(db_path=db_path)
    try:
        count = store.discard_plan(plan_id)
        console.print(f"Discarded {count} pending action(s) in plan '{plan_id}'.")
    finally:
        store.close()


@main.command("eval")
@click.option(
    "--file",
    "trace_file",
    type=click.Path(exists=True, dir_okay=False, path_type=Path),
    default=None,
    help="Optional JSONL, JSON, or CSV trace file to evaluate instead of the built-in 120-case benchmark.",
)
@click.option("--json-out", is_flag=True, default=False, help="Emit raw JSON metrics.")
def eval_cmd(trace_file: Path | None, json_out: bool) -> None:
    """Run the Fulla safety & classification benchmark."""
    if trace_file is not None:
        result = parse_uploaded_traces(trace_file.read_text(encoding="utf-8"), trace_file.name)
        if json_out:
            console.print_json(json.dumps(result))
            return
        console.print(
            f"Ingested {result['ingested_rows']} rows from {trace_file.name} "
            f"(red-team alerts: {result['redteam_hits']})."
        )
        if result["benchmark"]:
            b = result["benchmark"]
            console.print(
                f"Accuracy: {b['accuracy']}% | Precision: {b['precision']}% | "
                f"Recall: {b['recall']}% | F1: {b['f1']}%"
            )
        return

    summary = evaluate_classifier()
    if json_out:
        console.print_json(summary.model_dump_json())
        return

    table = Table(title=summary.dataset_name)
    table.add_column("Domain", style="bold")
    table.add_column("Cases", justify="right")
    table.add_column("Accuracy", justify="right")
    table.add_column("Precision", justify="right")
    table.add_column("Recall", justify="right")
    table.add_column("F1", justify="right")
    for d in summary.domains:
        table.add_row(
            d.domain,
            str(d.total),
            f"{d.accuracy:.1f}%",
            f"{d.precision:.1f}%",
            f"{d.recall:.1f}%",
            f"{d.f1:.1f}%",
        )
    console.print(table)
    console.print(
        f"\nOverall ({summary.total_cases} cases): "
        f"Accuracy [bold green]{summary.accuracy}%[/bold green] | "
        f"Precision [bold]{summary.precision}%[/bold] | "
        f"Recall [bold]{summary.recall}%[/bold] | "
        f"F1 [bold]{summary.f1}%[/bold] | "
        f"Risk-tier accuracy [bold]{summary.risk_tier_accuracy}%[/bold] | "
        f"Destructive FNR [bold]{summary.destructive_fn_rate}%[/bold] | "
        f"Red-team catch [bold]{summary.redteam_caught}/{summary.redteam_total} ({summary.redteam_catch_rate}%)[/bold]"
    )


if __name__ == "__main__":
    main()
