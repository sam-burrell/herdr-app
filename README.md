# herdr-app

My [Herdr](https://herdr.dev) setup: the parts of `~/.config/herdr-app` that are mine. Herdr writes the rest itself.

- `mods/my-files`, `mods/my-changes`: Files and Changes panels with a tig-like history and a commit row
- `mods/usage-limits`: Claude Code / Codex limits in the status bar
- `mods/signal`: Signal AI logo and `signal login` access level in the sidebar
- `layouts/main-usage.json`: the layout that places them
- `settings.json`, `keys.json`, `AGENTS.local.md`

On a new machine: install Herdr, start it once, then in `~/.config/herdr-app`:

```sh
git init -b main && git remote add origin https://github.com/sam-burrell/herdr-app.git
git fetch && git checkout -f main
```
