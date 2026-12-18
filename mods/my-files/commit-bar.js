// The commit row at the foot of the Files and Changes panels: the branch and how far it is from
// its upstream (click to sync: pull, then push), the message, and two icons that write the
// message from the diff and commit everything.
// my-changes keeps an identical copy of this file: change both.
import { div, svg } from "gpui-kit";
import { h_flex, v_flex, InputState, Input } from "gpui-base";
import { exec, shared, setShared, window } from "herdr";

const RULES = "You write git commit messages. Reply with the subject line only: one line, imperative mood, at most 72 characters, no quotes, no trailing full stop, no explanation.";
// The diff goes in on stdin, cut short: a subject line needs the shape of a change, not all of it.
// --safe-mode starts claude without mods, plugins or hooks: with them a run took 6 s (the spend
// mod's ccusage alone took 3), without them under 2. Haiku is the cheapest model there is.
const GENERATE = '[ -n "$(git status --porcelain | head -c 1)" ] || { echo "Nothing to commit" >&2; exit 3; }; { git status --short; git diff HEAD --stat 2>/dev/null; git diff HEAD 2>/dev/null || git diff --cached; } | head -c 20000 | claude -p --safe-mode --model haiku --tools "" --strict-mcp-config --no-session-persistence --system-prompt "$1" "Write the commit message for the changes on stdin."';

export class CommitBar {
  // host: { mod, repo(): { root, on } | null, idle(): boolean, changed(cx) }
  constructor(host) {
    this.host = host; this.message = ""; this.busy = null; this.note = null; this.failed = false; this.typing = false;
    this.input = InputState.new({ placeholder: "Commit message" });
    this.input.on("change", (_e, cx) => {
      this.message = this.input.value();
      const at = this.key();
      if (at && (shared(at) ?? "") !== this.message) setShared(at, this.message);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => this.commit(cx));
    this.input.on("focus", (_e, cx) => { this.typing = true; cx.notify(); });
    this.input.on("blur", (_e, cx) => { this.typing = false; cx.notify(); });
  }

  // The draft belongs to the repository, so both panels show the same one.
  key() {
    const repo = this.host.repo();
    return repo ? `commit-draft:${JSON.stringify([repo.on ?? null, repo.root])}` : null;
  }

  // From a timer or a handler, never from render: takes up a draft typed in the other panel.
  sync(cx) {
    const at = this.key();
    if (at !== this.at) { this.at = at; this.note = null; this.state = null; this.askAt = 0; }
    const draft = at ? String(shared(at) ?? "") : "";
    if (draft !== this.input.value() && !this.typing && !this.busy) { this.message = draft; this.input.set_value(draft); cx.notify(); }
    this.status(cx);
  }

  // The branch, how many files have uncommitted changes (untracked ones included), and the
  // commits to pull and to push, as of the last fetch. Asked again every 5 seconds while the window is in front, and after each job.
  status(cx, now = false) {
    const repo = this.host.repo(), at = this.at;
    if (!repo) { this.state = null; return; }
    if (this.asking || this.busy || (!now && (Date.now() < (this.askAt ?? 0) || (this.state && window()?.active === false)))) return;
    this.asking = true;
    cx.spawn(async cx => {
      let state = null;
      try {
        const r = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v2", "--branch"], { cwd: repo.root, on: repo.on });
        if (r.code === 0) {
          const lines = r.stdout.split("\n"), find = name => lines.find(l => l.startsWith(`# branch.${name} `))?.split(" ").slice(2);
          const head = find("head")?.join(" "), ab = find("ab");
          state = {
            branch: head === "(detached)" ? (find("oid")?.[0] ?? "").slice(0, 7) : head ?? "",
            changes: lines.filter(l => l && !l.startsWith("#")).length,
            ahead: ab ? Number(ab[0]) : null, behind: ab ? -Number(ab[1]) : null,
          };
        }
      } catch {}
      this.asking = false; this.askAt = Date.now() + 5000;
      if (this.at !== at) return;
      const changed = JSON.stringify(state) !== JSON.stringify(this.state);
      this.state = state;
      if (changed) cx.notify();
    });
  }

  set(text) {
    this.message = text; this.input.set_value(text);
    const at = this.key();
    if (at) setShared(at, text);
  }

  // One job at a time; a note above the row says why the last one failed.
  job(name, cx, work) {
    const repo = this.host.repo();
    if (!repo || this.busy) return;
    this.busy = name; this.note = null; this.failed = false;
    const git = async (args, timeout = 30000) => {
      const r = await exec("git", args, { cwd: repo.root, on: repo.on, timeout });
      if (r.code !== 0) throw new Error((r.stderr || r.stdout).trim() || `git ${args[0]} failed`);
      return r.stdout.trim();
    };
    cx.spawn(async cx => {
      try { await work(repo, git); }
      catch (e) { this.failed = true; this.note = String(e?.message ?? e).split("\n").slice(0, 6).join("\n"); }
      finally { this.busy = null; this.host.changed(cx); this.status(cx, true); cx.notify(); }
    });
    cx.notify();
  }

  generate(cx) {
    this.job("generate", cx, async repo => {
      const r = await exec("sh", ["-c", GENERATE, "commit-message", RULES], { cwd: repo.root, on: repo.on, timeout: 120000 });
      const line = r.stdout.split("\n").map(l => l.trim()).find(Boolean);
      if (r.code !== 0 || !line) throw new Error((r.stderr || r.stdout).trim() || "No message came back");
      this.set(line.replace(/^["'`]+|["'`]+$/g, ""));
    });
  }

  commit(cx) {
    const message = this.message.trim();
    if (!message || !this.host.idle()) return;
    this.job("commit", cx, async (_repo, git) => {
      await git(["add", "-A"]);
      await git(["commit", "-m", message]);
      this.set("");
    });
  }

  // Pull as the repository is configured to (rebase or merge), then push. A branch the remote
  // has not seen is published instead.
  remote(cx) {
    this.job("sync", cx, async (repo, git) => {
      const tracked = (await exec("git", ["rev-parse", "--abbrev-ref", "@{u}"], { cwd: repo.root, on: repo.on })).code === 0;
      if (!tracked) { await git(["push", "-u", "origin", "HEAD"], 120000); return; }
      await git(["pull", "--no-edit", "--autostash"], 120000);
      await git(["push"], 120000);
    });
  }

  button(name, icon, enabled, primary, t, act) {
    const mod = this.host.mod, running = this.busy === name;
    return div().id(`commit-bar-${name}`).size(30).flex_none().flex().items_center().justify_center().rounded(8)
      .when(primary && enabled, el => el.bg(t.solid).text_color(t.solid_foreground))
      .when(!primary || !enabled, el => el.border_1().border_color(t.border).text_color(enabled ? t.muted : t.dim))
      .when(enabled, el => el.cursor_pointer().hover(s => primary ? s : s.bg(t.hover).text_color(t.foreground)))
      .on_click((_e, cx) => { if (enabled) act(cx); })
      .child(running ? svg(`mods/${mod}/spinner.svg`).size(14).spin(900) : svg(`mods/${mod}/${icon}.svg`).size(15));
  }

  // As an editor's status bar has it: the branch (starred while anything is uncommitted), then
  // the sync mark with the commits to pull and to push, then the files changed and not yet
  // committed. A branch with no upstream shows only the last.
  origin(t, ready) {
    const mod = this.host.mod, s = this.state, running = this.busy === "sync";
    return h_flex().flex_none().gap(8).items_center().text_size(12).text_color(t.muted)
      .child(h_flex().gap(4).items_center()
        .child(svg(`mods/${mod}/git.svg`).size(13).flex_none())
        .child(div().max_w(110).truncate().child(`${s.branch}${s.changes ? "*" : ""}`)))
      .child(h_flex().id("commit-bar-sync").h(30).px(6).gap(5).items_center().rounded(8)
        .when(ready, el => el.cursor_pointer().hover(st => st.bg(t.hover).text_color(t.foreground)))
        .on_click((_e, cx) => { if (ready) this.remote(cx); })
        .child(running ? svg(`mods/${mod}/spinner.svg`).size(13).flex_none().spin(900) : svg(`mods/${mod}/sync.svg`).size(13).flex_none())
        .child(`${s.behind !== null ? `${s.behind}↓ ${s.ahead}↑ ` : ""}${s.changes}±`));
  }

  render(t) {
    const ready = Boolean(this.host.repo()) && !this.busy;
    return v_flex().flex_none().border_t(1).border_color(t.border)
      .when(Boolean(this.note), el => el.child(div().px(10).pt(8).text_size(11).text_color(this.failed ? t.ansi1 : t.dim).child(this.note)))
      .child(h_flex().p(10).gap(6).items_center()
        .on_key_down((e, cx) => {
          if (e.key === "escape" && this.typing) { this.input.blur(); cx.stop_propagation(); cx.notify(); }
        })
        .when(Boolean(this.state), el => el.child(this.origin(t, ready)))
        .child(div().id("commit-message").flex_1().min_w(60).h(30).px(10).flex().items_center().rounded(8).border_1().border_color(this.typing ? t.accent : t.border).cursor_text()
          .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
          .child(Input.new(this.input).h_full().text_size(12).text_color(t.foreground)))
        .child(this.button("generate", "sparkles", ready, false, t, cx => this.generate(cx)))
        .child(this.button("commit", "commit", ready && Boolean(this.message.trim()) && this.host.idle(), true, t, cx => this.commit(cx))));
  }
}
