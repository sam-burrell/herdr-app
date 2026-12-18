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
  each mod, change both): branch and ahead/behind against its upstream on the left (as an editor's
  status bar; click it to sync: pull as configured, then push; publishes a branch with no
  upstream), the message box, then icons to write the message (`claude -p --safe-mode --model
  haiku` over the diff) and commit everything. No "Synced" note: only failures are written out. The draft is shared per repository (`commit-draft:*` in shared state).
- The Files preview wraps long lines (`soft_wrap: true` in `show`).
- Both panels have a tig-like History section above the commit row, `history.js` (made
  2026-12-18; one identical copy in each mod, change both): the last 200 commits with date,
  author, graph, refs and subject. Clicking a commit splits the section, as tig does: the log
  above, that commit's `git show` below in tig's colours. It never takes over the file preview.
