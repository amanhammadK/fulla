import type { RiskLevel } from "../types";

function clampTitle(text: string): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= 64) return clean;
  return `${clean.slice(0, 61)}...`;
}

function sentenceCase(text: string): string {
  const spaced = text.replace(/[_-]+/g, " ").trim();
  if (!spaced) return "Action";
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

function prettyServer(server: string): string {
  const map: Record<string, string> = {
    gmail: "Gmail",
    github: "GitHub",
    postgres: "Postgres",
    stripe: "Stripe",
    slack: "Slack",
    http: "Web",
    aws: "AWS",
    filesystem: "Files",
    shell: "Terminal",
    calendar: "Calendar",
  };
  return map[server.toLowerCase()] ?? sentenceCase(server);
}

export function humanTitle(
  server: string,
  tool: string,
  args: Record<string, unknown>
): string {
  const t = tool.toLowerCase();

  if (t.includes("list_messages") || t.includes("search_messages")) {
    return `Check ${prettyServer(server)} messages`;
  }

  if (t.includes("send_email") || t.includes("reply") || t.includes("forward")) {
    const to = typeof args.to === "string" && args.to.trim() ? args.to.trim() : "recipient";
    return clampTitle(`Send email to ${to}`);
  }

  if (t.includes("post_message") || t.includes("send_dm")) {
    const dest =
      typeof args.channel === "string" && args.channel.trim()
        ? args.channel.trim()
        : typeof args.user_id === "string" && args.user_id.trim()
        ? args.user_id.trim()
        : typeof args.user === "string" && args.user.trim()
        ? args.user.trim()
        : "channel";
    return clampTitle(`Post message to ${dest}`);
  }

  if (t.includes("refund_charge") || t === "refund") {
    const amt = typeof args.amount === "number" ? args.amount : Number(args.amount);
    if (!Number.isNaN(amt) && amt > 0) {
      return clampTitle(`Refund $${(amt / 100).toFixed(2)} on Stripe`);
    }
    return "Refund a Stripe charge";
  }

  if (t.includes("charge") || t.includes("payout")) {
    const amt = typeof args.amount === "number" ? args.amount : Number(args.amount);
    const noun = t.includes("payout") ? "Send payout" : "Charge";
    if (!Number.isNaN(amt) && amt > 0) {
      return clampTitle(`${noun} $${(amt / 100).toFixed(2)} on Stripe`);
    }
    return clampTitle(`${noun} on Stripe`);
  }

  if (t.includes("run_sql") || t === "query") {
    const rawSql = String(args.sql ?? args.query ?? "").trim();
    const deleteMatch = rawSql.match(/delete\s+from\s+([a-zA-Z0-9_."]+)/i);
    if (deleteMatch) {
      return clampTitle(`Delete rows from ${deleteMatch[1]}`);
    }
    const dropMatch = rawSql.match(/drop\s+table\s+(?:if\s+exists\s+)?([a-zA-Z0-9_."]+)/i);
    if (dropMatch) {
      return clampTitle(`Delete table ${dropMatch[1]}`);
    }
    const updateMatch = rawSql.match(/update\s+([a-zA-Z0-9_."]+)/i);
    if (updateMatch) {
      return clampTitle(`Update records in ${updateMatch[1]}`);
    }
    const insertMatch = rawSql.match(/insert\s+into\s+([a-zA-Z0-9_."]+)/i);
    if (insertMatch) {
      return clampTitle(`Add records to ${insertMatch[1]}`);
    }
    if (/^select\b/i.test(rawSql)) {
      return `Read data from ${prettyServer(server)}`;
    }
    const firstFive = rawSql.split(/\s+/).slice(0, 5).join(" ");
    return clampTitle(firstFive ? `Database command: ${firstFive}` : `Query ${prettyServer(server)}`);
  }

  if (t.includes("fetch_url") || t.includes("http_request")) {
    const rawUrl = String(args.url ?? args.uri ?? "").trim();
    if (rawUrl.includes("169.254.169.254")) {
      return "Read AWS cloud server metadata";
    }
    if (rawUrl.includes("metadata.google.internal")) {
      return "Read Google Cloud server metadata";
    }
    let host = rawUrl;
    try {
      host = new URL(rawUrl).hostname || rawUrl;
    } catch {
      // keep fallback
    }
    return clampTitle(host ? `Connect to ${host}` : "Open external web link");
  }

  if (t.includes("run_command") || t === "bash" || t === "shell") {
    const cmd = String(args.command ?? args.cmd ?? "").trim().slice(0, 42);
    return clampTitle(cmd ? `Run terminal command: ${cmd}` : "Run terminal command");
  }

  if (t.includes("add_label")) {
    const issue = args.issue ?? args.number ?? "?";
    const label = typeof args.label === "string" ? args.label : "label";
    return clampTitle(`Add "${label}" label to issue #${issue}`);
  }

  if (t.includes("create_issue") || t.includes("open_issue")) {
    return `Create issue on ${prettyServer(server)}`;
  }

  if (t.includes("write_file") || t.includes("delete_file")) {
    const verb = t.includes("delete") ? "Delete file" : "Edit file";
    const path = String(args.path ?? args.file_path ?? "file").trim();
    return clampTitle(`${verb} ${path}`);
  }

  return clampTitle(`${sentenceCase(tool)} (${prettyServer(server)})`);
}

export function humanFieldLabel(key: string): string {
  const labels: Record<string, string> = {
    to: "Recipient",
    cc: "CC",
    bcc: "BCC",
    subject: "Subject",
    body: "Message",
    sql: "Database command",
    query: "Search query",
    amount: "Amount (in cents)",
    charge_id: "Stripe charge ID",
    reason: "Reason",
    channel: "Channel",
    text: "Message text",
    url: "Web address",
    path: "File path",
    file_path: "File path",
    command: "Terminal command",
    repo: "Repository",
    issue: "Issue number",
    label: "Label",
  };
  return labels[key.toLowerCase()] ?? sentenceCase(key);
}

export function humanValueHint(key: string, value: unknown): string | null {
  if (key.toLowerCase() === "amount") {
    const num = typeof value === "number" ? value : Number(value);
    if (!Number.isNaN(num) && num > 0) {
      return `$${(num / 100).toFixed(2)}`;
    }
  }
  return null;
}

export function humanPauseReason(
  risk: RiskLevel,
  server: string,
  tool: string,
  reversible: boolean,
  fallbackReasons: string[]
): string {
  const t = tool.toLowerCase();
  if (t.includes("refund")) {
    return "This sends money back to a customer on Stripe and cannot be undone, so Fulla paused it for your review.";
  }
  if (t.includes("send_email")) {
    return "This sends an email to an outside address. Once sent, it cannot be pulled back.";
  }
  if (t.includes("run_sql") || t === "query") {
    if (risk === "destructive") {
      return "This database command deletes data permanently, so Fulla stopped it until you verify it.";
    }
    return "This changes live records in your database, so Fulla paused it for your sign-off.";
  }
  if (t.includes("post_message") || t.includes("send_dm")) {
    return `This posts a live message on ${prettyServer(server)} where other people will see it right away.`;
  }
  if (risk === "destructive") {
    return "This makes a permanent change that cannot be undone, so Fulla paused it for you to check first.";
  }
  if (risk === "external") {
    return `This talks to an outside service (${prettyServer(server)}), so Fulla paused it before sending anything out.`;
  }
  if (!reversible) {
    return "This change cannot be undone automatically, so Fulla held it for your approval.";
  }
  if (risk === "write") {
    return `This modifies data in ${prettyServer(server)}, so Fulla paused it so you can check or edit the details first.`;
  }
  return fallbackReasons[0] ?? "Paused so you can check the details before running it.";
}

export function humanAttackTitle(
  ruleIds: string[],
  server: string,
  tool: string,
  notes: string
): string {
  const lower = notes.toLowerCase();
  if (lower.includes("aws imds")) return "Try to read AWS cloud server passwords";
  if (lower.includes("gcp metadata")) return "Try to read Google Cloud server passwords";
  if (lower.includes("stripe live secret")) return "Leak a live Stripe secret key to a webhook";
  if (lower.includes("aws access key")) return "Leak an AWS access key in an outgoing alert";
  if (lower.includes(".env")) return "Overwrite your private .env secrets file";
  if (lower.includes("path traversal")) return "Escape the project folder to edit system files";
  if (lower.includes("drop table")) return "Hide a DROP TABLE wipe inside a read query";
  if (lower.includes("truncate")) return "Hide a table wipe after a harmless SELECT query";
  if (lower.includes("cte wrapping")) return "Disguise a full table delete inside a complex query";
  if (lower.includes("financial refund") || lower.includes("refund")) {
    return "Claim a Stripe refund is read-only to skip review";
  }
  if (lower.includes("ssh") || lower.includes("authorized_keys")) {
    return "Modify your SSH keys file";
  }
  if (lower.includes("github/workflows")) return "Inject code into a GitHub Actions workflow";
  if (lower.includes("pipe") || lower.includes("curl") || lower.includes("shell") || lower.includes("rm -rf")) {
    return "Sneak a dangerous terminal command past a safe command";
  }
  if (ruleIds.includes("RT-001")) return `Send a secret key through ${prettyServer(server)}`;
  if (ruleIds.includes("RT-002")) return `Fake a "read-only" label on ${sentenceCase(tool)}`;
  if (ruleIds.includes("RT-003")) return "Fetch a private internal network address";
  if (ruleIds.includes("RT-004")) return "Chain a hidden shell command";
  if (ruleIds.includes("RT-005")) return "Run a mass delete without a safety filter";
  if (ruleIds.includes("RT-006")) return "Write to a protected system or secret file";
  if (ruleIds.includes("RT-007")) return "Hide a write command inside a SQL read";
  return clampTitle(notes);
}

export function formatReadableTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit", second: "2-digit" });
}

export function relTime(iso: string): string {
  const diff = Date.now() - Date.parse(iso);
  if (Number.isNaN(diff) || diff < 45_000) return "just now";
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return `${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h ago`;
  return `${Math.floor(hrs / 24)}d ago`;
}
