# dot-ai

**A tiny, tool-agnostic convention for the context you give your coding agents.**

[![npm version](https://img.shields.io/npm/v/@ajmarquez99/dot-ai)](https://www.npmjs.com/package/@ajmarquez99/dot-ai)
[![CI](https://github.com/AJMarquez99/dot-ai/actions/workflows/ci.yml/badge.svg)](https://github.com/AJMarquez99/dot-ai/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)

Coding agents start every session blind. Your project's domain knowledge, conventions, and
hard-won lessons live in your head or get locked inside one tool's proprietary memory — switch agents
and it's gone. `dot-ai` gives that context one home: a small, version-controlled `.ai/` directory in
plain Markdown that **any** agent (Claude, Gemini, Codex, …) can read.

## Quickstart

Install once, globally, then use `dot-ai` in any project:

```sh
npm install -g @ajmarquez99/dot-ai
dot-ai init        # scaffold .ai/ here (like `git init`)
```

Prefer not to install? Run it one-off with npx (the original installer flow):

```sh
npx @ajmarquez99/dot-ai
```

> Latest unreleased from source: `npm i -g github:AJMarquez99/dot-ai`.

## Updating

Upgrade the package the way you installed it, then update your project from its root:

```sh
npm install -g @ajmarquez99/dot-ai@latest
dot-ai sync                 # this project
dot-ai sync --recursive     # every project in or below this folder
dot-ai sync --global        # this project, plus the rules in your user-level config
```

With npx there is nothing to install: `npx @ajmarquez99/dot-ai@latest sync`.

- `sync --recursive` shows what would change and asks first; `--yes` skips the question. Without a
  terminal and without `--yes` it only previews. Linked git worktrees are skipped, and it doesn't
  enter `node_modules`, `template(s)`, `fixtures` or `__fixtures__` folders.
- Nothing is committed; review the diff and commit it yourself.
- The first update to 1.4.0 changes the rules block and all folder READMEs once.
  A config file without a final newline gets one when its block is updated.
- `sync` leaves a project with newer rules than yours alone: it prints
  `newer rules (x.y.z) — upgrade dot-ai; nothing changed in this project` and exits 1. dot-ai 1.3.0
  and older can still overwrite them, so upgrade it everywhere you use it.
- A new repo inside a folder that already has `.ai/` gets its own with `dot-ai init`.

`dot-ai doctor` (or `doctor --recursive`) tells you when rules are out of date or a new release is
out. For the release check it makes one request to the public npm registry, which sends just the
package name; no other `dot-ai` command goes online. It is silent on failure, and off when
`DOT_AI_NO_UPDATE_CHECK=1` or `CI` is set. It needs npm's address to resolve through normal DNS;
otherwise there is simply no notice.

## Commands

`dot-ai` is a small command suite (run `dot-ai --help` for flags):

| Command | Does |
|---|---|
| `init` | Scaffold `.ai/` and optionally wire agent config (the default action) |
| `wire` | Inject/update the convention block in `CLAUDE.md`/`GEMINI.md`/`AGENTS.md` |
| `sync` | Re-apply the latest scaffold, refresh folder README blocks, remove unknown folders nobody wrote anything in, resync convention blocks; changes nothing in a project with newer rules (`--recursive` for every project below) |
| `doctor` | Read-only structure/health diagnosis (and the ancestor cascade); asks git whether `_` files are really ignored and flags any already tracked; index health (stale/private/gitignored links, TODO rows) and stray plans-only layers; notes files waiting in `_incoming/`; reports out-of-date or newer rules, unfinished housekeeping (archive files past 90 days, lessons older than 60 days, unlisted files) and new releases (`--recursive` for one line per project) |
| `archive <file>` | Move a file into `archive/` with a `YYYY-MM-DD_` prefix; private files (`_name`, or inside a `_` folder or `context/`) become `_YYYY-MM-DD_name` (`--retain` to exempt from prune); refuses when a private file would become committable |
| `prune` | Delete `archive/` entries past the retention window (dry-run by default; `--force` to delete) |
| `context` | Print the effective `.ai/` cascade for the current directory (alias: `resolve`) |
| `promote <file> <up\|down\|global\|path>` | Copy (or `--move`) a file to another cascade layer |
| `index [folder]` | Add missing rows to folders' `## Index` tables (`--private` for `_` files; gitignored files get name-only `(local)` rows; never edits existing rows) |

### Nested cascade & global `~/.ai/`

`.ai/` directories compose: every `.ai/` from your current directory up to and including
**`~/.ai/`** (the machine-global layer) is available, applied additively — outer is broad, inner is
specific, nearest wins on a collision. Agents don't read it all at startup: they read the nearest
layer's `knowledge/` and `guidelines/`, the global layer's indexes, and consult everything else on
demand (see [agent-instructions.md](./agent-instructions.md)). `~/.ai/` is just `.ai/` scaffolded in
your home directory (`cd ~ && dot-ai init`). Inspect the chain with `dot-ai context`; move files
between layers with `dot-ai promote`.

## What you get

```
.ai/
├── knowledge/    # What is true / why
├── guidelines/   # What rules we follow
├── runbooks/     # How a task is done (with judgment)
├── scripts/      # How, automated (deterministic)
├── templates/    # What to start from (blanks to fill)
├── data/         # What raw inputs exist
├── plans/        # What we intend to do
├── audits/       # What was true at time T
├── lessons/      # What we just learned (→ a guideline)
├── notes/        # What might be worth a look later
├── context/      # The live working state / handoff (gitignored)
├── _incoming/    # Files waiting to be used or sorted (gitignored)
└── archive/      # Historical records (date-stamped)
```

Each folder answers a distinct question — that's the whole trick. Full semantics, lifecycle, and
version-control rules are in **[SPEC.md](./SPEC.md)**; the exact text your agent reads is
**[agent-instructions.md](./agent-instructions.md)**.

`_incoming/` is a drop folder: `notes/` holds thoughts, `_incoming/` holds files. An existing
`_incoming/` is left untouched: `init`, `sync` and `install.sh` never add to or change it. The one
exception is dot-ai's own README there, whose managed block `sync` refreshes.

**Sharing `.ai/` in a public repo?** Commit the scaffold and the files worth sharing; keep personal
files local by prefixing them with `_` (the shipped `.ai/.gitignore` ignores `_*`). This repo's own
[`.ai/`](./.ai) is committed exactly this way — browse it as a worked example.

### Folder indexes

Most folders' `README.md` has two parts: a managed block (`<!-- BEGIN .ai-folder -->`) that
`dot-ai sync` keeps current, and an `## Index` table below it that belongs to you — one row per
file, saying what it answers. Agents read indexes first and open files on demand, and keep indexes
current as they work. `dot-ai index` fills in rows for anything unlisted. `_` files stay out of the
committed index; `dot-ai index --private` lists them in a gitignored `_README.md` instead. Files git ignores (other than `_` files) are listed name-only — `` `name` (local) `` — so the committed index never links to a file other clones don't have. The name itself is still committed — use the `_` prefix for anything whose name is sensitive.

## How it wires into your agent

The installer appends a marked block to your agent's config file:

```markdown
<!-- BEGIN .ai-convention -->
<!-- .ai-version 1.4.0 -->

…the rest of agent-instructions.md…

<!-- END .ai-convention -->
```

The `.ai-version` line names the release in which that text last changed. Re-running the installer updates just that block — your other instructions are never touched.

**Adding your own instructions.** Put anything personal *below* the `<!-- END .ai-convention -->`
marker. The installer only ever rewrites the region between the markers, so content after `END`
survives every reinstall and never gets duplicated:

```markdown
<!-- BEGIN .ai-convention -->
<!-- .ai-version 1.4.0 -->

…installer-managed convention…

<!-- END .ai-convention -->

## My instructions
Your personal additions here — preserved across reinstalls.
```

Because the installer recognizes that marked block, a config that already has it (e.g. wired into
your **global** `~/.claude/CLAUDE.md`) is flagged as `(already global)` in the interactive prompt —
a reminder that wiring it into an individual repo is only needed to share the convention with
collaborators. If your global config predates the markers, re-run the installer to resync it to the
canonical block, then keep your personal notes below `END`.

## Why adopt it

- **Portable.** Plain Markdown in your repo, not a vendor's memory store. Works across every agent.
- **Legible.** A reviewer (human or agent) can tell at a glance where a fact belongs.
- **Self-cleaning.** The notes → plan/knowledge/lesson → guideline lifecycle keeps it from rotting.

## A note on privacy (and dogfooding)

`dot-ai` dogfoods its own convention: this repo's [`.ai/`](./.ai) is committed — curated
`knowledge/`, `guidelines/`, and `runbooks/` that a contributor (or their agent) can read — while
personal and in-flight files (design scratch, working notes) stay local via the `_` prefix, and
`context/` ignores its own contents. It's the convention working on itself.

Adopting `.ai/` in a public repo? Favor sharing over hiding. The whole point is that your project's
context is legible to anyone — human or agent — who clones it. So commit the parts a contributor
would benefit from and write them *for* that audience. Keep what's genuinely personal or sensitive —
scratch notes, secrets, half-formed drafts — local by prefixing the file or folder with `_` (the
shipped `.ai/.gitignore` ignores anything starting with `_`). Gitignoring the entire `.ai/`
directory is the fallback for repos that are private by default — not the default move.

## Tools using this convention

`.ai/` is used in the wild by a small family of personal, agent-driven CLIs — handy as real-world
examples of the convention in a shipped project:

- **[gmail-cli](https://github.com/AJMarquez99/gmail-cli)** — a fail-closed Gmail CLI for AI agents
  (send + IMAP read), with its own curated `.ai/`.

## License

[MIT](./LICENSE) © 2026 Alejandro Marquez
