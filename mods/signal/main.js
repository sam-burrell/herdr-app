import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, hc, home, checking, focused, layout, machines, notify, props, settings, spaces, theme, watchFolder, window } from "herdr";
import { SCRIPT, nextChange, outcome, settle, view } from "./status.js";
import { initProxy, proxyRow } from "./proxy.js";

const POLL_MS = 15_000;
// A watched store needs no poll, only an occasional look at whether signal-cli is still installed.
const INSTALL_MS = 5 * 60_000;

const find = (node, id) => (node?.id === id ? node : (node?.children ?? []).map((c) => find(c, id)).find(Boolean));
const sidebarWidth = () => find(layout(), "sidebar")?.size?.px ?? Infinity;

// The machine of the focused terminal ("vps/t7"), else of the shown space. Null is this computer.
function focusedHost() {
  const terminal = focused()?.terminal;
  if (terminal) return machines().find((m) => m.name && terminal.startsWith(`${m.name}/`))?.name ?? null;
  return spaces().find((s) => s.active)?.machine ?? null;
}

export default class SignalAccess extends View {
  init(_props, cx) {
    this.store = props()?.store ?? "";
    this.hosts = new Map(); // host -> { busy, next, shown }
    this.drawn = "";
    this.seen = "";
    this.wake = () => {};
    // Without a working watch, this computer is polled like the others.
    this.watching = false;
    if (props()?.proxy) initProxy(this, cx);
    if (checking()) return;
    cx.spawn((cx) => this.watch(cx));
    cx.spawn((cx) => this.loop(cx));
  }

  host(name) {
    if (!this.hosts.has(name)) this.hosts.set(name, { busy: false, next: 0, shown: null });
    return this.hosts.get(name);
  }

  async watch(cx) {
    const file = this.store || `${home()}/.signal_cli/login/credentials.json`;
    const folder = file.replace(/\/[^/]+$/, "");
    for (;;) {
      try {
        const changed = await watchFolder(folder);
        this.watching = true;
        // signal-cli also touches a marker file in this folder on every sudo AWS call.
        if (!changed.some((p) => p === folder || p === file)) continue;
        this.host(null).next = 0;
        this.wake();
      } catch {
        this.watching = false;
        await cx.sleep(POLL_MS);
      }
    }
  }

  // Wakes only to read a machine that is due, or when the drawn text would change.
  async loop(cx) {
    for (;;) {
      const name = focusedHost();
      const host = this.host(name);
      const now = Date.now();
      const polled = name !== null || !this.watching;
      if (!host.busy && now >= host.next && (name === null || window()?.active)) {
        host.busy = true;
        host.next = now + (polled ? POLL_MS : INSTALL_MS);
        cx.spawn(async (cx) => {
          host.shown = settle(host.shown, await this.read(name), Date.now());
          host.busy = false;
          this.wake();
          this.redraw(cx);
        });
      }
      this.redraw(cx);
      const creds = host.shown?.creds ?? [];
      const wait = Math.min(nextChange(creds, now) + 20, Math.max(0, host.next - now) + 20);
      await new Promise((resolve) => {
        this.wake = resolve;
        cx.sleep(wait).then(resolve);
      });
    }
  }

  async read(on) {
    try {
      return outcome(await exec("sh", ["-c", SCRIPT, "sh", this.store], { on, timeout: 10_000 }));
    } catch (e) {
      const error = String(e?.message ?? e);
      // A machine without sh (Windows) has no signal-cli to ask about.
      return /cannot run sh\b/.test(error) ? { state: "absent" } : { state: "error", error: error.slice(0, 200) };
    }
  }

  // `signal logout` steps down one tier: sudo to read, or read to logged out.
  logout(name, cx) {
    if (this.leaving) return;
    this.leaving = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        // The same extra PATH as the status script: a connected machine's may lack these.
        const r = await exec("sh", ["-c", 'PATH="$PATH:$HOME/.local/bin:$HOME/go/bin:/opt/homebrew/bin:/usr/local/bin"; exec signal logout'], { on: name, timeout: 30_000 });
        if (r.code !== 0) notify({ title: "signal logout failed", body: (r.stderr.trim() || `exited ${r.code}`).slice(-200), level: "error" });
      } catch (e) {
        notify({ title: "signal logout failed", body: String(e?.message ?? e).slice(0, 200), level: "error" });
      }
      this.leaving = false;
      this.host(name).next = 0;
      this.wake();
      cx.notify();
    });
  }

  // `signal login` signs in through the browser. It runs in a core terminal with no
  // Herdr labels, so no tab or pane shows it; `hc read <address>` still prints its screen.
  login(name, cx, tier = "") {
    if (this.entering) return;
    const command = tier ? `signal login ${tier}` : "signal login";
    this.entering = command;
    cx.notify();
    cx.spawn(async (cx) => {
      let address = null;
      try {
        const line = 'PATH="$PATH:$HOME/.local/bin:$HOME/go/bin:/opt/homebrew/bin:/usr/local/bin"; exec signal login' + (tier ? ` ${tier}` : "");
        const started = await hc(["run", "--bg", "--json", "--no-parent", ...(name ? ["--on", name] : []), "--", "sh", "-c", line]);
        address = JSON.parse(started.stdout).address;
        let done = null;
        // Ten minutes for the browser; after that it is left running, unwatched.
        for (let i = 0; i < 10 && !done?.ended; i++) done = JSON.parse((await hc(["wait", address, "--json", "--timeout", "60"])).stdout);
        if (done?.ended && done.exit_code === 0) await hc(["rm", address, "--json"]);
        else if (done?.ended) {
          const tail = (await hc(["read", address, "--lines", "6"])).stdout.trim().slice(-300);
          notify({ title: `${command} failed (hc read ${address})`, body: tail || `exited ${done.exit_code}`, level: "error" });
        } else notify({ title: `${command} is still waiting`, body: `hc read ${address} shows it; hc kill ${address} ends it.` });
      } catch (e) {
        notify({ title: `${command} failed`, body: String(e?.message ?? e).slice(0, 200), level: "error" });
      }
      this.entering = false;
      this.host(name).next = 0;
      this.wake();
      cx.notify();
    });
  }

  redraw(cx) {
    const name = focusedHost();
    const { state, error, creds } = this.host(name).shown ?? {};
    const next = JSON.stringify([name, state, error, creds && view(creds, Date.now())]);
    if (next === this.drawn) return;
    this.drawn = next;
    cx.notify();
  }

  // With props.proxy, the proxy switches sit in a row above the access panel.
  render() {
    const access = this.renderAccess();
    if (!this.proxy) return access;
    const t = theme();
    const rail = sidebarWidth() < 160;
    return v_flex().id("signal").size_full().bg(t.chrome)
      .child(div().flex_none().w_full().h(rail ? 16 : 30).child(proxyRow(this, t, rail)))
      .child(div().flex_none().w_full().h(rail ? 46 : 32).child(access));
  }

  renderAccess() {
    // A switch of terminal, machine or window focus is seen here first.
    const seen = JSON.stringify([focusedHost(), window()?.active]);
    if (seen !== this.seen) {
      this.seen = seen;
      this.wake();
    }
    const t = theme();
    const name = focusedHost();
    const { state, error, creds } = this.hosts.get(name)?.shown ?? { state: "reading" };
    const v = view(creds ?? [], Date.now());
    const tones = { elevated: t.ansi1, sudo: t.ansi5, read: t.muted, none: t.dim };
    const white = settings().dark ? "#ffffff" : t.foreground;
    // In a status bar (props.bar) the sidebar's width says nothing about this block.
    const bar = props()?.bar === true;
    // Only a block inside the sidebar folds with it.
    const inSidebar = !!find(find(layout(), "sidebar"), "signal");
    const width = bar && !inSidebar ? Infinity : sidebarWidth();
    const idle = { ok: "Logged out", error: "Status unavailable", reading: "Reading..." }[state];
    const tip = [
      name ?? "This computer",
      state === "absent" && "signal-cli is not installed",
      error,
      ...v.rows.map((r) => `${r.label} expires in ${r.left}, at ${r.until}`),
      v.ended && `${v.ended.label} ended at ${v.ended.at}`,
      !v.rows.length && state === "ok" && "Logged out",
    ].filter(Boolean).join(" · ");

    const panel = h_flex().id("signal-access").size_full().bg(t.chrome).items_center().tooltip(tip);
    if (bar && width >= 160) return statusBar(panel, v, { inSidebar, narrow: width < 300, t, tones, idle, state, white, leaving: this.leaving, logout: (cx) => this.logout(name, cx), entering: this.entering, login: (cx, tier) => this.login(name, cx, tier) });
    if (width < 160) {
      return panel.justify_center().child(v_flex().items_center().gap(5)
        .child(svg("mods/signal/mark.svg").size(16).text_color(white))
        .when(state !== "absent", (el) => el.child(div().w(16).h(2).rounded(1).bg(tones[v.level]))));
    }
    const logo = svg("mods/signal/signal-ai-logo.svg").flex_none().w(63).h(14).text_color(white);
    if (state === "absent") return panel.px(16).child(logo);
    return panel.px(16).gap(16).child(logo)
      .child(bars(v, { t, tones, idle, wide: width >= 300 }).flex_1().min_w(0).text_size(11));
  }
}

// A column per level: its name and time over a 2 px bar that drains as the session runs down.
function bars(v, { t, tones, idle, wide }) {
  const short = (label) => (wide ? label : label.replace("Sudo + ", ""));
  const bar = (share, fill) => div().flex_none().w_full().h(2).rounded(1).bg(t.border).overflow_hidden()
    .when(share > 0, (el) => el.child(div().h_full().w(`${Math.max(2, Math.round(share * 100))}%`).rounded(1).bg(fill)));
  const col = (label, figure, share, fill, strong) => v_flex().flex_1().min_w(0).gap(4)
    .child(h_flex().gap(6).items_center().whitespace_nowrap()
      .child(div().min_w(0).truncate().text_color(strong ? t.foreground : t.muted).when(strong, (el) => el.font_semibold()).child(label))
      .child(div().flex_1())
      .child(div().flex_none().text_color(strong ? t.foreground : t.muted).child(figure)))
    .child(bar(share, fill));
  const cols = v.rows.map((r, i) => col(short(r.label), r.left, r.share, tones[r.kind], i === 0));
  if (v.ended && cols.length < 2) cols.unshift(col(short(v.ended.label), v.ended.ago, 0, t.dim, false));
  if (!cols.length) cols.push(col(idle, "", 0, t.dim, false));
  return h_flex().gap(12).items_center().children(cols);
}

// In a status bar: drawn like the usage-limits groups beside it. The mark, one 44 x 6 px
// bar for the highest level, then every level as text joined by a dim dot.
function statusBar(panel, v, { inSidebar, narrow, t, tones, idle, state, white, leaving, logout, entering, login }) {
  // In the sidebar: from the left, the button at the right edge, no line of its own.
  const row = panel.px(inSidebar ? 16 : 12).gap(8).overflow_hidden().text_size(11.8).text_color(t.muted)
    .when(!inSidebar, (el) => el.justify_end().border_t(1).border_color(t.border))
    .child(svg("mods/signal/mark.svg").flex_none().size(14).text_color(white));
  if (state === "absent") return row;
  const first = v.rows[0];
  const share = first?.share ?? 0;
  const short = (label) => (narrow ? label.replace("Sudo + ", "") : label);
  // While sudo is active, read is left to the tooltip.
  const rows = v.level === "read" ? v.rows : v.rows.filter((r) => r.kind !== "read");
  const parts = rows.map((r) => div().whitespace_nowrap().text_color(t.foreground).child(`${short(r.label)} ${r.left}`));
  if (v.ended && parts.length < 2) parts.unshift(div().whitespace_nowrap().text_color(t.dim).child(`${short(v.ended.label)} ${v.ended.ago}`));
  if (!parts.length) parts.push(div().whitespace_nowrap().text_color(t.dim).child(idle));
  const joined = parts.flatMap((p, i) => (i ? [div().text_color(t.dim).child("·"), p] : [p]));
  // A narrow sidebar has no room for the bar beside two levels and a button.
  const showBar = !(narrow && parts.length > 1);
  return row
    .when(showBar, (el) => el.child(div().relative().w(44).h(6).rounded(3).bg(t.raised).flex_none()
      .when(share > 0, (el) => el.child(div().absolute().left(0).top(0).h(6).rounded(3).w(Math.max(2, Math.round(44 * share))).bg(tones[first.kind])))))
    .child(h_flex().gap(6).items_center().overflow_hidden().when(inSidebar, (el) => el.flex_1().min_w(0)).when(!inSidebar, (el) => el.flex_none()).children(joined))
    .when(v.rows.length > 0, (el) => el.child(div().id("signal-logout").size(24).rounded(5).flex().flex_none().items_center().justify_center()
      .tooltip(leaving ? "Logging out…" : v.level === "read" ? "Log out (signal logout)" : "Drop sudo, keep read (signal logout)")
      .when(!leaving, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => logout(cx)))
      .child(svg("mods/signal/icon-logout.svg").size(14).text_color(leaving ? t.dim : t.muted))))
    .when(state === "ok" && (v.level === "none" || v.level === "read"), (el) => el.child(button("signal-sudo", "sudo",
      entering ? `Running ${entering}… finish in the browser` : "Sudo for an hour (signal login sudo)", !entering, (cx) => login(cx, "sudo"), t)))
    .when(v.rows.length === 0 && state === "ok", (el) => el.child(button("signal-login", "login",
      entering ? `Running ${entering}… finish in the browser` : "Log in (signal login)", !entering, (cx) => login(cx), t)));
}

function button(id, icon, tip, enabled, onClick, t) {
  return div().id(id).size(24).rounded(5).flex().flex_none().items_center().justify_center().tooltip(tip)
    .when(enabled, (b) => b.cursor_pointer().hover((s) => s.bg(t.hover)).on_click((_e, cx) => onClick(cx)))
    .child(svg(`mods/signal/icon-${icon}.svg`).size(14).text_color(enabled ? t.muted : t.dim));
}
