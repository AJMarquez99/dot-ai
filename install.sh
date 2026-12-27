#!/bin/sh
# dot-ai installer — copies template/.ai into the current project (non-clobbering)
# and appends/updates a marked convention block in chosen agent config files.
set -eu

REPO="AJMarquez99/dot-ai"
REF="main"
BEGIN="<!-- BEGIN .ai-convention -->"
END="<!-- END .ai-convention -->"

log() { printf '%s\n' "$*" >&2; }

# Text from the project, with control characters replaced as in log.js.
printable() {
  printf '%s' "$1" | LC_ALL=C tr '\000-\037\177' '?' \
    | LC_ALL=C sed "s/$(printf '\302')[$(printf '\200')-$(printf '\237')]/?/g"
}

usage() {
  cat <<'EOF'
Usage: dot-ai [options]
  Install the .ai/ convention scaffold and optionally wire it into agent config.

Tool targets:
  --claude       Wire CLAUDE.md
  --gemini       Wire GEMINI.md
  --codex        Wire AGENTS.md
  --all          All of the above

Options:
  --global       Write the convention block to user-level config (~/.claude, ~/.gemini, ~/.codex)
  --no-md        Scaffold only: create .ai/ + READMEs, no MD or settings
  --no-plans     Don't set plansDirectory to .ai/plans
  --dry-run      Preview all changes without writing anything
  -h, --help     Show this help and exit
  -V, --version  Show version and exit

With no tool target and a TTY, you'll be prompted interactively.
EOF
}

# Handle --help before source resolution so it never triggers a download.
for arg in "$@"; do
  case "$arg" in -h|--help) usage; exit 0 ;; esac
done

# What to remove at the end: the download, and the temp files of inject and merge_json
# (which also remove them when done).
CLEANUP=""; bf=""; tmp=""
cleanup() {
  [ -z "$CLEANUP" ] || rm -rf "$CLEANUP"
  [ -z "$bf" ] || rm -f "$bf"
  [ -z "$tmp" ] || rm -f "$tmp"
}
trap cleanup EXIT
# Not every sh runs the EXIT trap when a signal ends it.
trap 'exit 129' HUP
trap 'exit 130' INT
trap 'exit 143' TERM

# Resolve source: the source tree this script was run from, else download tarball.
# Piped into a shell there is no such tree: $0 is then the shell's name, which says
# nothing about where the script came from, and the current folder may be a project
# somebody else made.
SCRIPT_DIR=""
if [ "$(basename -- "$0")" = install.sh ] && [ -f "$0" ] && grep -qxF '# dot-ai installer — copies template/.ai into the current project (non-clobbering)' "$0"; then
  # shellcheck disable=SC1007  # 'CDPATH= cd' is the intentional idiom to neutralize CDPATH
  SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
fi
if [ -n "$SCRIPT_DIR" ] && [ -d "$SCRIPT_DIR/template/.ai" ] && [ -f "$SCRIPT_DIR/agent-instructions.md" ] \
   && grep -qF '"name": "@ajmarquez99/dot-ai"' "$SCRIPT_DIR/package.json" 2>/dev/null; then
  SRC="$SCRIPT_DIR"
else
  SRC=$(mktemp -d)
  CLEANUP="$SRC"
  log "Fetching dot-ai template…"
  # To a file first: in a pipe, sh would not see curl fail.
  if ! curl -fsSL -o "$SRC/dot-ai.tar.gz" "https://github.com/$REPO/archive/refs/heads/$REF.tar.gz" \
     || ! tar xzf "$SRC/dot-ai.tar.gz" -C "$SRC" --strip-components=1; then
    log "Error: could not download dot-ai — nothing was changed."
    exit 1
  fi
fi
if [ ! -d "$SRC/template/.ai" ] || [ ! -s "$SRC/agent-instructions.md" ]; then
  log "Error: the dot-ai source is incomplete (template/ or agent-instructions.md) — nothing was changed."
  exit 1
fi

# Handle --version now that SRC (and its package.json) is resolved.
VERSION=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$SRC/package.json" | head -1)
for arg in "$@"; do
  case "$arg" in -V|--version) printf '%s\n' "$VERSION"; exit 0 ;; esac
done

# Parse tool flags.
DO_CLAUDE=0; DO_GEMINI=0; DO_CODEX=0; ANY_FLAG=0; NO_PLANS=0; GLOBAL=0; NO_MD=0; DRY=0
for arg in "$@"; do
  case "$arg" in
    --all) DO_CLAUDE=1; DO_GEMINI=1; DO_CODEX=1; ANY_FLAG=1 ;;
    --claude) DO_CLAUDE=1; ANY_FLAG=1 ;;
    --gemini) DO_GEMINI=1; ANY_FLAG=1 ;;
    --codex) DO_CODEX=1; ANY_FLAG=1 ;;
    --global) GLOBAL=1; ANY_FLAG=1 ;;
    --no-md) NO_MD=1; ANY_FLAG=1 ;;
    --no-plans) NO_PLANS=1 ;;
    --dry-run) DRY=1 ;;
    # Redundant by design: the pre-scans above already short-circuit -h/-V.
    # Kept so the parser stays total if a pre-scan is ever removed.
    -h|--help) usage; exit 0 ;;
    -V|--version) printf '%s\n' "$VERSION"; exit 0 ;;
    *) log "Unknown option: $arg"; exit 2 ;;
  esac
done

# --no-md means "no MD work"; pairing it with MD targets is a user error.
if [ "$NO_MD" -eq 1 ] && { [ "$DO_CLAUDE" -eq 1 ] || [ "$DO_GEMINI" -eq 1 ] || [ "$DO_CODEX" -eq 1 ] || [ "$GLOBAL" -eq 1 ]; }; then
  log "Error: --no-md cannot be combined with --claude/--gemini/--codex/--all/--global."
  exit 2
fi

# Running inside a .ai/ layer (e.g. ~/.ai) would scaffold a nested .ai/.ai/.
# Check both the logical cwd ($PWD) and the physical cwd (pwd -P, symlinks
# resolved) so a symlink in either direction can't sneak past the guard.
for _d in "$PWD" "$(pwd -P)"; do
  case "$(basename -- "$_d")" in
    .ai) log "Error: you're inside a .ai/ layer — run from its parent directory (for ~/.ai: cd ~)."; exit 2 ;;
  esac
done

# 1) Copy template/.ai into cwd, never clobbering existing files.
scaffold() {
  # _incoming/ is create-once: decide before the loop (the first copied file would
  # otherwise block the second). -L catches a dangling symlink.
  SKIP_INCOMING=0
  last_link=""
  if [ -e .ai/_incoming ] || [ -L .ai/_incoming ]; then
    SKIP_INCOMING=1
    log "  skip (exists): .ai/_incoming"
  fi
  ( cd "$SRC/template" && find .ai -type f -print ) | while IFS= read -r rel; do
    # npm renames any shipped `.gitignore` to `.npmignore` on install, so the
    # template ships ignore files as `gitignore` (no dot); restore the dot here.
    case "$rel" in
      */gitignore) dest="./$(dirname -- "$rel")/.gitignore" ;;
      *) dest="./$rel" ;;
    esac
    disp="${dest#./}"
    case "$disp" in
      .ai/_incoming/*) if [ "$SKIP_INCOMING" -eq 1 ]; then continue; fi ;;
    esac
    # A link inside .ai/ can point anywhere, also in a project somebody else made:
    # nothing is ever written through one (cli.js: isLink in scaffold.js). A linked
    # folder is logged once; find lists a folder's files together.
    case "$disp" in
      .ai/*/*)
        folder="${disp#.ai/}"; folder=".ai/${folder%%/*}"
        if [ -L "$folder" ]; then
          [ "$folder" = "$last_link" ] || log "  skip (link): $folder"
          last_link="$folder"
          continue
        fi ;;
    esac
    case "$disp" in
      */README.md) if [ -L "$dest" ]; then log "  skip (link): $disp"; continue; fi ;;
    esac
    if [ -e "$dest" ] || [ -L "$dest" ]; then
      log "  skip (exists): $disp"
    elif [ "$DRY" -eq 1 ]; then
      log "  would add: $disp"
    else
      mkdir -p "$(dirname -- "$dest")"
      cp "$SRC/template/$rel" "$dest"
      log "  add: $disp"
    fi
  done
}

log "Installing .ai/ scaffold…"
# A .ai that is a link itself belongs to wherever the folder really is: nothing is
# changed through it (cli.js: skipLinked in scaffold.js).
if [ -L .ai ]; then
  # shellcheck disable=SC1007
  real=$(CDPATH= cd -- .ai 2>/dev/null && pwd -P) || real=$(readlink .ai)
  case "$real" in
    .ai|*/.ai) advice='run dot-ai where the real folder is' ;;
    *) advice='make .ai the real folder and link the other place to it' ;;
  esac
  log "  skip (link): .ai -> $(printable "$real") — $advice"
else
  scaffold
fi

# Scaffold-only: stop here, no MD or settings work.
if [ "$NO_MD" -eq 1 ]; then
  log "Scaffold only (--no-md) — skipping agent config and settings."
  log "Done."
  exit 0
fi

# Interactive selection if no flags and a tty is available.
if [ "$ANY_FLAG" -eq 0 ]; then
  if [ -r /dev/tty ]; then
    log ""
    log "Wire the convention into which agent config files?"
    log "  [1] CLAUDE.md  [2] GEMINI.md  [3] AGENTS.md  [a] all  [n] none"
    printf 'Select (e.g. "1 3" or "a"): ' >&2
    read -r ans </dev/tty || ans="n"
    case "$ans" in *a*|*A*) DO_CLAUDE=1; DO_GEMINI=1; DO_CODEX=1 ;; esac
    case "$ans" in *1*) DO_CLAUDE=1 ;; esac
    case "$ans" in *2*) DO_GEMINI=1 ;; esac
    case "$ans" in *3*) DO_CODEX=1 ;; esac
    if [ "$DO_CLAUDE" -eq 1 ] || [ "$DO_GEMINI" -eq 1 ] || [ "$DO_CODEX" -eq 1 ]; then
      printf 'Write to local or global config? [l] local  [g] global: ' >&2
      read -r gans </dev/tty || gans="l"
      case "$gans" in [Gg]*) GLOBAL=1 ;; esac
    fi
  else
    log "No tty and no flags — skipping agent wiring."
    log "Re-run with --claude / --gemini / --codex / --all to wire config files."
  fi
fi

# --global with no tool selected does nothing useful — tell the user.
if [ "$GLOBAL" -eq 1 ] && [ "$DO_CLAUDE" -eq 0 ] && [ "$DO_GEMINI" -eq 0 ] && [ "$DO_CODEX" -eq 0 ]; then
  log "Note: --global has no effect without a tool flag (--claude/--gemini/--codex/--all)."
  log "Re-run with a tool flag to write to the global config."
fi

# Decide whether to also point plan-mode output at .ai/plans (default yes).
# Flagged / non-interactive runs default to yes; pass --no-plans to skip.
WANT_PLANS=1
if [ "$NO_PLANS" -eq 1 ]; then
  WANT_PLANS=0
elif [ "$ANY_FLAG" -eq 0 ] && [ -r /dev/tty ] \
     && { [ "$DO_CLAUDE" -eq 1 ] || [ "$DO_GEMINI" -eq 1 ] || [ "$DO_CODEX" -eq 1 ]; }; then
  printf 'Also set plansDirectory to .ai/plans in local settings? [Y/n]: ' >&2
  read -r pans </dev/tty || pans=""
  case "$pans" in [Nn]*) WANT_PLANS=0 ;; esac
fi

# May $1, a file of the project, be opened? Yes if it is missing or a regular file (or a
# link to one) of at most 5 MB; otherwise says why not. Opening a FIFO or a device
# could wait or read forever. Mirrors project-file.js.
readable() {
  [ -e "$1" ] || return 0
  if [ ! -f "$1" ]; then log "  skip (not a regular file): $1"; return 1; fi
  size=$(wc -c < "$1") || exit 1
  if [ "$((size))" -gt 5242880 ]; then log "  skip (too large): $1"; return 1; fi
}

# Resolve an MD target: project-local by default, or under $HOME when --global.
# $1 = filename (CLAUDE.md), $2 = global subdir (.claude)
md_target() {
  if [ "$GLOBAL" -eq 1 ]; then printf '%s/%s/%s' "$HOME" "$2" "$1"; else printf '%s' "$1"; fi
}

# Codex global config honors $CODEX_HOME (default ~/.codex).
codex_target() {
  if [ "$GLOBAL" -eq 1 ]; then printf '%s/AGENTS.md' "${CODEX_HOME:-$HOME/.codex}"; else printf 'AGENTS.md'; fi
}

# Structure check: the file's marker lines (after CR-strip, a BOM strip on
# record 1 only, and ws-trim) must form well-formed, non-nested BEGIN/END pairs
# — no END before its BEGIN, no BEGIN nested inside an open block, and at least
# one complete pair. Must match markers.js's scan exactly (same normalization
# order, same state machine). On success prints the pair count so inject() can
# warn about duplicate blocks.
BOM=$(printf '\357\273\277')
# For all three awk programs, which pass -v bom: norm() is the record without a
# trailing CR, a BOM (first record only) and leading blanks, and is() compares it with
# a marker, allowing trailing blanks. Trimming those with /[ \t]+$/ would be quadratic.
# shellcheck disable=SC2016  # $0 is awk's
AWK_LIB='
  function norm(rec,   l) { l=$0; sub(/\r$/,"",l); if (rec==1 && index(l,bom)==1) l=substr(l,4); sub(/^[ \t]+/,"",l); return l }
  function is(l, m) { return substr(l,1,length(m))==m && substr(l,length(m)+1) ~ /^[ \t]*$/ }
'
block_ok() { LC_ALL=C awk -v b="$BEGIN" -v e="$END" -v bom="$BOM" "$AWK_LIB"'{l=norm(NR)} is(l,b) {if(inb){bad=1; exit} inb=1; next} is(l,e) {if(!inb){bad=1; exit} inb=0; n++} END{if (bad||inb||n==0) exit 1; print n}' "$1"; }

# Print $1's rules version if it is newer than $2's (the shipped block): the highest
# exact `<!-- .ai-version x.y.z -->` line inside each file's blocks, compared as
# numbers. Only for files block_ok accepts. Mirrors version-line.js.
newer_rules() { LC_ALL=C awk -v b="$BEGIN" -v e="$END" -v bom="$BOM" "$AWK_LIB"'
  function gt(x, y,   p, q, i) { split(x,p,"."); split(y,q,"."); for (i=1;i<=3;i++) if (p[i]+0 != q[i]+0) return (p[i]+0 > q[i]+0); return 0 }
  FNR==1 {f++; inb=0}
  {l=norm(FNR)}
  is(l,b) {inb=1; next}
  is(l,e) {inb=0; next}
  inb && l ~ /^<!-- \.ai-version [0-9]+\.[0-9]+\.[0-9]+ -->[ \t]*$/ {
    sub(/^<!-- \.ai-version /,"",l); sub(/ -->.*$/,"",l); if (!(f in v) || gt(l,v[f])) v[f]=l
  }
  END { if ((1 in v) && (!(2 in v) || gt(v[1],v[2]))) print v[1] }
' "$1" "$2"; }

# 2) Inject the block into a single file (append, or replace existing block).
# The block is read from a file via awk getline — BSD/macOS awk rejects multi-line
# values passed with -v, and getline also handles a block that isn't at EOF.
inject() {
  target="$1"
  readable "$target" || return 0
  bf=$(mktemp)
  printf '%s\n%s\n\n%s\n' "$BEGIN" "$(cat "$SRC/agent-instructions.md")" "$END" > "$bf"
  if [ -f "$target" ] && grep -qF "$BEGIN" "$target"; then
    if ! nblocks=$(block_ok "$target"); then
      rm -f "$bf"
      log "  warning: $target has an incomplete or malformed convention block — not modified"
      return 0
    fi
    if [ "$nblocks" -gt 1 ]; then
      log "  warning: $nblocks convention blocks in $target — remove the extras by hand"
    fi
    newer=$(newer_rules "$target" "$bf")
    if [ -n "$newer" ]; then
      rm -f "$bf"
      log "  skip: $target has newer rules ($newer) — upgrade dot-ai"
      return 0
    fi
    tmp=$(mktemp)
    LC_ALL=C awk -v b="$BEGIN" -v e="$END" -v bf="$bf" -v bom="$BOM" "$AWK_LIB"'
      {l=norm(NR)}
      is(l,b) {if (NR==1 && index($0,bom)==1) printf "%s", bom; while ((getline line < bf) > 0) print line; close(bf); skip=1; next}
      is(l,e) {skip=0; next}
      skip!=1 {print}
    ' "$target" > "$tmp"
    if cmp -s "$tmp" "$target"; then
      rm -f "$tmp" "$bf"; log "  unchanged: $target"; return 0
    fi
    if [ ! -s "$tmp" ]; then
      log "Error: could not update the block in $target — not modified"
      exit 1
    fi
    if [ "$DRY" -eq 1 ]; then
      rm -f "$tmp" "$bf"; log "  would inject convention block -> $target"; return 0
    fi
    # Not mv: that would replace a linked file, and lose the file's mode.
    cat "$tmp" > "$target"
    rm -f "$tmp"
    log "  updated block in: $target"
  else
    if [ "$DRY" -eq 1 ]; then
      rm -f "$bf"; log "  would inject convention block -> $target"; return 0
    fi
    mkdir -p "$(dirname -- "$target")"
    if [ -f "$target" ]; then
      # Match cli.js: ensure one trailing newline, then a blank separator line.
      # Add a newline unless the file is non-empty and already ends in one
      # (empty files need it too, to match cli.js).
      if [ ! -s "$target" ] || [ -n "$(tail -c1 "$target" 2>/dev/null)" ]; then
        printf '\n' >> "$target"
      fi
      printf '\n' >> "$target"
    fi
    cat "$bf" >> "$target"
    log "  appended block to: $target"
  fi
  rm -f "$bf"
}

[ "$DO_CLAUDE" -eq 1 ] && inject "$(md_target CLAUDE.md .claude)"
[ "$DO_GEMINI" -eq 1 ] && inject "$(md_target GEMINI.md .gemini)"
[ "$DO_CODEX" -eq 1 ] && inject "$(codex_target)"

# 3) Merge a single (possibly nested, dot-delimited) key into a JSON settings
# file without clobbering existing keys. Needs jq, node, or python3; if none is
# available we skip rather than risk corrupting the file with naive text edits.
JSON_ENGINE=""
if command -v jq >/dev/null 2>&1; then JSON_ENGINE=jq
elif command -v node >/dev/null 2>&1; then JSON_ENGINE=node
elif command -v python3 >/dev/null 2>&1; then JSON_ENGINE=python3
fi

merge_json() {
  f="$1"; key="$2"; val="$3"
  readable "$f" || return 0
  if [ "$DRY" -eq 1 ]; then
    log "  would set $key=$val in: $f"
    return 0
  fi
  if [ -n "$JSON_ENGINE" ]; then
    mkdir -p "$(dirname -- "$f")"
    [ -s "$f" ] || printf '{}\n' > "$f"
  fi
  case "$JSON_ENGINE" in
    jq)
      # -s: the file must hold one value (none, if it is blank, counts as {}).
      kind=$(jq -rs 'if length == 0 then "object" elif length == 1 then (.[0] | type) else "invalid" end' "$f" 2>/dev/null) \
        || kind=invalid
      tmp=$(mktemp)
      if [ "$kind" != object ] && [ "$kind" != invalid ]; then
        log "  skip (not a JSON object): $f"
      elif [ "$kind" = object ] && jq -s --arg v "$val" "(.[0] // {}) | .$key = \$v" "$f" > "$tmp" 2>/dev/null && [ -s "$tmp" ]; then
        cat "$tmp" > "$f" # in place, as in inject
        log "  set $key=$val in: $f"
      else
        log "  skip (invalid JSON): $f"
      fi
      rm -f "$tmp"
      ;;
    node)
      node - "$f" "$key" "$val" <<'NODE'
const fs = require('fs');
const [f, key, val] = process.argv.slice(2);
let d = {};
try { const r = fs.readFileSync(f, 'utf8').trim(); if (r) d = JSON.parse(r); }
catch { console.error('  skip (invalid JSON): ' + f); process.exit(0); }
if (typeof d !== 'object' || d === null || Array.isArray(d)) { console.error('  skip (not a JSON object): ' + f); process.exit(0); }
let o = d; const ks = key.split('.');
for (let i = 0; i < ks.length - 1; i++) {
  if (typeof o[ks[i]] !== 'object' || o[ks[i]] === null) o[ks[i]] = {};
  o = o[ks[i]];
}
o[ks[ks.length - 1]] = val;
fs.writeFileSync(f, JSON.stringify(d, null, 2) + '\n');
console.error('  set ' + key + '=' + val + ' in: ' + f);
NODE
      ;;
    python3)
      python3 - "$f" "$key" "$val" <<'PY'
import json, sys
f, key, val = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    s = open(f).read().strip()
    d = json.loads(s) if s else {}
except Exception:
    sys.stderr.write('  skip (invalid JSON): %s\n' % f); sys.exit(0)
if not isinstance(d, dict):
    sys.stderr.write('  skip (not a JSON object): %s\n' % f); sys.exit(0)
o = d; ks = key.split('.')
for k in ks[:-1]:
    if not isinstance(o.get(k), dict): o[k] = {}
    o = o[k]
o[ks[-1]] = val
open(f, 'w').write(json.dumps(d, indent=2) + '\n')
sys.stderr.write('  set %s=%s in: %s\n' % (key, val, f))
PY
      ;;
    *)
      log "  skip plans setting ($f): need jq, node, or python3 to merge JSON safely."
      ;;
  esac
}

# 4) Point each selected tool's plan-mode output at .ai/plans (local-scoped).
if [ "$WANT_PLANS" -eq 1 ] && { [ "$DO_CLAUDE" -eq 1 ] || [ "$DO_GEMINI" -eq 1 ] || [ "$DO_CODEX" -eq 1 ]; }; then
  [ "$DO_CLAUDE" -eq 1 ] && merge_json ".claude/settings.local.json" "plansDirectory" ".ai/plans"
  if [ "$DO_GEMINI" -eq 1 ]; then
    merge_json ".gemini/settings.json" "general.plan.directory" ".ai/plans"
    if [ "$DRY" -eq 0 ]; then
      log "  note: Gemini also needs a policy allowing writes to .ai/plans —"
      log "        add a rule under ~/.gemini/policies (not done automatically)."
    fi
  fi
  [ "$DO_CODEX" -eq 1 ] && log "  note: Codex has no plans-directory setting; skipping."
fi

log "Done."
