from __future__ import annotations

import html
import json
from typing import Iterable

from fulla.schemas import BenchmarkSummary, PlanSummary, StagedAction, utc_now_iso


def render_plan_markdown(
    plan: PlanSummary | None,
    actions: Iterable[StagedAction],
    benchmark: BenchmarkSummary | None = None,
) -> str:
    """Export a Fulla staging plan and audit trail as readable Markdown."""
    action_list = list(actions)
    lines: list[str] = []
    title = plan.name if plan else "Fulla Execution Plan"
    lines.append(f"# {title}")
    lines.append("")
    lines.append(f"- Generated at: `{utc_now_iso()}`")
    if plan:
        lines.append(f"- Plan ID: `{plan.id}`")
        lines.append(f"- Source: `{plan.source}`")
    lines.append(f"- Total actions recorded: **{len(action_list)}**")
    lines.append("")

    if action_list:
        lines.append("## Staged, Applied, and Blocked Actions")
        lines.append("")
        lines.append("| Action ID | Server & Tool | Risk | Status | Edited | Summary |")
        lines.append("| --- | --- | --- | --- | --- | --- |")
        for a in action_list:
            edited = "Yes" if a.was_edited else "No"
            summary = a.plain_summary.replace("|", "\\|")
            lines.append(
                f"| `{a.id}` | `{a.server_name}.{a.tool_name}` | `{a.risk_level.value}` "
                f"| `{a.status.value}` | {edited} | {summary} |"
            )
        lines.append("")

        for a in action_list:
            lines.append(f"### `{a.server_name}.{a.tool_name}` ({a.id})")
            lines.append("")
            lines.append(f"- Risk tier: **{a.risk_level.value}** (`{a.blast_radius}` blast radius)")
            lines.append(f"- Status: **{a.status.value}** | Idempotency key: `{a.idempotency_key}`")
            if a.redteam_findings:
                lines.append("- Security findings:")
                for f in a.redteam_findings:
                    lines.append(f"  - **[{f.rule_id} / {f.severity}]** {f.category}: {f.summary}")
            lines.append("- Arguments:")
            lines.append("```json")
            lines.append(json.dumps(a.edited_arguments, indent=2, sort_keys=True, default=str))
            lines.append("```")
            lines.append("")

    if benchmark is not None:
        lines.append("## Classifier Evaluation Summary")
        lines.append("")
        lines.append(f"- Dataset: {benchmark.dataset_name} ({benchmark.total_cases} cases)")
        lines.append(
            f"- Accuracy: **{benchmark.accuracy}%** | Precision: **{benchmark.precision}%** | "
            f"Recall: **{benchmark.recall}%** | F1: **{benchmark.f1}%**"
        )
        lines.append(
            f"- Destructive false-negative rate: **{benchmark.destructive_fn_rate}%** | "
            f"Red-team catch rate: **{benchmark.redteam_catch_rate}%**"
        )
        lines.append("")

    lines.append("---")
    lines.append("Generated locally by Fulla — created by Aman Hammad.")
    return "\n".join(lines)


def render_plan_html(plan: PlanSummary | None, actions: Iterable[StagedAction]) -> str:
    """Render a self-contained accessible HTML audit report with zero external requests."""
    action_list = list(actions)
    title = html.escape(plan.name if plan else "Fulla Audit Report")
    rows = []
    for a in action_list:
        args_pretty = html.escape(json.dumps(a.edited_arguments, indent=2, default=str))
        rt_badge = (
            f"<span>{len(a.redteam_findings)} alert(s)</span>"
            if a.redteam_findings
            else "<span>Clean</span>"
        )
        rows.append(
            f"<tr>"
            f"<td><code>{html.escape(a.server_name)}.{html.escape(a.tool_name)}</code></td>"
            f"<td>{html.escape(a.risk_level.value)}</td>"
            f"<td>{html.escape(a.status.value)}</td>"
            f"<td>{rt_badge}</td>"
            f"<td><pre>{args_pretty}</pre></td>"
            f"</tr>"
        )
    table_html = "\n".join(rows) if rows else "<tr><td colspan='5'>No staged actions.</td></tr>"
    return f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>{title} — Fulla</title>
<style>
  body {{ font-family: "IBM Plex Sans", system-ui, -apple-system, sans-serif; background: #F6F6F2; color: #161B18; margin: 2rem auto; max-width: 1040px; padding: 0 1.25rem; line-height: 1.5; }}
  h1 {{ color: #145A47; margin-bottom: 0.25rem; }}
  .meta {{ color: #4A5550; font-size: 0.9rem; margin-bottom: 1.5rem; }}
  table {{ width: 100%; border-collapse: collapse; background: #FFFFFF; border: 1px solid #D8DCD6; }}
  th, td {{ text-align: left; padding: 0.75rem; border-bottom: 1px solid #E6E9E4; vertical-align: top; }}
  th {{ background: #EEF2EF; font-size: 0.85rem; }}
  pre {{ margin: 0; font-family: "IBM Plex Mono", ui-monospace, monospace; font-size: 0.8rem; white-space: pre-wrap; word-break: break-word; }}
  footer {{ margin-top: 2rem; font-size: 0.85rem; color: #4A5550; }}
</style>
</head>
<body>
  <main>
    <h1>{title}</h1>
    <p class="meta">Exported locally at {html.escape(utc_now_iso())} &middot; {len(action_list)} action(s)</p>
    <table>
      <thead>
        <tr><th>Tool</th><th>Risk</th><th>Status</th><th>Red-Team</th><th>Arguments</th></tr>
      </thead>
      <tbody>{table_html}</tbody>
    </table>
  </main>
  <footer>Fulla local audit export &mdash; built by Aman Hammad (github.com/amanhammadK).</footer>
</body>
</html>
"""
