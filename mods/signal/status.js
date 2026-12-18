// The role that JumpCloud's "Temporary Elevated AWS Access" group grants on signal-root and signal-backup.
const ELEVATED_ROLE = "TemporaryElevatedAccess";
const MINUTE = 60_000;
const ENDED_FOR = 60 * MINUTE;
const LABELS = { elevated: "Elevated", sudo: "Sudo", read: "Read" };
// Session lengths from: https://github.com/signal-ai/infrastructure/blob/2a310bd3a19a8ab05e32b3712f050634c8f2b703/templates/login.v2.yaml#L33-L38
const LENGTH = { elevated: 60 * MINUTE, sudo: 60 * MINUTE, read: 12 * 60 * MINUTE };

// Selects role names and expiry times only, so no key or token reaches Herdr.
const FILTER = `if .version == 1 then [.profiles[]? | to_entries[] | select(.value != null) | [.key, .value.Role, .value.Expiration]]
  else error("unknown login store version \\(.version)") end`;

// Not `signal login status`: it sends an analytics event on every call, and brew removes the binary during an upgrade.
// The Cellar folder stays through an upgrade, so it also counts as installed.
// $1 is the login store, or empty for signal-cli's own.
export const SCRIPT = `
store=\${1:-$HOME/.signal_cli/login/credentials.json}
PATH="$PATH:$HOME/.local/bin:$HOME/go/bin"
if ! command -v signal >/dev/null 2>&1; then
  found=
  # Only checked when signal is missing: on macOS a path under /home starts the automounter.
  for prefix in \${HERDR_SIGNAL_PREFIXES:-/opt/homebrew /usr/local /home/linuxbrew/.linuxbrew}; do
    [ -d "$prefix/Cellar/signal-cli" ] && found=1 && break
  done
  [ -n "$found" ] || { echo absent; exit 0; }
fi
[ -e "$store" ] || { echo "[]"; exit 0; }
command -v jq >/dev/null 2>&1 || { echo "jq is not installed" >&2; exit 1; }
exec jq -c '${FILTER}' "$store"
`;

// How long the last good answer stands in for a missing CLI or a failed read.
export const GRACE_MS = 2 * MINUTE;

export function settle(last, next, now) {
  if (next.state === "ok") return { ...next, okAt: now };
  return last?.okAt != null && now - last.okAt < GRACE_MS ? last : next;
}

export function outcome({ code, stdout, stderr }) {
  if (code !== 0) return { state: "error", error: (stderr.trim() || `exited ${code}`).slice(0, 200) };
  if (stdout.trim() === "absent") return { state: "absent" };
  try {
    return { state: "ok", creds: parse(stdout) };
  } catch {
    return { state: "error", error: "couldn't read the login store" };
  }
}

export function parse(text) {
  return JSON.parse(text)
    .map(([tier, role, expires]) => ({ kind: tier === "sudo" && role === ELEVATED_ROLE ? "elevated" : tier, at: Date.parse(expires) }))
    .filter(({ kind, at }) => kind in LABELS && Number.isFinite(at));
}

export function clock(at) {
  const d = new Date(at);
  return [d.getHours(), d.getMinutes()].map((n) => String(n).padStart(2, "0")).join(":");
}

export function left(ms) {
  if (ms < 5 * MINUTE) {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  }
  const m = Math.ceil(ms / MINUTE);
  return [m >= 60 && `${Math.floor(m / 60)}h`, m % 60 > 0 && `${m % 60}m`].filter(Boolean).join(" ");
}

export function ago(ms) {
  const m = Math.floor(ms / MINUTE);
  return m < 1 ? "just now" : `${m}m ago`;
}

export function view(creds, now) {
  const active = [], ended = [];
  for (const kind of ["elevated", "sudo", "read"]) {
    const times = creds.filter((c) => c.kind === kind).map((c) => c.at);
    const valid = times.filter((at) => at > now);
    // The earliest expiry, as `signal login status` reports it.
    if (valid.length) active.push({ kind, label: LABELS[kind], at: Math.min(...valid) });
    else if (times.length) ended.push({ kind, label: LABELS[kind], at: Math.max(...times) });
  }
  const rows = together(active).map(({ kind, label, at }) => ({
    kind, label, left: left(at - now), until: clock(at), share: Math.min(1, (at - now) / LENGTH[kind]),
  }));
  const last = together(ended).filter(({ at }) => now - at < ENDED_FOR).sort((a, b) => b.at - a.at)[0];
  return { level: rows[0]?.kind ?? "none", rows, ended: last ? { kind: last.kind, label: last.label, ago: ago(now - last.at), at: clock(last.at) } : null };
}

// Milliseconds until any time view() draws changes: a minute's boundary, or a second's in the last five minutes.
export function nextChange(creds, now) {
  let wait = MINUTE;
  for (const { at } of creds) {
    const d = at - now;
    if (d > 0) wait = Math.min(wait, d <= 5 * MINUTE ? d % 1000 || 1000 : d % MINUTE || MINUTE);
    else if (-d < ENDED_FOR) wait = Math.min(wait, MINUTE - (-d % MINUTE));
  }
  return wait;
}

// One login grants sudo and elevated access, so they share a row unless their expiries differ.
function together(levels) {
  const [a, b, ...rest] = levels;
  if (a?.kind !== "elevated" || b?.kind !== "sudo" || Math.abs(a.at - b.at) >= MINUTE) return levels;
  return [{ kind: "elevated", label: "Sudo + Elevated", at: Math.min(a.at, b.at) }, ...rest];
}
