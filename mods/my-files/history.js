// A tig-like history for the Files and Changes panels: the log, and beneath it the commit that
// was clicked. my-changes keeps an identical copy of this file: change both.
import { div, svg } from "gpui-kit";
import { v_flex, h_flex, Scrollbar, v_virtual_list } from "gpui-base";
import { exec, settings } from "herdr";

// The history, as tig draws it: one row per commit with its date, author, graph, refs and
// subject. Lines git adds only to carry the graph between commits have no commit of their own.
const LOG = 200;
async function commits(root, on) {
  const r = await exec("git", ["--no-optional-locks", "log", "--graph", `-n${LOG}`, "--date=format:%Y-%m-%d %H:%M", "--pretty=format:%x01%h%x01%ad%x01%an%x01%D%x01%s"], { cwd: root, on });
  if (r.code !== 0) return [];
  return r.stdout.split("\n").map(line => {
    const [graph, hash, date, author, refs, subject] = line.split("\x01");
    return { graph: graph.replace(/\*/g, "●").replace(/\|/g, "│"), hash, date, author, subject,
      refs: refs ? refs.split(", ").map(ref => ref.replace("HEAD -> ", "")).filter(ref => ref !== "HEAD") : [] };
  });
}

export class History {
  // host: { mod, repo(): { root, on } | null }
  constructor(host) { this.host = host; this.log = []; this.open = true; this.commit = null; this.patch = null; }

  // Called from the panel's own refresh, so a new commit shows when the panel hears of it.
  async load() {
    const repo = this.host.repo(), at = repo ? JSON.stringify([repo.on ?? null, repo.root]) : null;
    if (at !== this.at) { this.at = at; this.log = []; this.commit = null; this.patch = null; }
    if (!repo) return;
    const log = await commits(repo.root, repo.on).catch(() => null);
    if (log && this.at === at) this.log = log;
  }

  // As in tig: a commit opens beneath the log, inside the history, and the files stay as they were.
  showCommit(hash, cx) {
    this.patch = null; this.commit = this.commit === hash ? null : hash;
    const repo = this.host.repo();
    if (!repo) return;
    if (this.commit) cx.spawn(async cx => {
      let lines;
      try {
        const r = await exec("git", ["--no-optional-locks", "show", "--stat", "--patch", "--no-color", "--no-ext-diff", hash], { cwd: repo.root, on: repo.on });
        lines = r.code === 0 ? r.stdout.replace(/\n$/, "").split("\n") : [r.stderr.trim() || "Cannot show this commit"];
      } catch { lines = ["Cannot show this commit"]; }
      if (this.commit !== hash || this.host.repo()?.root !== repo.root) return;
      const more = lines.length - 5000;
      // Text draws a tab as nothing: pad each to the next 4-column stop.
      this.patch = lines.slice(0, 5000).map(line => line.replace(/[^\t]*\t/g, s => s.slice(0, -1).padEnd(s.length - 1 - (s.length - 1) % 4 + 4)).slice(0, 2000));
      if (more > 0) this.patch.push(`… ${more} more lines`);
      // Everything before the first file is the commit itself: its header, message and stat.
      this.patchHead = this.patch.findIndex(line => line.startsWith("diff --git"));
      cx.notify();
    });
    cx.notify();
  }

  // tig's colours: the commit line yellow, file headers bold, hunks magenta, added green, removed red.
  patchRow(line, i, t) {
    const head = this.patchHead < 0 || i < this.patchHead;
    const colour = head ? (line.startsWith("commit ") ? t.ansi3 : /^(Author|Date|Merge):/.test(line) ? t.ansi6 : /\|\s+(\d+|Bin)/.test(line) ? t.muted : t.foreground)
      : line.startsWith("@@") ? t.ansi5 : line.startsWith("diff --git") ? t.ansi3
      : /^(\+\+\+|---|index|new file|deleted file|similarity|rename|old mode|new mode|Binary) /.test(line) ? t.dim
      : line[0] === "+" ? t.ansi2 : line[0] === "-" ? t.ansi1 : t.foreground;
    return div().w_full().h(18).flex_none().px(8).truncate().text_color(colour)
      .when(!head && line.startsWith("diff --git"), el => el.font_semibold())
      .child(line || " ");
  }

  render(t) {
    const mono = settings().font_family ?? "JetBrains Mono";
    const split = Boolean(this.commit), patch = this.patch ?? [];
    return v_flex().flex_none().border_t(1).border_color(t.border)
      .child(h_flex().id("history-head").h(28).flex_none().px(14).gap(6).items_center().cursor_pointer().text_size(12).text_color(t.muted)
        .on_click((_e, cx) => { this.open = !this.open; cx.notify(); })
        .child(svg(`mods/${this.host.mod}/chevron-${this.open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim))
        .child(div().font_medium().child("History")))
      .when(this.open, el => el.child(v_flex().id("history").h(split ? 130 : 260).overflow_y_scrollbar().px(6).pb(6).font_family(mono).text_size(11.5)
        .children(this.log.map((row, i) => row.hash === undefined
          ? h_flex().h(20).flex_none().px(8).gap(10).child(div().w(232).flex_none()).child(div().flex_none().text_color(t.ansi5).child(row.graph))
          : h_flex().id(`history-commit-${i}`).h(20).flex_none().px(8).gap(10).items_center().rounded(5).cursor_pointer()
            .when(this.commit === row.hash, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
            .on_click((_e, cx) => this.showCommit(row.hash, cx))
            .child(div().w(112).flex_none().truncate().text_color(t.ansi4).child(row.date))
            .child(div().w(110).flex_none().truncate().text_color(t.ansi2).child(row.author))
            .child(div().flex_none().text_color(t.ansi5).child(row.graph))
            .children(row.refs.map(ref => div().flex_none().text_color(ref.startsWith("tag: ") ? t.ansi5 : ref.includes("/") ? t.ansi1 : t.ansi3).child(`[${ref.replace("tag: ", "")}]`)))
            .child(div().flex_1().min_w(0).truncate().child(row.subject))))
        .when(!this.log.length, el => el.child(div().p(8).text_color(t.dim).child("No commits yet")))))
      .when(this.open && split, el => el
        .child(h_flex().h(24).flex_none().px(14).gap(8).items_center().border_t(1).border_color(t.border).bg(t.raised).text_size(11).text_color(t.muted)
          .child(div().flex_1().min_w(0).truncate().font_family(mono).child(`commit ${this.commit}`))
          .child(div().id("history-close").px(4).cursor_pointer().hover(s => s.text_color(t.foreground)).on_click((_e, cx) => { this.commit = null; this.patch = null; cx.notify(); }).child("✕")))
        .child(div().h(340).flex_none().relative().font_family(mono).text_size(11.5)
          .when(!this.patch, el => el.child(div().p(8).text_color(t.dim).child("Loading commit…")))
          .when(Boolean(this.patch), el => el
            .child(v_virtual_list("history-patch", patch.length, 18, i => String(i),
              range => patch.slice(range.start, range.end).map((line, n) => this.patchRow(line, range.start + n, t))).size_full())
            .child(Scrollbar.vertical("history-patch").viewport_from_layout().absolute().inset_0()))));
  }
}
