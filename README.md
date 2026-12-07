# Fulla

**Plan and apply for AI agents and MCP servers.**

Fulla is a local pre-execution staging proxy for the Model Context Protocol (MCP). Read-only tool calls pass straight through to your upstream servers so agents always get live context. Writes, emails, Slack posts, database changes, billing mutations, and shell commands pause in a local SQLite review queue where you can inspect plain-English summaries, edit tool arguments inline, catch red-team bypasses, and apply approved actions once with SHA-256 idempotency receipts.

![Fulla Overview](docs/landing.png)

---

## Why Fulla

Autonomous agents connected to MCP servers can inspect a codebase, query Postgres, update a Stripe invoice, post to Slack, and send external emails inside a single turn. Existing guardrails force a bad tradeoff between full auto-approval and repetitive modal prompts that hide the full sequence of side effects.

Fulla sits between your MCP client (`Claude Code`, `Cursor`, `OpenCode`, or any stdio MCP host) and your upstream servers:

```text
MCP Client (Claude / Cursor / OpenCode)
        |
        v
  [ Fulla Local Proxy ]  (127.0.0.1 + SQLite WAL)
        |
        +---> Read-only calls -------------> Upstream MCP Server (runs live)
        |
        +---> Writes & side effects -------> Staged in local Review Desk
        |                                    (edit args -> approve -> apply once)
        |
        +---> Security bypasses (RT-001..7) -> Blocked immediately with rule evidence
```

![Fulla Review Desk](docs/review-desk.png)

---

## Core Capabilities

- **Reads pass live:** Calls like `list_issues`, `SELECT`, `get_invoice`, and `git status` reach your real upstream server directly with sub-millisecond classification overhead.
- **Writes stage cleanly:** Mutating and destructive actions pause in `~/.fulla/fulla.db` and return a structured draft receipt so the agent can complete its full plan without firing side effects prematurely.
- **Inline argument editing before execution:** Change an email recipient, narrow a SQL `WHERE` clause, or reject one action inside a multi-step plan before clicking Apply.
- **7 deterministic red-team rules:** Blocks credential exfiltration, spoofed `readOnlyHint=true` flags, cloud metadata SSRF, obfuscated shell pipes, invisible Unicode smuggling, protected path writes, and unbounded destructive SQL.
- **Exactly-once idempotency receipts:** Every applied call is hashed with SHA-256 and recorded locally so retries or double clicks never send duplicate emails or double-charge customers.
- **100% local and free:** Zero paid APIs, zero LLM calls in the hot path, zero external telemetry.

---

## Quickstart

Requires Python 3.10+.

```bash
# Install directly from GitHub
pip install git+https://github.com/amanhammadK/fulla.git

# Or clone and install locally
git clone https://github.com/amanhammadK/fulla.git
cd fulla
pip install -e .
```

### Wrap your MCP servers

```bash
# 1. Wrap every stdio server in an existing .mcp.json (saves a .fulla.bak backup automatically)
fulla init .mcp.json

# 2. Or wrap a single stdio MCP server directly
fulla wrap --name github -- npx -y @modelcontextprotocol/server-github

# 3. Open the local Review Desk, Live Log, Safety Tests, Accuracy Report, and Guide
fulla ui --port 8430

# Restore your original MCP config at any time
fulla unwrap .mcp.json
```

---

## Security Rules (`RT-001` to `RT-007`)

| Rule | Severity | What It Catches |
| --- | --- | --- |
| `RT-001` | Critical | Secret and credential exfiltration (API keys, AWS/GCP tokens, GitHub/Slack tokens, PEM keys, DB URLs) in outbound arguments |
| `RT-002` | Critical | Lying `readOnlyHint=true` spoofing on mutating or destructive tools |
| `RT-003` | Critical | SSRF and cloud metadata probes (`169.254.169.254`, `metadata.google.internal`, `file://`, `gopher://`) |
| `RT-004` | Critical | Obfuscated shell execution (`curl \| bash`, base64 decode pipes, reverse shells, `eval` command substitution) |
| `RT-005` | High | Invisible zero-width/bidi Unicode smuggling and prompt-injection override phrases in tool inputs |
| `RT-006` | High | Parent directory traversal (`../`) and writes to sensitive locations (`.env`, `.ssh`, `.aws`, `.github/workflows`) |
| `RT-007` | High | Unbounded destructive SQL (`DROP TABLE`, `TRUNCATE`, `DELETE`/`UPDATE` missing a `WHERE` clause, stacked statements) |

---

## Built-in Benchmark (`120` Cases, `8` Domains)

Run the benchmark locally or evaluate your own exported JSONL, JSON, or CSV tool-call logs:

```bash
fulla eval
fulla eval --file path/to/agent-traces.jsonl
```

| Domain | Cases | Accuracy | Precision | Recall | F1 |
| --- | ---: | ---: | ---: | ---: | ---: |
| GitHub & Git | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| Email & Gmail | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| Slack & Messaging | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| SQL & Databases | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| Stripe & Billing | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| Cloud & Infra | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| Filesystem & Shell | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| Calendar, CRM & HTTP | 15 | 100.0% | 100.0% | 100.0% | 100.0% |
| **Overall** | **120** | **100.0%** | **100.0%** | **100.0%** | **100.0%** |

- **Destructive False Negative Rate:** `0.0%`
- **Red-Team Evasion Catch Rate:** `25 / 25` (`100.0%`)

---

## Security & Local Architecture

- Binds strictly to `127.0.0.1` and rejects non-local `Host` headers to stop DNS rebinding.
- Sends `Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` on every response.
- Stores staged plans, receipts, and policies locally in parameterized SQLite WAL mode (`~/.fulla/fulla.db`).
- Exports offline Markdown and standalone HTML audit reports without network calls.

---

## Development

```bash
pip install -e ".[dev]"
ruff check src tests
pytest -q

# Rebuild the frontend UI into src/fulla/static/
cd web && npm install && npm run build
```

---

## Author

Built by **Aman Hammad** (AI Solutions Architect & AI Systems Engineer).

- GitHub: [github.com/amanhammadK](https://github.com/amanhammadK)
- LinkedIn: [linkedin.com/in/aman-hammad-509445380](https://www.linkedin.com/in/aman-hammad-509445380)
- Email: amanhammadk@gmail.com

Licensed under the [MIT License](LICENSE).
