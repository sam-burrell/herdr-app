// A lazy file browser for the focused pane's folder, with bounded read-only previews.
// A copy of Herdr's files mod that reads as an editor's explorer does: each file has an icon
// and a colour for what it is, a changed file's name takes the colour of its change, and a
// folder with changes inside it takes theirs and a dot.
import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Editor, EditorState, InputState, Input } from "gpui-base";
import { CommitBar } from "./commit-bar.js";
import { History } from "./history.js";
import { spaces, panes, focused, exec, readTextFile, watchFolder, theme, settings, window, props, openOverlay, closeOverlay, notify } from "herdr";

// The panels share data in one VM, but their host tasks belong to separate copies.
const scans = globalThis[Symbol.for("herdr.repoStatus.v2")] ??= new Map();

async function repoStatus(root, on, { after, visiting, urgent, allowInactive }, cx, current) {
  const repo = JSON.stringify([on, root]), now = Date.now();
  for (const [key, scan] of scans) {
    if (scan.pollAt <= now || (!scan.pollAt && scan.task.is_done())) scans.delete(key);
  }
  while (current()) {
    let scan = scans.get(repo);
    const pending = scan && !scan.pollAt && !scan.task.is_done();
    const reusable = scan?.status?.code === 0 && Date.now() < scan.pollAt
      && (scan.started >= after || (!urgent && Date.now() < scan.watchAt));
    if (!reusable && (!pending || (visiting && scan.started !== undefined && scan.started < after))) {
      if (!allowInactive && window()?.active === false) return null;
      const next = {};
      next.task = cx.spawn(async cx => {
        await cx.sleep(25); // Let both listeners for a watch batch join before starting Git.
        if (!allowInactive && window()?.active === false) return;
        next.started = Date.now();
        try {
          next.status = await exec("git", ["--no-optional-locks", "-c", "core.fsmonitor=false", "status", "--porcelain=v1", "-z", "--no-renames", "--untracked-files=all"], { cwd: root, on });
        } catch (error) {
          next.error = error;
        } finally {
          const finished = Date.now(), duration = finished - next.started;
          const delay = duration < 500 ? 0 : Math.min(60000, 5 * duration);
          next.watchAt = finished + delay;
          next.pollAt = finished + Math.max(10000, delay);
          if (next.status?.code !== 0 && scans.get(repo) === next) scans.delete(repo);
        }
      });
      scans.set(repo, next);
      scan = next;
    }
    // Resume through our own host task, so another copy's close cannot cancel our follow-up work.
    while (current() && !scan.pollAt && !scan.task.is_done()) await cx.sleep(50);
    if (!current()) return null;
    if (!scan.pollAt) continue; // The scanning copy closed or reloaded.
    return scan;
  }
  return null;
}

function location() {
  const space = spaces().find(s => s.active), f = focused();
  const pane = f?.pane ? panes().find(p => p.pane === f.pane) : null;
  const on = f?.pane === null ? (f.terminal?.includes("/") ? f.terminal.split("/")[0] : null) : space?.machine ?? null;
  return { cwd: pane?.cwd || f?.cwd || space?.folder, on, space: space?.id };
}
const key = () => JSON.stringify(location());
const under = (root, path) => `${root.endsWith("/") ? root : root + "/"}${path}`;
// Herdr's code view has no grammar for Swift or for HCL (Terraform), and shows them plain. Each
// borrows the nearest one it has: Go's for Swift (import, struct, func, strings, numbers and
// comments come out right; let, var and class stay plain) and Ruby's for HCL (# comments,
// strings, numbers and true/false).
const LANG = { swift: "go", hcl: "ruby", tf: "ruby", tfvars: "ruby", ts: "js", tsx: "js", mts: "js", cts: "js", jsx: "js", mjs: "js", toml: "yaml", jsonc: "json", svelte: "html", vue: "html" };
const PER_FOLDER = 500, TOTAL = 5000;

// What a file is drawn as: [icon, the theme colour it takes], by extension. Colours are the
// theme's own (ansi1 red, 2 green, 3 yellow, 4 blue, 5 magenta, 6 cyan), so they follow it.
const KINDS = {};
for (const [icon, colour, exts] of [
  ["code", "ansi3", "js mjs cjs jsx py rb lua"],
  ["code", "ansi4", "ts tsx mts cts go c h m mm css scss less"],
  ["code", "ansi1", "swift rs html htm svelte vue xml plist erb"],
  ["code", "ansi5", "kt java php cs cpp cc hpp ex exs hs scala clj"],
  ["code", "ansi6", "dart zig r jl nix"],
  ["braces", "ansi5", "hcl tf tfvars"],
  ["braces", "ansi3", "json jsonc json5 ndjson"],
  ["braces", "ansi2", "yaml yml toml"],
  ["sliders", "muted", "ini cfg conf config properties editorconfig xcconfig entitlements xcprivacy"],
  ["text", "ansi4", "md mdx markdown rst adoc"],
  ["text", "muted", "txt log rtf"],
  ["book", "ansi1", "pdf epub"],
  ["image", "ansi5", "png jpg jpeg gif webp heic bmp tiff ico icns svg"],
  ["music", "ansi6", "leger pro cho chopro chordpro crd mid midi mp3 wav m4a flac aiff ogg mxl musicxml ly abc"],
  ["terminal", "ansi2", "sh bash zsh fish ps1 bat cmd command"],
  ["database", "ansi4", "sql sqlite db store csv tsv parquet"],
  ["archive", "ansi3", "zip tar gz tgz bz2 xz 7z rar dmg ipa xcarchive"],
  ["lock", "dim", "lock pem key p12 cer mobileprovision"],
]) for (const ext of exts.split(" ")) KINDS[ext] = [icon, colour];
// Files known by their whole name, before their extension is looked at.
const NAMES = {
  "readme": ["info", "ansi4"], "readme.md": ["info", "ansi4"], "claude.md": ["info", "ansi3"], "agents.md": ["info", "ansi3"],
  "license": ["text", "ansi3"], "license.md": ["text", "ansi3"], "licence": ["text", "ansi3"],
  "makefile": ["terminal", "ansi1"], "dockerfile": ["archive", "ansi4"], "dev": ["terminal", "ansi2"],
  ".gitignore": ["git", "ansi1"], ".gitattributes": ["git", "ansi1"], ".gitmodules": ["git", "ansi1"],
  ".env": ["lock", "ansi3"], "package.json": ["braces", "ansi2"], "project.yml": ["sliders", "ansi4"],
};
function kind(name) {
  const lower = name.toLowerCase();
  if (NAMES[lower]) return NAMES[lower];
  if (lower.endsWith(".sheet.json")) return ["music", "ansi5"];
  if (lower.startsWith(".env.")) return NAMES[".env"];
  const dot = lower.lastIndexOf(".");
  return (dot >= 0 && KINDS[lower.slice(dot + 1)]) || ["file", "muted"];
}

// A folder takes the change of what is inside it: a conflict before anything, new when
// everything in it is new, and changed otherwise.
const within = (had, mark) => !had ? mark : had === "U" || mark === "U" ? "U" : had === "A" && mark === "A" ? "A" : "M";
const markColour = (mark, t) => mark === "A" ? t.ansi2 : mark === "D" || mark === "U" ? t.ansi1 : t.ansi3;

async function directory(path, on) {
  const windowsDirectory = async () => {
    // Windows PowerShell otherwise uses the console code page; exec decodes UTF-8.
    // Links keep directory attributes even when dangling; check their target.
    // Other reparse points (OneDrive's folders) have no LinkType and are folders.
    // PowerShell reads curly single quotes as quotes too, so they're doubled like '.
    const r = await exec("powershell", ["-NoProfile", "-Command", "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); & { param($p) @(Get-ChildItem -LiteralPath $p -Force -ErrorAction Stop | Where-Object Name -ne '.git' | Select-Object -First 501 | ForEach-Object { @{ name=$_.Name; dir=($_.PSIsContainer -and (-not ($_.Attributes -band [IO.FileAttributes]::ReparsePoint) -or -not $_.LinkType -or ($_.Target -and [IO.Directory]::Exists(([IO.Path]::Combine([IO.Path]::GetDirectoryName($_.FullName), $_.Target[0])))))) } }) | ConvertTo-Json -Compress } '" + path.replace(/['‘’‚‛]/g, "$&$&") + "'"], { on });
    if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
    const result = JSON.parse(r.stdout || "[]");
    return Array.isArray(result) ? result : [result];
  };
  if (!on && window()?.platform === "windows" && !settings()?.wsl) return windowsDirectory();
  const script = 'n=0; for p in "$1"/* "$1"/.[!.]* "$1"/..?*; do [ -e "$p" ] || [ -L "$p" ] || continue; name=${p##*/}; [ "$name" = .git ] && continue; if [ -d "$p" ]; then kind=d; else kind=f; fi; printf "%s\\0%s\\0" "$kind" "$name"; n=$((n+1)); [ "$n" -gt 500 ] && break; done; test -d "$1"';
  let r;
  try { r = await exec("sh", ["-c", script, "files", path], { on }); }
  catch (e) {
    if (on && String(e).includes("cannot start sh: program not found")) return windowsDirectory();
    throw e;
  }
  if (r.code !== 0) throw new Error(r.stderr || "Cannot list this folder");
  const fields = r.stdout.split("\0"), out = [];
  for (let i = 0; i + 1 < fields.length; i += 2) out.push({ name: fields[i + 1], dir: fields[i] === "d" });
  return out;
}

// Opens a folder as a VS Code window: the `code` command, else the app itself on macOS.
// With a file: that file, in its folder's window.
async function openInCode(folder, file) {
  try {
    const what = file ? [folder, "--goto", file] : [folder];
    const r = await exec("code", what).catch(() => null);
    if (r?.code === 0) return;
    const app = await exec("open", ["-a", "Visual Studio Code", ...(file ? [folder, file] : [folder])]).catch(() => null);
    if (app?.code !== 0) notify({ title: "Could not open VS Code", body: (r?.stderr || app?.stderr || "The code command was not found").trim(), level: "error" });
  } catch (e) { notify({ title: "Could not open VS Code", body: String(e?.message ?? e), level: "error" }); }
}

// A git remote's address as its web page: git@host:org/repo.git and ssh://git@host/org/repo.git
// become https://host/org/repo.
function webUrl(remote) {
  const m = remote.match(/^(?:[\w.-]+@)?([\w.-]+):(?!\/\/)(.+)$/) ?? remote.match(/^(?:ssh|git|https?):\/\/(?:[^@\/]+@)?([^\/:]+)(?::\d+)?\/(.+)$/);
  return m ? `https://${m[1]}/${m[2].replace(/\.git\/?$/, "")}` : null;
}

// The repository's page on its host (GitHub, ...): the remote the current branch tracks,
// else origin, else the first one. With a file: that file or folder there, on the branch's
// upstream (else the branch by its own name). Resolves to { url } or { error }.
async function remotePage(folder, on, file) {
  const fail = error => ({ error });
  try {
    const git = async args => { const r = await exec("git", args, { cwd: folder, on }).catch(() => null); return r?.code === 0 ? r.stdout.trim() : ""; };
    const branch = await git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
    const names = (await git(["remote"])).split("\n").filter(Boolean);
    const tracked = branch && await git(["config", `branch.${branch}.remote`]);
    const name = names.includes(tracked) ? tracked : names.includes("origin") ? "origin" : names[0];
    if (!name) return fail("This repository has no remote");
    const remote = await git(["remote", "get-url", name]), url = webUrl(remote);
    if (!url) return fail(`${name} is not a web address: ${remote}`);
    if (!file?.relative) return { url };
    const upstream = await git(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{upstream}"]);
    const ref = upstream.startsWith(`${name}/`) ? upstream.slice(name.length + 1) : branch || await git(["rev-parse", "HEAD"]);
    const kind = file.dir ? "tree" : "blob", host = new URL(url).hostname;
    const view = host.includes("gitlab") ? `-/${kind}` : host.includes("bitbucket") ? "src" : kind;
    return { url: `${url}/${view}/${ref.split("/").map(encodeURIComponent).join("/")}/${file.relative.split("/").map(encodeURIComponent).join("/")}` };
  } catch (e) { return fail(String(e?.message ?? e)); }
}

// Runs one program for a menu item and says why if it fails.
const act = (title, command, args, on) => exec(command, args, { on })
  .then(r => { if (r.code !== 0) notify({ title, body: r.stderr.trim() || `${command} failed`, level: "error" }); },
    e => notify({ title, body: String(e?.message ?? e), level: "error" }));

// Starts the browser in one call: a menu that closes itself strands anything it still awaits.
function browse({ url, error }) {
  if (!url) return notify({ title: "Could not open the remote", body: error, level: "error" });
  const mac = window()?.platform === "macos", win = window()?.platform === "windows";
  exec(mac ? "open" : win ? "cmd" : "xdg-open", win ? ["/c", "start", "", url] : [url]).catch(() => {});
}

export default class Files extends View {
  init(_props, cx) {
    // The same mod is its own right-click menu and rename box: opened as a popup with
    // props { menu, folder, on, repo, file? } or as a dialog with props { rename: file }.
    const p = props();
    if (p?.rename) {
      this.text = p.rename.name;
      this.input = InputState.new({ value: this.text });
      const dot = this.text.lastIndexOf(".");
      this.input.set_selected_range({ start: 0, end: dot > 0 && !p.rename.dir ? dot : this.text.length });
      this.input.on("change", (_e, cx) => { this.text = this.input.value(); cx.notify(); });
      this.input.on("submit", () => this.rename());
      this.input.focus();
      cx.timer.after(600, () => this.input.focus());
      this.handle = cx.focus_handle();
      return;
    }
    if (p?.menu) {
      this.handle = cx.focus_handle(); this.handle.focus(); this.at = 0;
      // Looked up while the menu is open, so choosing it is a single call.
      if (p.repo) this.page = remotePage(p.folder, p.on, p.file).then(page => { this.found = page; return page; });
      return;
    }
    this.saved = new Map();
    this.entries = new Map(); this.folders = new Set(); this.pending = new Set(); this.marks = {}; this.inside = {};
    this.hist = new History({ mod: "my-files", repo: () => this.repo ? { root: this.repo, on: this.on } : null });
    // The same commit row as the Changes panel, for the repository the shown folder is in.
    this.bar = new CommitBar({
      mod: "my-files",
      repo: () => this.repo ? { root: this.repo, on: this.on } : null,
      idle: () => true,
      changed: cx => { if (this.context) { this.context.catchUp = true; this.refreshIfDue(cx); } },
    });
    this.refresh(cx);
    cx.timer.every(500, cx => { this.bar.sync(cx); this.refreshIfDue(cx); });
  }

  refreshIfDue(cx) {
    const active = window()?.active !== false, context = this.context;
    const refocused = active && this.windowActive === false;
    this.windowActive = active;
    if (!context) return;
    if (refocused && (context.dirtyAt || !context.watch)) context.catchUp = true;
    if (!active || this.loading) return;
    const now = Date.now();
    if (context.catchUp || (context.dirtyAt && now >= context.watchAt) || now >= context.pollAt) this.refresh(cx);
  }

  watch(root, context, cx) {
    if (context.on || context.watch?.root === root) return;
    context.watch?.pending?.cancel();
    const watch = { root };
    context.watch = watch;
    cx.spawn(async cx => {
      try {
        while (this.context === context && context.watch === watch) {
          watch.pending = watchFolder(root);
          const paths = await watch.pending;
          if (paths.length && context.watch === watch && this.current(context)) {
            context.dirtyAt = Date.now() + 1;
            this.refreshIfDue(cx);
          }
        }
      } catch {
        if (context.watch === watch) context.watch = null;
      }
    });
  }

  current(context) {
    return this.context === context && key() === context.key;
  }

  async loadFolder(path, context) {
    const { on, cwd: root } = context;
    const entries = await directory(path ? under(root, path) : root, on);
    if (!this.current(context) || (path && !this.folders.has(path))) return;
    const used = [...this.entries.entries()].filter(([p]) => p !== path).reduce((n, [, e]) => n + e.length, 0);
    this.entries.set(path, entries.slice(0, Math.max(0, Math.min(PER_FOLDER, TOTAL - used))).sort((a, b) => Number(b.dir) - Number(a.dir) || a.name.localeCompare(b.name)));
    if (entries.length > PER_FOLDER || used + entries.length > TOTAL) this.limited = true;
  }

  refresh(cx) {
    const { cwd, on } = location(), next = key();
    const visiting = next !== this.context?.key;
    if (visiting) {
      if (this.context) {
        this.saved.set(this.context.key, { folders: this.folders, file: this.file });
        this.context.watch?.pending?.cancel();
      }
      const saved = this.saved.get(next);
      this.context = { key: next, cwd, on, dirtyAt: 0 }; this.root = cwd; this.repo = null; this.on = on; this.entries = new Map(); this.folders = new Set(saved?.folders);
      this.pending = new Set(); this.marks = {}; this.inside = {}; this.show(null); this.error = null; this.limited = false;
      this.loading = false;
      if (saved?.file) this.show(saved.file, cx);
    }
    const context = this.context;
    const now = Date.now();
    if (!cwd) {
      context.catchUp = false;
      context.dirtyAt = 0;
      context.pollAt = now + 10000;
      return;
    }
    if (this.loading) return;
    if (context.catchUp && !context.dirtyAt) context.dirtyAt = now + 1;
    const request = {
      after: visiting ? now + 1 : context.dirtyAt || (context.lastStatus ?? -1) + 1,
      visiting,
      urgent: visiting || context.catchUp,
      allowInactive: visiting,
    };
    context.catchUp = false;
    context.pollAt = context.watchAt = now + 10000;
    this.loading = true;
    this.limited = false;
    cx.spawn(async cx => {
      try {
        this.watch(cwd, context, cx);
        const dirtyAtListing = context.dirtyAt;
        for (const path of ["", ...this.folders]) {
          if (!this.current(context)) return;
          await this.loadFolder(path, context);
        }
        const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd, on }).catch(() => null);
        if (!this.current(context)) return;
        this.repo = top?.code === 0 ? top.stdout.trim() : null;
        await this.hist.load();
        if (!this.current(context)) return;
        const marks = {}, inside = {};
        let covered = dirtyAtListing;
        if (top?.code === 0) {
          const root = top.stdout.trim();
          const scan = await repoStatus(root, on, request, cx, () => this.context === context);
          if (!scan || !this.current(context)) return;
          const { status, started, pollAt, watchAt } = scan;
          context.lastStatus = started;
          context.pollAt = pollAt;
          context.watchAt = watchAt;
          covered = Math.min(dirtyAtListing, started);
          if (request.urgent && request.after > started) context.catchUp = true;
          if (status?.code === 0) for (const entry of status.stdout.split("\0").filter(Boolean).slice(0, TOTAL)) {
            const xy = entry.slice(0, 2);
            const path = under(root, entry.slice(3));
            const mark = marks[path] = xy === "??" || xy.includes("A") ? "A" : xy.includes("U") ? "U" : xy.includes("D") ? "D" : "M";
            // Every folder above it, up to the repository's own, hears of it.
            for (let at = path.lastIndexOf("/"); at > root.length; at = path.lastIndexOf("/", at - 1)) {
              const folder = path.slice(0, at);
              inside[folder] = within(inside[folder], mark);
            }
          }
        } else {
          context.watchAt = Date.now();
        }
        if (!this.current(context)) return;
        if (context.dirtyAt <= covered) context.dirtyAt = 0;
        this.marks = marks; this.inside = inside; this.error = null;
      } catch (e) { if (this.current(context)) this.error = String(e); }
      finally {
        if (this.context === context) this.loading = false;
        cx.notify();
      }
    });
  }

  toggle(path, cx) {
    if (this.folders.has(path)) {
      for (const folder of [...this.folders]) if (folder === path || folder.startsWith(path + "/")) {
        this.folders.delete(folder);
        this.entries.delete(folder);
      }
    } else {
      this.folders.add(path);
      if (!this.entries.has(path) && !this.pending.has(path)) {
        const context = this.context;
        this.pending.add(path);
        cx.spawn(async cx => {
          try { await this.loadFolder(path, context); }
          catch (e) { if (this.current(context)) this.error = String(e); }
          finally { if (this.context === context) this.pending.delete(path); cx.notify(); }
        });
      }
    }
    cx.notify();
  }

  show(path, cx) {
    this.code?.release(); this.code = null; this.file = path; this.fileError = null;
    if (!path || !cx) return;
    const context = this.context, root = this.root, on = this.on;
    cx.spawn(async cx => {
      try {
        const text = await readTextFile(under(root, path), { on });
        if (this.file !== path || !this.current(context)) return;
        if (text === null) { this.fileError = "This file is no longer available"; return; }
        if (text.includes("\0")) { this.fileError = "Binary file · no text preview"; return; }
        const t = theme(), ext = path.includes(".") ? path.split(".").pop() : "txt";
        this.code = EditorState.new({ language: LANG[ext] ?? ext, readonly: true, soft_wrap: true,
          value: text.length > 400000 ? text.slice(0, 400000) + "\n… (file truncated)" : text,
          syntax: { keyword: t.ansi5, string: t.ansi2, comment: t.dim, function: t.ansi4, type: t.ansi3, number: t.ansi1, constant: t.ansi6 } });
      } catch { if (this.file === path && this.current(context)) this.fileError = "Cannot preview this file (binary, too large, or unreadable)"; }
      finally { cx.notify(); }
    });
  }

  rows(prefix, depth, out, t) {
    if (out.length >= TOTAL || depth > 40) return out;
    for (const entry of this.entries.get(prefix) ?? []) {
      if (out.length >= TOTAL) break;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name, open = this.folders.has(path);
      const full = under(this.root, path), mark = entry.dir ? this.inside[full] : this.marks[full];
      const [icon, colour] = entry.dir ? [open ? "folder-open" : "folder", "muted"] : kind(entry.name);
      out.push(h_flex().id(`file-${path}`).h(28).flex_none().pl(8 + depth * 18).pr(8).gap(7).items_center().rounded(7).cursor_pointer().hover(s => s.bg(t.hover))
        .on_click((_e, cx) => entry.dir ? this.toggle(path, cx) : this.show(path, cx))
        .on_mouse_down("right", (_e, cx) => this.menu(cx, { path, dir: entry.dir }))
        .child(entry.dir ? svg(`mods/my-files/chevron-${open ? "down" : "right"}.svg`).size(12).flex_none().text_color(t.dim) : div().w(12).flex_none())
        .child(svg(`mods/my-files/${icon}.svg`).size(14).flex_none().text_color(t[colour] ?? t.muted))
        .child(div().flex_1().min_w(0).truncate().when(Boolean(mark), el => el.text_color(markColour(mark, t))).child(entry.name))
        // A file says what happened to it; a folder only that something inside it did.
        .when(Boolean(mark), el => el.child(div().w(12).flex_none().text_center().text_size(11).text_color(markColour(mark, t)).child(entry.dir ? "●" : mark))));
      if (entry.dir && open) this.rows(path, depth + 1, out, t);
    }
    return out;
  }

  // Right-click. On a row (or anywhere while a file is previewed): that file's or folder's
  // options, then the repository's. Elsewhere: only the repository's, which act on its root
  // (else the shown folder). VS Code, Finder and the Trash are for this machine's folders only.
  menu(cx, entry) {
    cx.stop_propagation();
    const folder = this.repo ?? this.root, on = this.on ?? null, repo = Boolean(this.repo);
    if (!folder) return;
    entry ??= this.file ? { path: this.file, dir: false } : null;
    const file = entry && { path: under(this.root, entry.path), name: entry.path.split("/").pop(), dir: entry.dir, on,
      relative: under(this.root, entry.path).slice(folder.length).replace(/^\//, "") };
    const count = (file ? (on ? 3 : file.dir ? 5 : 6) : 0) + (on ? 0 : 1) + (repo ? 1 : 0);
    if (!count) return;
    openOverlay({ mod: "my-files", kind: "popup", width: 220, height: 10 + 31 * count + (file ? 9 : 0), props: { menu: true, folder, on, repo, file } });
  }

  renderMenu(cx) {
    const t = theme(), { folder, on, repo, file, overlay } = props();
    const copy = text => cx => { cx.write_to_clipboard(text); };
    // [label, icon, action]; null draws a line.
    const list = [
      ...(file ? [
        ...(on || file.dir ? [] : [["Open in VS Code", "code", () => { openInCode(folder, file.path); }]]),
        ...(on ? [] : [["Reveal in Finder", "folder-open", () => act("Could not reveal it", "open", ["-R", file.path])]]),
        ["Copy path", "file", copy(file.path)],
        ["Copy relative path", "file", copy(file.relative)],
        ["Rename…", "text", () => { openOverlay({ mod: "my-files", kind: "dialog", width: 420, height: 190, props: { rename: file } }); }],
        ...(on ? [] : [["Move to Trash", "archive", () => act("Could not move it to the Trash", "trash", [file.path])]]),
        null,
      ] : []),
      ...(on ? [] : [[file ? "Open folder in VS Code" : "Open in VS Code", "code", () => { openInCode(folder); }]]),
      ...(repo ? [[file ? "Open on remote" : "Open remote", "git", cx => this.found?.url ? cx.open_url(this.found.url) : this.page.then(browse)]] : []),
    ];
    while (list.at(-1) === null) list.pop();
    const items = list.filter(Boolean);
    // Closed only once the item has started what it does.
    const choose = (i, cx) => Promise.resolve().then(() => items[i]?.[2](cx)).finally(() => closeOverlay(overlay));
    return v_flex().id("files-menu").track_focus(this.handle).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .on_key_down((e, cx) => {
        if (e.key === "down") this.at = (this.at + 1) % items.length;
        else if (e.key === "up") this.at = (this.at + items.length - 1) % items.length;
        else if (e.key === "enter") choose(this.at, cx);
        else if (e.key === "escape") closeOverlay(overlay);
        else return;
        cx.notify();
      })
      .children(list.map(it => {
        if (!it) return div().mx(7).my(4).h(1).flex_none().bg(t.border);
        const i = items.indexOf(it);
        return h_flex().id(`files-mi-${i}`).h(31).flex_none().px(8).gap(9).rounded(7).items_center().text_color(t.foreground)
          .when(i === this.at, el => el.bg(t.selected)).hover(s => s.bg(t.hover))
          .on_click((_e, cx) => choose(i, cx))
          .child(svg(`mods/my-files/${it[1]}.svg`).size(14).flex_none().text_color(t.muted))
          .child(div().flex_1().child(it[0]));
      }));
  }

  // Renames in place, never over something that is already there.
  rename() {
    const { rename: file, overlay } = props(), name = this.text.trim();
    if (!name || name === file.name || /[\/\0]/.test(name)) return closeOverlay(overlay);
    const to = file.path.slice(0, file.path.length - file.name.length) + name;
    exec("sh", ["-c", 'if [ -e "$2" ] || [ -L "$2" ]; then echo "$3 already exists" >&2; exit 1; fi; mv -- "$1" "$2"', "rename", file.path, to, name], { on: file.on })
      .then(r => { if (r.code !== 0) notify({ title: "Could not rename it", body: r.stderr.trim(), level: "error" }); },
        e => notify({ title: "Could not rename it", body: String(e?.message ?? e), level: "error" }))
      .finally(() => closeOverlay(overlay));
  }

  renderRename() {
    const t = theme(), { rename: file, overlay } = props();
    const button = (id, text, primary, action) => h_flex().id(id).h(32).px(14).items_center().rounded(8)
      .border_1().border_color(primary ? t.solid : t.input).bg(primary ? t.solid : t.raised)
      .text_color(primary ? t.solid_foreground : t.foreground).text_size(12.5).font_medium().cursor_pointer()
      .hover(s => s.opacity(0.88)).on_click(action).child(text);
    return v_flex().id("files-rename").track_focus(this.handle).w_full().min_h(0).p(18).bg(t.popover).text_color(t.foreground)
      .on_key_down((e, cx) => { if (e.key === "escape") { closeOverlay(overlay); cx.stop_propagation(); } })
      .child(h_flex().items_center().child(div().flex_1().min_w(0).truncate().text_size(15).font_semibold().child(`Rename ${file.name}`))
        .child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().pt(16).pb(7).text_size(11.5).text_color(t.dim).child("Name"))
      .child(Input.new(this.input).h(36).px(10).rounded(9).border_1().border_color(t.accent).bg(t.background).text_size(12.8).text_color(t.foreground))
      .child(h_flex().pt(20).gap(8).justify_end()
        .child(button("fr-cancel", "Cancel", false, () => closeOverlay(overlay)))
        .child(button("fr-save", "Rename", true, () => this.rename())));
  }

  render(cx) {
    if (props()?.rename) return this.renderRename();
    if (props()?.menu) return this.renderMenu(cx);
    if (key() !== this.context?.key) this.refresh(cx);
    else this.refreshIfDue(cx);
    const t = theme();
    const font = this.code ? settings() : null;
    const bare = props()?.bare === true;
    return v_flex().id("files").size_full().min_h(0).overflow_hidden().text_color(t.foreground).text_size(13)
      .on_mouse_down("right", (_e, cx) => this.menu(cx))
      .when(!bare, el => el.rounded(10).bg(t.background).border_1().border_color(t.border))
      .child(h_flex().h(bare ? 32 : 42).flex_none().px(14).gap(8).items_center()
        .when(bare, el => el.text_size(12.5))
        .when(!bare, el => el.border_b(1).border_color(t.border))
        .when(Boolean(this.file), el => el.child(div().id("files-back").w(20).cursor_pointer().text_color(t.muted).on_click((_e, cx) => { this.show(null); cx.notify(); }).child("←")))
        .child((bare ? div().font_medium() : div().font_semibold()).child("Files"))
        .child(div().flex_1().min_w(0).truncate().text_right().text_size(bare ? 12.5 : 12).text_color(t.dim).child(this.file ?? this.root?.split(/[\\/]/).pop() ?? "")))
      .when(!this.file, el => el.child(v_flex().id("files-tree").flex_1().min_h(0).overflow_y_scrollbar().p(6).children(this.rows("", 0, [], t))
        .when(Boolean(this.error) || !this.entries.get("")?.length, el => el.child(div().p(8).text_size(12).text_color(t.dim).child(this.error || (this.loading ? "Loading files…" : this.root ? "No files" : "No folder"))))
        .when(this.limited, el => el.child(div().p(8).text_size(11).text_color(t.dim).child("File list limited to 500 entries per folder and 5,000 total")))))
      .when(Boolean(this.file), el => el.child(this.code
        ? Editor.new(this.code).font_family(font.font_family).text_size(font.font_size).flex_1().min_h(0)
        : div().flex_1().min_h(0).p(12).text_color(t.dim).child(this.fileError || "Loading file…")))
      .when(Boolean(this.repo), el => el.child(this.hist.render(t)).child(this.bar.render(t)));
  }
}
