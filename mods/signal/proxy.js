// The proxy row of the Signal mod (props.proxy): two switches for signal-cli's port-forwards: `signal proxy` and `signal proxy sudo`.
// Each runs on this computer in a named core terminal with no Herdr labels, so no tab or
// pane shows it. `hc read signal-proxy` (or signal-proxy-sudo) prints its screen.
import { div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { checking, hc, notify, window } from "herdr";

const POLL_MS = 15_000;
const PATH_LINE = 'PATH="$PATH:$HOME/.local/bin:$HOME/go/bin:/opt/homebrew/bin:/usr/local/bin"; exec ';
const PROXIES = [
  { id: "read", name: "signal-proxy", label: "Proxy", command: "signal proxy", tone: "accent" },
  { id: "sudo", name: "signal-proxy-sudo", label: "Proxy sudo", command: "signal proxy sudo", tone: "ansi5" },
];

const json = (r) => { try { return JSON.parse(r.stdout); } catch { return null; } };

// A proxy that ended by itself (a port in use, expired credentials) says why, once.
async function look(p) {
  const info = json(await hc(["get", p.name, "--json"]));
  if (info?.state === "live") return info.address;
  if (info?.state === "finished") {
    if (info.reason !== "killed") {
      const tail = (await hc(["read", p.name, "--lines", "6"])).stdout.trim().slice(-300);
      notify({ title: `${p.command} stopped`, body: tail || `exited ${info.exit_code}`, level: "error" });
    }
    await hc(["rm", p.name, "--json"]);
  }
  return null;
}

// `view` is the mod's View: its proxy state lives on view.proxy.
export function initProxy(view, cx) {
  view.proxy = { live: {}, busy: {} }; // id -> terminal address while running; id -> start or stop in flight
  if (checking()) return;
  refresh(view, cx);
  cx.timer.every(POLL_MS, (cx) => { if (window()?.visible !== false) refresh(view, cx); });
}

function refresh(view, cx) {
  const s = view.proxy;
  cx.spawn(async (cx) => {
    for (const p of PROXIES) {
      if (s.busy[p.id]) continue;
      try { s.live[p.id] = await look(p); } catch { /* keep the last answer */ }
    }
    cx.notify();
  });
}

function toggle(view, p, cx) {
  const s = view.proxy;
  if (s.busy[p.id]) return;
  s.busy[p.id] = true;
  cx.notify();
  cx.spawn(async (cx) => {
    try {
      if (s.live[p.id]) {
        await hc(["kill", p.name, "--json"]);
        await hc(["rm", p.name, "--json"]);
        s.live[p.id] = null;
      } else {
        const r = await hc(["run", "--bg", "--json", "--no-parent", "--name", p.name, "--", "sh", "-c", PATH_LINE + p.command]);
        const started = json(r);
        if (!started?.address) throw new Error((r.stderr || r.stdout).trim().slice(0, 200) || "hc could not start it");
        s.live[p.id] = started.address;
        cx.notify();
        // It checks its ports and credentials first: an early exit is reported here.
        await cx.sleep(3000);
        s.live[p.id] = await look(p);
      }
    } catch (e) {
      notify({ title: `${p.command} failed`, body: String(e?.message ?? e).slice(0, 200), level: "error" });
    }
    s.busy[p.id] = false;
    cx.notify();
  });
}

// The row itself; on the folded rail, the two status dots.
export function proxyRow(view, t, rail) {
  const s = view.proxy;
  const root = h_flex().id("signal-proxy").size_full().bg(t.chrome).items_center().text_size(11.8).text_color(t.muted);
  const dot = (p) => div().flex_none().size(6).rounded(3).bg(s.live[p.id] ? t[p.tone] : t.raised)
    .when(s.busy[p.id], (el) => el.opacity(0.5));
  if (rail) return root.justify_center().gap(5).children(PROXIES.map(dot));
  return root.px(12).gap(6).children(PROXIES.map((p) => {
    const on = !!s.live[p.id];
    const busy = !!s.busy[p.id];
    const tip = busy ? `${on ? "Stopping" : "Starting"} ${p.command}…`
      : on ? `${p.command} is running (${s.live[p.id]}). Click to stop.` : `Start ${p.command}`;
    return h_flex().id(`proxy-${p.id}`).flex_1().min_w(0).h(22).px(8).gap(7).items_center().rounded(5).tooltip(tip)
      .when(on, (el) => el.bg(t.raised))
      .when(!busy, (el) => el.cursor_pointer().hover((st) => st.bg(t.hover)).on_click((_e, cx) => toggle(view, p, cx)))
      .child(dot(p))
      .child(div().min_w(0).truncate().text_color(on ? t.foreground : t.muted).child(p.label))
      .child(div().flex_1())
      .child(div().flex_none().text_size(10.5).text_color(t.dim).child(busy ? "…" : on ? "on" : "off"));
  }));
}
