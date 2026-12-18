# This setup

- The layout in use is `main-usage`, a clone of `main`.
- Its Files panel is `mods/my-files`, a clone of the shipped `files` mod (made 2026-12-18).
  It adds a coloured icon per file type (`KINDS` and `NAMES` at the top of `main.js`,
  one SVG per icon in the folder), colours a changed file's name by its git status, and
  marks folders that have changes inside them with a dot. Change this copy, not `files`.
  Swift and HCL/Terraform previews borrow Go's and Ruby's highlighting (`LANG` in `main.js`):
  this version's code view has no grammar for either (tried 2026-12-18, herdr-app 0.1.21).
- Its Changes panel is `mods/my-changes`, a clone of the shipped `changes` mod (made 2026-12-18).
  It opens with no file's diff showing; a diff shows only when a file is clicked.
- Both panels end in the same commit row, `commit-bar.js` (made 2026-12-18; one identical copy in
  each mod, change both): branch, ahead/behind against its upstream and the count of uncommitted
  files (`3±`, added 2026-12-18) on the left (as an editor's
  status bar; click it to sync: pull as configured, then push; publishes a branch with no
  upstream), the message box, then icons to write the message (`claude -p --safe-mode --model
  haiku` over the diff) and commit everything. No "Synced" note: only failures are written out. The draft is shared per repository (`commit-draft:*` in shared state).
- The Files preview wraps long lines (`soft_wrap: true` in `show`).
- Both panels have a tig-like History section above the commit row, `history.js` (made
  2026-12-18; one identical copy in each mod, change both): the last 200 commits with date,
  author, graph, refs and subject. Clicking a commit splits the section, as tig does: the log
  above, that commit's `git show` below in tig's colours. It never takes over the file preview.
- Right-click in the Files panel opens a menu (made 2026-12-18), which is `my-files` itself
  opened as a popup with `props().menu` (`menu`, `renderMenu` in `main.js`).
  On a row, or anywhere while a file is previewed, it starts with that file's or folder's options:
  Open in VS Code (the file, in its folder's window), Reveal in Finder, Copy path, Copy relative
  path, Rename… (a dialog, the same mod with `props().rename`; never overwrites) and Move to
  Trash (`/usr/bin/trash`, no confirmation: it can be put back). Then, and alone on empty space,
  the repository's: "Open (folder) in VS Code" (`openInCode`: `code <folder>`, else `open -a
  "Visual Studio Code"`) and "Open remote" (the repository's page on its host in the browser,
  from the remote the branch tracks, else origin; left out outside a repository). On empty
  space both act on the repository's root, else the shown folder. On a row "Open on remote"
  goes to that file or folder there (`/blob/<upstream branch>/<path>`, GitLab and Bitbucket
  forms too), and "Open folder in VS Code" still opens the root. On another machine only Copy path, Copy relative
  path, Rename… and Open remote are offered.
  A menu that closes itself strands whatever it still awaits, so each item starts its work in
  one call and the menu closes after.
