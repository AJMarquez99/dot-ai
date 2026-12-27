#!/bin/sh
# Verifies both installers: scaffold copy, non-clobber, block append + idempotent replace.
set -eu
# shellcheck disable=SC1007  # 'CDPATH= cd' is the intentional idiom to neutralize CDPATH
REPO_ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }
pass() { printf 'ok: %s\n' "$*"; }

run_case() {
  name="$1"; shift
  runner="$1"; shift   # command prefix, e.g. "sh $REPO_ROOT/install.sh" or "node $REPO_ROOT/bin/cli.js"
  work=$(mktemp -d); cd "$work"

  # Pre-existing CLAUDE.md with user content + a sentinel that must survive.
  printf '# My instructions\nKEEP-ME\n' > CLAUDE.md
  # Pre-existing Claude settings with a key the JSON merge must preserve.
  mkdir -p .claude
  printf '{ "existingKey": "keep" }\n' > .claude/settings.local.json

  $runner --claude
  [ -f .ai/README.md ] || fail "$name: .ai/README.md not created"
  [ "$(find .ai -type d | wc -l | tr -d ' ')" -ge 12 ] || fail "$name: missing folders"
  [ -f .ai/.gitignore ] || fail "$name: .ai/.gitignore not created"
  grep -qF '_*' .ai/.gitignore || fail "$name: .ai/.gitignore missing _* local-prefix rule"
  [ -e .ai/gitignore ] && fail "$name: undotted .ai/gitignore leaked into project"
  grep -qF 'KEEP-ME' CLAUDE.md || fail "$name: clobbered existing content"
  grep -qF '<!-- BEGIN .ai-convention -->' CLAUDE.md || fail "$name: block not appended"

  # Plans setting: merged in, existing key preserved, still valid JSON.
  grep -qF '.ai/plans' .claude/settings.local.json || fail "$name: plansDirectory not set"
  grep -qF 'existingKey' .claude/settings.local.json || fail "$name: JSON merge clobbered existing key"
  node -e 'JSON.parse(require("fs").readFileSync(".claude/settings.local.json","utf8"))' \
    || fail "$name: settings.local.json is not valid JSON"

  # Idempotency: second run must not duplicate the block.
  $runner --claude
  count=$(grep -cF '<!-- BEGIN .ai-convention -->' CLAUDE.md)
  [ "$count" -eq 1 ] || fail "$name: block duplicated ($count)"

  # Non-clobber: editing a scaffold file then re-running leaves the edit intact.
  echo "EDITED" >> .ai/knowledge/README.md
  $runner --claude
  grep -qF 'EDITED' .ai/knowledge/README.md || fail "$name: scaffold file clobbered"

  cd /; rm -rf "$work"
  pass "$name"
}

# Plans setting: Gemini uses the nested key; --no-plans skips writing settings.
plans_case() {
  name="$1"; shift
  runner="$1"; shift
  work=$(mktemp -d); cd "$work"

  $runner --gemini
  grep -qF '.ai/plans' .gemini/settings.json || fail "$name: gemini plan dir not set"
  node -e 'const s=JSON.parse(require("fs").readFileSync(".gemini/settings.json","utf8")); if(s.general.plan.directory!==".ai/plans")process.exit(1)' \
    || fail "$name: gemini general.plan.directory wrong"

  cd /; rm -rf "$work"; work=$(mktemp -d); cd "$work"
  $runner --claude --no-plans
  [ -f .claude/settings.local.json ] && fail "$name: --no-plans still wrote settings"
  grep -qF '<!-- BEGIN .ai-convention -->' CLAUDE.md || fail "$name: --no-plans suppressed MD injection"

  cd /; rm -rf "$work"
  pass "$name (plans)"
}

# Scaffold-only: --no-md drops dirs+READMEs and touches nothing else.
scaffold_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  $runner --no-md
  [ -f .ai/README.md ] || fail "$name: scaffold not created"
  [ "$(find .ai -type d | wc -l | tr -d ' ')" -ge 12 ] || fail "$name: missing folders"
  [ -e CLAUDE.md ] && fail "$name: --no-md created CLAUDE.md"
  [ -e .claude/settings.local.json ] && fail "$name: --no-md wrote settings"
  [ -e .gemini/settings.json ] && fail "$name: --no-md wrote gemini settings"
  cd /; rm -rf "$work"
  pass "$name (scaffold-only)"
}

# Contradiction guard: --no-md with an MD target flag must exit non-zero.
guard_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  if $runner --no-md --claude >/dev/null 2>&1; then
    cd /; rm -rf "$work"
    fail "$name: --no-md --claude should have exited non-zero"
  fi
  cd /; rm -rf "$work"
  pass "$name (guard)"
}

# Global MD target: --global writes the block to $HOME config, not local; idempotent.
global_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); fakehome=$(mktemp -d); cd "$work"
  HOME="$fakehome" $runner --claude --global
  [ -f "$fakehome/.claude/CLAUDE.md" ] || fail "$name: global CLAUDE.md not created"
  grep -qF '<!-- BEGIN .ai-convention -->' "$fakehome/.claude/CLAUDE.md" \
    || fail "$name: block not written to global CLAUDE.md"
  [ -e CLAUDE.md ] && fail "$name: --global also created a local CLAUDE.md"
  [ -f .ai/README.md ] || fail "$name: scaffold not created"
  # Idempotent: second global run must not duplicate the block.
  HOME="$fakehome" $runner --claude --global
  count=$(grep -cF '<!-- BEGIN .ai-convention -->' "$fakehome/.claude/CLAUDE.md")
  [ "$count" -eq 1 ] || fail "$name: global block duplicated ($count)"
  # Plans setting must stay project-local (in $work), never in the global home.
  [ -f "$work/.claude/settings.local.json" ] || fail "$name: plans setting not written to local work dir"
  [ -e "$fakehome/.claude/settings.local.json" ] && fail "$name: --global wrote plans setting into fakehome"
  cd /; rm -rf "$work" "$fakehome"
  pass "$name (global)"
}

# --global with no tool flag: scaffold only, no MD, prints a hint, exits 0.
bare_global_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  out=$($runner --global 2>&1)
  [ -f .ai/README.md ] || fail "$name: scaffold not created"
  [ -e CLAUDE.md ] && fail "$name: --global alone created CLAUDE.md"
  printf '%s\n' "$out" | grep -qi 'no effect without a tool flag' \
    || fail "$name: --global alone printed no hint"
  cd /; rm -rf "$work"
  pass "$name (bare-global)"
}

# --help prints usage to stdout and exits 0; --version prints the package version.
help_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  out=$($runner --help) || fail "$name: --help exited non-zero"
  printf '%s\n' "$out" | grep -qF 'Usage: dot-ai' || fail "$name: --help missing usage"
  printf '%s\n' "$out" | grep -qF -- '--dry-run' || fail "$name: --help missing flags"
  [ -e .ai ] && fail "$name: --help created files"
  cd /; rm -rf "$work"
  pass "$name (help)"
}

version_case() {
  name="$1"; shift; runner="$1"; shift
  want=$(node -e 'process.stdout.write(require("'"$REPO_ROOT"'/package.json").version)') \
    || fail "$name: could not read version from package.json"
  work=$(mktemp -d); cd "$work"
  got=$($runner --version) || fail "$name: --version exited non-zero"
  [ "$got" = "$want" ] || fail "$name: --version got '$got' want '$want'"
  [ -e .ai ] && fail "$name: --version created files"
  cd /; rm -rf "$work"
  pass "$name (version)"
}

# --dry-run previews everything and writes nothing.
dryrun_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  out=$($runner --all --dry-run 2>&1) || fail "$name: --dry-run exited non-zero"
  printf '%s\n' "$out" | grep -qiF 'would' || fail "$name: --dry-run printed no 'would' preview"
  [ -e .ai ] && fail "$name: --dry-run created .ai"
  [ -e CLAUDE.md ] && fail "$name: --dry-run created CLAUDE.md"
  [ -e .claude ] && fail "$name: --dry-run created .claude"
  [ -e .gemini ] && fail "$name: --dry-run created .gemini"
  cd /; rm -rf "$work"
  pass "$name (dry-run)"
}

# --codex --global honors $CODEX_HOME (default ~/.codex).
codex_home_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); ch=$(mktemp -d); cd "$work"
  CODEX_HOME="$ch" $runner --codex --global --no-plans >/dev/null 2>&1
  [ -f "$ch/AGENTS.md" ] || fail "$name: --codex --global ignored CODEX_HOME"
  grep -qF '<!-- BEGIN .ai-convention -->' "$ch/AGENTS.md" || fail "$name: block not in \$CODEX_HOME/AGENTS.md"
  [ -e AGENTS.md ] && fail "$name: --codex --global also wrote a local AGENTS.md"
  cd /; rm -rf "$work" "$ch"
  pass "$name (codex-home)"
}

# --dry-run combined with --no-md / --no-plans writes nothing and previews correctly.
dryrun_combo_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  out=$($runner --no-md --dry-run 2>&1) || fail "$name: --no-md --dry-run exited non-zero"
  printf '%s\n' "$out" | grep -qiF 'would add' || fail "$name: --no-md --dry-run printed no scaffold preview"
  [ -e .ai ] && fail "$name: --no-md --dry-run created .ai"
  cd /; rm -rf "$work"; work=$(mktemp -d); cd "$work"
  out=$($runner --claude --no-plans --dry-run 2>&1) || fail "$name: --no-plans --dry-run exited non-zero"
  [ -e .ai ] && fail "$name: --no-plans --dry-run created .ai"
  [ -e CLAUDE.md ] && fail "$name: --no-plans --dry-run created CLAUDE.md"
  printf '%s\n' "$out" | grep -qiF 'would set' && fail "$name: --no-plans --dry-run previewed a plans write"
  printf '%s\n' "$out" | grep -qiF 'would inject' || fail "$name: --no-plans --dry-run printed no inject preview"
  cd /; rm -rf "$work"
  pass "$name (dry-run combos)"
}

# A current convention block is neither rewritten nor previewed as an inject (#3).
unchanged_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  $runner --claude --no-plans >/dev/null 2>&1
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1)
  printf '%s\n' "$out" | grep -qE 'unchanged: .*CLAUDE\.md' || fail "$name: re-run did not report unchanged"
  printf '%s\n' "$out" | grep -qF 'updated block in' && fail "$name: re-run rewrote a current block"
  cmp -s CLAUDE.md before.md || fail "$name: current block was modified"
  out=$($runner --claude --no-plans --dry-run 2>&1)
  printf '%s\n' "$out" | grep -qE 'unchanged: .*CLAUDE\.md' || fail "$name: dry-run on a current block did not say unchanged"
  printf '%s\n' "$out" | grep -qF 'would inject' && fail "$name: dry-run previewed an inject into a current block"
  printf '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n' > CLAUDE.md
  out=$($runner --claude --no-plans --dry-run 2>&1)
  printf '%s\n' "$out" | grep -qF 'would inject' || fail "$name: dry-run on a stale block did not preview the inject"
  cd /; rm -rf "$work"
  pass "$name (unchanged block)"
}

# CRLF stale block (#1): a stale block in a CRLF file must be detected as stale
# (not falsely reported unchanged) and updated in place, preserving the CRLF
# trailer content; a second run then reports unchanged.
crlf_stale_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\r\n<!-- BEGIN .ai-convention -->\r\nOLD\r\n<!-- END .ai-convention -->\r\nKEEP\r\n' > CLAUDE.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: CRLF stale block run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'updated block in' || fail "$name: CRLF stale block not updated"
  node -e '
    const c = require("fs").readFileSync("CLAUDE.md", "utf8");
    if (c.includes("OLD")) { console.error("stale OLD body still present"); process.exit(1); }
    if (!c.endsWith("KEEP\r\n")) { console.error("KEEP\\r trailer not preserved"); process.exit(1); }
  ' || fail "$name: CRLF stale block content wrong after update"
  out=$($runner --claude --no-plans 2>&1) || fail "$name: CRLF block re-run exited non-zero"
  printf '%s\n' "$out" | grep -qE 'unchanged: .*CLAUDE\.md' || fail "$name: CRLF block re-run did not report unchanged"
  cd /; rm -rf "$work"
  pass "$name (crlf stale block)"
}

# CRLF stale block byte parity: same CRLF stale input, both installers must produce
# byte-identical output (regression guard for CR-stripped marker matching, #1).
crlf_stale_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# t\r\n<!-- BEGIN .ai-convention -->\r\nOLD\r\n<!-- END .ai-convention -->\r\nKEEP\r\n' > "$a/CLAUDE.md"
  printf '# t\r\n<!-- BEGIN .ai-convention -->\r\nOLD\r\n<!-- END .ai-convention -->\r\nKEEP\r\n' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "CRLF stale block parity: install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  pass "CRLF stale block parity"
}

# BEGIN marker with no END (#3, data loss guard): must not modify the file —
# just warn and exit 0, in a real run and in --dry-run.
begin_no_end_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\nAFTER\n' > CLAUDE.md
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: BEGIN-without-END run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: BEGIN-without-END file was modified"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: no warning for BEGIN-without-END"
  out=$($runner --claude --no-plans --dry-run 2>&1) || fail "$name: BEGIN-without-END dry-run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: BEGIN-without-END dry-run modified the file"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: dry-run did not warn for BEGIN-without-END"
  printf '%s\n' "$out" | grep -qF 'would inject' && fail "$name: dry-run previewed an inject for BEGIN-without-END"
  cd /; rm -rf "$work"
  pass "$name (begin-no-end)"
}

# (#4) A marker counts only as a *whole* line — trailing spaces/tabs after a
# marker, or leading indentation before one, must not confuse the parity
# guard: (a) trailing space after END still replaces the block correctly;
# (b) leading indentation before BEGIN still replaces the block correctly.
trailing_space_end_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention --> \nAFTER\n' > CLAUDE.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: trailing-space-END run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'updated block in' || fail "$name: trailing-space-END block not updated"
  grep -qF 'OLD' CLAUDE.md && fail "$name: trailing-space-END stale body not replaced"
  grep -qF 'AFTER' CLAUDE.md || fail "$name: trailing-space-END lost content after the block"
  cd /; rm -rf "$work"
  pass "$name (trailing space after END)"
}

indented_begin_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n  <!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\nAFTER\n' > CLAUDE.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: indented-BEGIN run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'updated block in' || fail "$name: indented-BEGIN block not updated"
  grep -qF 'OLD' CLAUDE.md && fail "$name: indented-BEGIN stale body not replaced"
  grep -qF 'AFTER' CLAUDE.md || fail "$name: indented-BEGIN lost content after the block"
  cd /; rm -rf "$work"
  pass "$name (indented BEGIN)"
}

# (c) BEGIN present only inline in prose, with no marker line at all: not a
# real block — must not modify the file, just warn and exit 0.
inline_marker_prose_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf 'see <!-- BEGIN .ai-convention --> here\nAFTER\n' > CLAUDE.md
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: inline-marker-prose run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: inline-marker-prose file was modified"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: no warning for inline-marker-prose"
  cd /; rm -rf "$work"
  pass "$name (inline marker prose)"
}

# Cross-runner byte parity for the whole-line marker predicate (#4): identical
# trailing-space/indented-marker input must produce byte-identical output.
malformed_marker_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention --> \nAFTER\n' > "$a/CLAUDE.md"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention --> \nAFTER\n' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "malformed marker parity (trailing space after END): install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# t\n  <!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\nAFTER\n' > "$a/CLAUDE.md"
  printf '# t\n  <!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\nAFTER\n' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "malformed marker parity (indented BEGIN): install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  pass "malformed marker parity (trailing space / indentation)"
}

# (#5) An END line before its matching BEGIN is structurally invalid — the
# marker-presence check alone (round 2) missed this; the structure scan must
# catch it: warn, leave the file untouched, in a real run and --dry-run.
end_before_begin_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- END .ai-convention -->\nOLD\n<!-- BEGIN .ai-convention -->\nAFTER\n' > CLAUDE.md
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: END-before-BEGIN run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: END-before-BEGIN file was modified"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: no warning for END-before-BEGIN"
  out=$($runner --claude --no-plans --dry-run 2>&1) || fail "$name: END-before-BEGIN dry-run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: END-before-BEGIN dry-run modified the file"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: dry-run did not warn for END-before-BEGIN"
  cd /; rm -rf "$work"
  pass "$name (end-before-begin)"
}

# (#5) A BEGIN nested inside an already-open block is structurally invalid —
# must not modify the file, just warn and exit 0.
nested_begin_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- BEGIN .ai-convention -->\nMORE\n<!-- END .ai-convention -->\nAFTER\n' > CLAUDE.md
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: nested-BEGIN run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: nested-BEGIN file was modified"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: no warning for nested-BEGIN"
  cd /; rm -rf "$work"
  pass "$name (nested begin)"
}

# (#5) Two well-formed stale blocks: both must be replaced, not just the
# first — a real requirement once the guard validates structure instead of
# assuming a single block exists.
two_blocks_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD1\n<!-- END .ai-convention -->\nMID\n<!-- BEGIN .ai-convention -->\nOLD2\n<!-- END .ai-convention -->\nAFTER\n' > CLAUDE.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: two-blocks run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'updated block in' || fail "$name: two-blocks not updated"
  grep -qF 'OLD1' CLAUDE.md && fail "$name: first stale block body not replaced"
  grep -qF 'OLD2' CLAUDE.md && fail "$name: second stale block body not replaced"
  grep -qF 'MID' CLAUDE.md || fail "$name: content between blocks lost"
  grep -qF 'AFTER' CLAUDE.md || fail "$name: content after the second block lost"
  [ "$(grep -cF '<!-- BEGIN .ai-convention -->' CLAUDE.md)" -eq 2 ] || fail "$name: expected two BEGIN markers after replace"
  cd /; rm -rf "$work"
  pass "$name (two blocks)"
}

two_blocks_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD1\n<!-- END .ai-convention -->\nMID\n<!-- BEGIN .ai-convention -->\nOLD2\n<!-- END .ai-convention -->\nAFTER\n' > "$a/CLAUDE.md"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD1\n<!-- END .ai-convention -->\nMID\n<!-- BEGIN .ai-convention -->\nOLD2\n<!-- END .ai-convention -->\nAFTER\n' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "two blocks parity: install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  pass "two blocks parity"
}

# (#5) END as the very last line, with no trailing newline on the file: both
# runners must still recognize and replace the block, and end the file with a
# newline after the (new) block's last line.
end_no_trailing_newline_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->' > CLAUDE.md   # no trailing newline
  out=$($runner --claude --no-plans 2>&1) || fail "$name: END-no-trailing-newline run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'updated block in' || fail "$name: END-no-trailing-newline not updated"
  grep -qF 'OLD' CLAUDE.md && fail "$name: END-no-trailing-newline stale body not replaced"
  node -e '
    const c = require("fs").readFileSync("CLAUDE.md", "utf8");
    if (!c.endsWith("\n")) { console.error("file does not end with a newline"); process.exit(1); }
  ' || fail "$name: END-no-trailing-newline did not end with a newline"
  cd /; rm -rf "$work"
  pass "$name (end no trailing newline)"
}

end_no_trailing_newline_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->' > "$a/CLAUDE.md"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "END no-trailing-newline parity: install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  pass "END no-trailing-newline parity"
}

# (#5, minor) An END line corrupted with a lone \r followed by a space is not
# a valid marker line in either runner now that neither treats a bare \r as a
# line terminator (that was the old JS regex-with-'m'-flag quirk) — both must
# agree it's malformed and leave the file untouched.
end_cr_space_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\r \nAFTER\n' > CLAUDE.md
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: END-CR-space run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: END-CR-space file was modified"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: no warning for END-CR-space"
  cd /; rm -rf "$work"
  pass "$name (end cr space)"
}

# A UTF-8 BOM on record 1 before BEGIN is tolerated (stripped for comparison
# only) and preserved as the file's first bytes after the block is refreshed.
bom_marker_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '\357\273\277<!-- BEGIN .ai-convention -->\nBODY\n<!-- END .ai-convention -->\n' > CLAUDE.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: BOM-marker run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'updated block in' || fail "$name: BOM-prefixed block not refreshed"
  grep -qF 'BODY' CLAUDE.md && fail "$name: stale body survived"
  [ "$(head -c3 CLAUDE.md | od -An -tx1 | tr -d ' \n')" = "efbbbf" ] || fail "$name: BOM not preserved"
  [ "$(grep -cF '<!-- BEGIN .ai-convention -->' CLAUDE.md)" -eq 1 ] || fail "$name: expected one block"
  cd /; rm -rf "$work"
  pass "$name (bom marker)"
}

# A BOM before a marker on any later line is still not a marker: malformed.
bom_later_line_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '# t\n<!-- BEGIN .ai-convention -->\nBODY\n\357\273\277<!-- END .ai-convention -->\n' > CLAUDE.md
  cp CLAUDE.md before.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: run exited non-zero"
  cmp -s CLAUDE.md before.md || fail "$name: file was modified"
  printf '%s\n' "$out" | grep -qE 'warning:.*incomplete or malformed convention block' || fail "$name: no malformed warning"
  cd /; rm -rf "$work"
  pass "$name (bom later line)"
}

bom_marker_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  for f in "$a/CLAUDE.md" "$b/CLAUDE.md"; do
    printf '\357\273\277<!-- BEGIN .ai-convention -->\nBODY\n<!-- END .ai-convention -->\nAFTER\n' > "$f"
  done
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "BOM marker parity: install.sh vs cli.js differ"
  # Non-marker BOM first line must also come out identical.
  for f in "$a/CLAUDE.md" "$b/CLAUDE.md"; do
    printf '\357\273\277# t\n<!-- BEGIN .ai-convention -->\nBODY\n<!-- END .ai-convention -->\n' > "$f"
  done
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "BOM title parity: install.sh vs cli.js differ"
  [ "$(head -c3 "$a/CLAUDE.md" | od -An -tx1 | tr -d ' \n')" = "efbbbf" ] || fail "BOM title: BOM lost"
  rm -rf "$a" "$b"
  pass "BOM marker parity"
}

# Two well-formed blocks: both refreshed AND a duplicate warning, same text.
dup_block_warning_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  printf '<!-- BEGIN .ai-convention -->\nA\n<!-- END .ai-convention -->\nMID\n<!-- BEGIN .ai-convention -->\nB\n<!-- END .ai-convention -->\n' > CLAUDE.md
  out=$($runner --claude --no-plans 2>&1) || fail "$name: run exited non-zero"
  printf '%s\n' "$out" | grep -qF 'warning: 2 convention blocks in CLAUDE.md — remove the extras by hand' \
    || fail "$name: no duplicate-block warning; got: $out"
  out=$($runner --claude --no-plans 2>&1)
  printf '%s\n' "$out" | grep -qF 'warning: 2 convention blocks' || fail "$name: warning missing on unchanged run"
  printf '%s\n' "$out" | grep -qF 'unchanged: CLAUDE.md' || fail "$name: second run not unchanged"
  cd /; rm -rf "$work"
  pass "$name (duplicate warning)"
}

# A single block never warns.
single_block_no_warning_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  out=$($runner --claude --no-plans 2>&1; $runner --claude --no-plans 2>&1)
  printf '%s\n' "$out" | grep -qF 'convention blocks in' && fail "$name: spurious duplicate warning"
  cd /; rm -rf "$work"
  pass "$name (single block, no warning)"
}

end_cr_space_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\r \nAFTER\n' > "$a/CLAUDE.md"
  printf '# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\r \nAFTER\n' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "END CR-space parity: install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  pass "END CR-space parity"
}

# inject() output is byte-identical between the two installers for a target
# that lacks a trailing newline (regression guard for newline separation).
inject_newline_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  printf '# title\nKEEP-ME' > "$a/CLAUDE.md"   # no trailing newline
  printf '# title\nKEEP-ME' > "$b/CLAUDE.md"
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "inject newline parity: install.sh vs cli.js differ"
  rm -rf "$a" "$b"
  c=$(mktemp -d); e=$(mktemp -d)
  : > "$c/CLAUDE.md"; : > "$e/CLAUDE.md"   # empty existing files
  ( cd "$c" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$e" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  diff "$c/CLAUDE.md" "$e/CLAUDE.md" || fail "inject newline parity (empty file): installers differ"
  rm -rf "$c" "$e"
  pass "inject newline parity (no trailing newline)"
}

# A fresh block opens with the version line and closes after a blank line, and the
# two installers write the same bytes.
version_line_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 )
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 )
  cmp "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "version line parity: install.sh vs cli.js differ"
  sed -n 2p "$a/CLAUDE.md" | grep -qE '^<!-- \.ai-version [0-9]+\.[0-9]+\.[0-9]+ -->$' \
    || fail "version line parity: line 2 is not the version line"
  [ -z "$(tail -n 2 "$a/CLAUDE.md" | head -n 1)" ] || fail "version line parity: no blank line before END"
  rm -rf "$a" "$b"
  pass "version line parity"
}

# A block from a newer dot-ai is skipped, not replaced (also with --dry-run).
newer_block_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  for ver in 9.0.0 1.10.0; do
    printf '# t\n<!-- BEGIN .ai-convention -->\n<!-- .ai-version %s -->\nNEWER\n<!-- END .ai-convention -->\nAFTER\n' "$ver" > CLAUDE.md
    cp CLAUDE.md before
    for dry in "" "--dry-run"; do
      # shellcheck disable=SC2086  # $dry is empty or one flag
      out=$($runner --claude --no-plans $dry 2>&1) || fail "$name: newer block exit not 0"
      cmp -s CLAUDE.md before || fail "$name: newer block ($ver) was replaced"
      [ "$(printf '%s\n' "$out" | grep -F 'CLAUDE.md')" = "  skip: CLAUDE.md has newer rules ($ver) — upgrade dot-ai" ] \
        || fail "$name: wrong newer-rules message ($ver $dry): $out"
    done
  done
  cd /; rm -rf "$work"
  pass "$name (newer block skipped)"
}

# Both installers read versions alike: same stderr and same bytes for a newer
# version behind CRLF/indentation, in a second block, or merely looking like one.
newer_block_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  bm='<!-- BEGIN .ai-convention -->'; em='<!-- END .ai-convention -->'
  # Each entry is "<version expected in the skip message, or ->|<file body>".
  for entry in \
    "9.0.0|$bm\r\n \t<!-- .ai-version 9.0.0 --> \r\n$em\r\n" \
    "9.0.0|\357\273\277$bm\n<!-- .ai-version 9.0.0 -->\n$em\n" \
    "9.2.0|$bm\n<!-- .ai-version 0.9.0 -->\n$em\n$bm\n<!-- .ai-version 9.2.0 -->\n$em\n" \
    "9.10.0|$bm\n<!-- .ai-version 9.10.0 -->\n$em\n$bm\n<!-- .ai-version 9.9.0 -->\n$em\n" \
    "-|$bm\n<!-- .ai-version 0.9.0 -->\n$em\n<!-- .ai-version 9.0.0 -->\n" \
    "-|$bm\n<!-- .ai-version 9.0 -->\nsee <!-- .ai-version 9.0.0 -->\n<!-- .ai-version 9.0.0-beta -->\n$em\n"
  do
    want=${entry%%|*}; body=${entry#*|}
    # shellcheck disable=SC2059  # the body is the format, for its escapes
    printf "$body" > "$a/CLAUDE.md"; cp "$a/CLAUDE.md" "$b/CLAUDE.md"
    ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans 2>&1 | grep -F 'CLAUDE.md' > msg )
    ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans 2>&1 | grep -F 'CLAUDE.md' > msg )
    diff "$a/msg" "$b/msg" || fail "newer block parity: stderr differs for $body"
    cmp "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "newer block parity: bytes differ for $body"
    got=$(sed -n 's/.*has newer rules (\([0-9.]*\)).*/\1/p' "$a/msg")
    [ "${got:--}" = "$want" ] || fail "newer block parity: expected $want, got ${got:--} for $body"
  done
  rm -rf "$a" "$b"
  pass "newer block parity"
}

# init inside a .ai/ layer is refused and creates no nested .ai/.ai (#15).
inside_ai_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); mkdir -p "$work/.ai"
  rc=0
  ( cd "$work/.ai" && $runner --no-md >"$work/out" 2>&1 ) || rc=$?
  [ "$rc" -eq 2 ] || fail "$name: init inside .ai/ exited $rc, want 2"
  grep -qF "inside a .ai/ layer" "$work/out" || fail "$name: no inside-.ai/ message"
  [ -e "$work/.ai/.ai" ] && fail "$name: created nested .ai/.ai"
  rm -rf "$work"

  # (final-fix #2) Option parsing happens before the .ai/-layer guard: an
  # unknown flag inside .ai/ must report "Unknown option" (exit 2), the same
  # as outside .ai/ — not the inside-.ai/ message — in both runners.
  work=$(mktemp -d); mkdir -p "$work/.ai"
  rc=0
  ( cd "$work/.ai" && $runner --bogus >"$work/out2" 2>&1 ) || rc=$?
  [ "$rc" -eq 2 ] || fail "$name: --bogus inside .ai/ exited $rc, want 2"
  grep -qF 'Unknown option: --bogus' "$work/out2" || fail "$name: --bogus inside .ai/ did not report Unknown option"
  [ -e "$work/.ai/.ai" ] && fail "$name: --bogus inside .ai/ created nested .ai/.ai"
  rm -rf "$work"

  pass "$name (inside .ai/ refused)"
}

# A symlink either side of the cwd must not let init/sync past the .ai/ guard:
# (a) the LOGICAL cwd ends in .ai via a symlink but the physical target doesn't;
# (b) the PHYSICAL cwd is a real .ai/ but it's reached via a non-.ai symlink name.
inside_ai_symlink_case() {
  name="$1"; shift; runner="$1"; shift

  work=$(mktemp -d); mkdir -p "$work/real"
  ln -s "$work/real" "$work/.ai"
  rc=0
  ( cd "$work/.ai" && $runner --no-md >"$work/out-a" 2>&1 ) || rc=$?
  [ "$rc" -eq 2 ] || fail "$name: symlinked (logical .ai) exited $rc, want 2"
  grep -qF "inside a .ai/ layer" "$work/out-a" || fail "$name: no inside-.ai/ message (logical .ai)"
  [ -e "$work/real/.ai" ] && fail "$name: created nested .ai under the real symlink target"
  rm -rf "$work"

  work=$(mktemp -d); mkdir -p "$work/.ai"
  ln -s "$work/.ai" "$work/alias"
  rc=0
  ( cd "$work/alias" && $runner --no-md >"$work/out-b" 2>&1 ) || rc=$?
  [ "$rc" -eq 2 ] || fail "$name: symlinked (physical .ai) exited $rc, want 2"
  grep -qF "inside a .ai/ layer" "$work/out-b" || fail "$name: no inside-.ai/ message (physical .ai)"
  [ -e "$work/.ai/.ai" ] && fail "$name: created nested .ai/.ai via alias symlink"
  rm -rf "$work"

  pass "$name (symlinked .ai/ refused both directions)"
}

# Guard the npm trap: npm renames .gitignore -> .npmignore on install, so the
# template must ship its ignore files as `gitignore` (no dot), never `.gitignore`.
template_ignore_naming_case() {
  bad=$(cd "$REPO_ROOT" && find template -name '.gitignore' -o -name '.npmignore')
  [ -z "$bad" ] || fail "template ships a dotted ignore file npm will mangle: $bad"
  [ -f "$REPO_ROOT/template/.ai/gitignore" ] || fail "template/.ai/gitignore missing"
  [ -f "$REPO_ROOT/template/.ai/context/gitignore" ] || fail "template/.ai/context/gitignore missing"
  pass "template ships undotted gitignore files"
}

# .ai/_incoming/ is scaffolded once; a second run adds and changes nothing.
incoming_fresh_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  $runner --no-md >/dev/null 2>&1 || fail "$name: first run exited non-zero"
  [ -f .ai/_incoming/README.md ] || fail "$name: .ai/_incoming/README.md not created"
  [ -f .ai/_incoming/.gitignore ] || fail "$name: .ai/_incoming/.gitignore not created"
  [ -e .ai/_incoming/gitignore ] && fail "$name: undotted .ai/_incoming/gitignore leaked"
  cp -R .ai/_incoming before
  out=$($runner --no-md 2>&1) || fail "$name: second run exited non-zero"
  [ "$(printf '%s\n' "$out" | grep -F '_incoming')" = "  skip (exists): .ai/_incoming" ] \
    || fail "$name: second run did not print exactly one _incoming skip line"
  diff -r before .ai/_incoming || fail "$name: second run changed .ai/_incoming"
  cd /; rm -rf "$work"
  pass "$name (incoming fresh)"
}

# An existing .ai/_incoming of any kind is never added to or changed.
incoming_existing_case() {
  name="$1"; shift; runner="$1"; shift
  for kind in empty data readme file dangling; do
    work=$(mktemp -d); cd "$work"; mkdir .ai
    case "$kind" in
      empty) mkdir .ai/_incoming ;;
      data) mkdir .ai/_incoming; printf 'a,b\n' > .ai/_incoming/data.csv ;;
      readme) mkdir .ai/_incoming; printf '# mine\n' > .ai/_incoming/README.md ;;
      file) printf 'mine\n' > .ai/_incoming ;;
      dangling) ln -s "$work/nowhere" .ai/_incoming ;;
    esac
    [ "$kind" = dangling ] || cp -R .ai/_incoming before
    out=$($runner --no-md 2>&1) || fail "$name: existing $kind: exited non-zero: $out"
    [ "$(printf '%s\n' "$out" | grep -F '_incoming')" = "  skip (exists): .ai/_incoming" ] \
      || fail "$name: existing $kind: did not print exactly one _incoming skip line"
    if [ "$kind" = dangling ]; then
      [ "$(readlink .ai/_incoming)" = "$work/nowhere" ] || fail "$name: dangling symlink changed"
      [ -e "$work/nowhere" ] && fail "$name: created the dangling symlink target"
    else
      diff -r before .ai/_incoming || fail "$name: existing $kind was changed"
    fi
    cd /; rm -rf "$work"
  done
  pass "$name (incoming existing)"
}

incoming_dryrun_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  out=$($runner --no-md --dry-run 2>&1) || fail "$name: --dry-run exited non-zero"
  printf '%s\n' "$out" | grep -qxF '  would add: .ai/_incoming/README.md' \
    || fail "$name: dry-run did not preview _incoming/README.md"
  printf '%s\n' "$out" | grep -qxF '  would add: .ai/_incoming/.gitignore' \
    || fail "$name: dry-run did not preview _incoming/.gitignore"
  [ -e .ai ] && fail "$name: --dry-run wrote files"
  mkdir -p .ai/_incoming
  out=$($runner --no-md --dry-run 2>&1) || fail "$name: --dry-run (existing) exited non-zero"
  [ "$(printf '%s\n' "$out" | grep -F '_incoming')" = "  skip (exists): .ai/_incoming" ] \
    || fail "$name: dry-run on existing folder did not print only the skip line"
  [ -z "$(ls -A .ai/_incoming)" ] || fail "$name: --dry-run wrote into existing _incoming"
  cd /; rm -rf "$work"
  pass "$name (incoming dry-run)"
}

# Dropped files stay out of git even when .ai/.gitignore lacks the _* rule.
incoming_ignored_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); cd "$work"
  git init -q .
  mkdir .ai; printf '# none\n' > .ai/.gitignore
  $runner --no-md >/dev/null 2>&1 || fail "$name: run exited non-zero"
  printf 'a,b\n' > .ai/_incoming/data.csv
  git -c core.excludesFile=/dev/null check-ignore -q .ai/_incoming/data.csv \
    || fail "$name: .ai/_incoming/data.csv is not ignored"
  cd /; rm -rf "$work"
  pass "$name (incoming ignored)"
}

# What a symlink directly under .ai/ (or a folder's README.md) points at is never
# written to. Sets up four such links in the current folder, with targets in $1.
plant_links() {
  mkdir -p .ai/context .ai/notes .ai/mine "$1/folder"
  printf 'keep\n' > "$1/folder/a.md"
  printf 'keep\n' > .ai/mine/a.md
  printf '<!-- BEGIN .ai-folder -->\nOLD\n<!-- END .ai-folder -->\n' > "$1/readme.md"
  ln -s "$1/folder" .ai/knowledge        # outside the project
  ln -s mine .ai/audits                  # inside it
  ln -s "$1/readme.md" .ai/notes/README.md
  ln -s "$1/nowhere" .ai/README.md       # dangling
  ln -s "$1/nowhere2" .ai/.gitignore
  ln -s "$1/nowhere3" .ai/context/.gitignore
}

links_case() {
  name="$1"; shift
  runner="$1"; shift
  work=$(mktemp -d); out=$(mktemp -d); cd "$work"
  plant_links "$out"
  cp -R "$out" "$work/before"; cp -R .ai/mine "$work/mine-before"
  for args in "--no-md --dry-run" "--no-md"; do
    # shellcheck disable=SC2086
    log=$($runner $args 2>&1) || fail "$name: linked folders: exited non-zero"
    for l in .ai/knowledge .ai/audits .ai/notes/README.md .ai/README.md; do
      [ "$(printf '%s\n' "$log" | grep -F " $l" | grep -vF "$l/")" = "  skip (link): $l" ] || fail "$name: $l: not exactly one link line"
      printf '%s\n' "$log" | grep -F "$l/" && fail "$name: $l: per-file lines shown"
    done
    for l in .ai/.gitignore .ai/context/.gitignore; do
      printf '%s\n' "$log" | grep -qxF "  skip (exists): $l" || fail "$name: dangling $l not skipped"
    done
    diff -r "$work/before" "$out" || fail "$name: wrote outside the project"
    diff -r "$work/mine-before" .ai/mine || fail "$name: wrote into a linked folder"
  done
  [ -f .ai/plans/README.md ] || fail "$name: other folders not scaffolded"
  cd /; rm -rf "$work" "$out"
  pass "$name (links under .ai/)"
}

links_parity_case() {
  a=$(mktemp -d); b=$(mktemp -d); out=$(mktemp -d)
  cd "$a"; plant_links "$out"
  cd "$b"; plant_links "$out" 2>/dev/null
  for args in "--no-md --dry-run" "--no-md"; do
    cd "$a"
    # shellcheck disable=SC2086
    sh "$REPO_ROOT/install.sh" $args 2>&1 | sort > "$out/sh.log"
    cd "$b"
    # shellcheck disable=SC2086
    node "$REPO_ROOT/bin/cli.js" $args 2>&1 | sort > "$out/js.log"
    cmp "$out/sh.log" "$out/js.log" || fail "links parity: output differs ($args)"
  done
  diff -r "$a/.ai/plans" "$b/.ai/plans" || fail "links parity: trees differ"
  cd /; rm -rf "$a" "$b" "$out"
  pass "links parity"
}

# Where the installers write, they write in place: a linked config or settings file
# stays a link and its target is updated, a file mode stays, and a read-only file
# fails the run and is left as it was. $PATH gets a mktemp that shows leftovers.
write_through_case() {
  name="$1"; shift; runner="$1"; shift
  work=$(mktemp -d); bin=$(mktemp -d); left=$(mktemp -d); cd "$work"
  printf '#!/bin/sh\nexec %s "%s/XXXXXX"\n' "$(command -v mktemp)" "$left" > "$bin/mktemp"; chmod +x "$bin/mktemp"
  old='# t\n<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\nKEEP\n'
  mkdir shared .claude
  # shellcheck disable=SC2059  # the text is the format, for its escapes
  { printf "$old" > CLAUDE.md; printf "$old" > shared/RULES.md; }
  printf '{ "existingKey": "keep" }\n' > shared/settings.json
  chmod 644 CLAUDE.md shared/RULES.md shared/settings.json
  ln -s shared/RULES.md AGENTS.md
  ln -s ../shared/settings.json .claude/settings.local.json
  PATH="$bin:$PATH" $runner --claude --codex >/dev/null 2>&1 || fail "$name: linked files: exited non-zero"
  [ "$(readlink AGENTS.md)" = shared/RULES.md ] || fail "$name: linked AGENTS.md is no longer a link"
  [ "$(readlink .claude/settings.local.json)" = ../shared/settings.json ] || fail "$name: linked settings are no longer a link"
  for f in CLAUDE.md shared/RULES.md; do
    grep -qF 'OLD' "$f" && fail "$name: $f not updated"
    grep -qxF 'KEEP' "$f" || fail "$name: $f lost its own text"
  done
  grep -qF 'existingKey' shared/settings.json || fail "$name: linked settings lost a key"
  grep -qF '.ai/plans' shared/settings.json || fail "$name: linked settings not updated"
  for f in CLAUDE.md shared/RULES.md shared/settings.json; do
    [ "$(find "$f" -perm 644)" = "$f" ] || fail "$name: mode of $f changed"
  done
  if [ "$(id -u)" -ne 0 ]; then # root can write to a read-only file
    # shellcheck disable=SC2059
    printf "$old" > CLAUDE.md; cp CLAUDE.md before; chmod 444 CLAUDE.md
    PATH="$bin:$PATH" $runner --claude --no-plans >/dev/null 2>&1 && fail "$name: read-only CLAUDE.md: exited 0"
    cmp CLAUDE.md before || fail "$name: read-only CLAUDE.md was changed"
    rm -f CLAUDE.md; cp shared/settings.json before; chmod 444 shared/settings.json
    PATH="$bin:$PATH" $runner --claude >/dev/null 2>&1 && fail "$name: read-only settings: exited 0"
    cmp shared/settings.json before || fail "$name: read-only settings were changed"
  fi
  [ -z "$(ls -A "$left")" ] || fail "$name: temp files left behind"
  cd /; rm -rf "$work" "$bin" "$left"
  pass "$name (writes in place)"
}

# install.sh removes its temp files when a signal stops it in the middle of a write.
interrupt_case() {
  work=$(mktemp -d); bin=$(mktemp -d); left=$(mktemp -d); cd "$work"
  printf '#!/bin/sh\nexec %s "%s/XXXXXX"\n' "$(command -v mktemp)" "$left" > "$bin/mktemp"
  # shellcheck disable=SC2016  # $1, $PPID and $@ are for the script being written
  printf '#!/bin/sh\ncase "$1" in "%s"/*) kill -TERM "$PPID" ;; esac\nexec %s "$@"\n' "$left" "$(command -v cat)" > "$bin/cat"
  chmod +x "$bin/mktemp" "$bin/cat"
  printf '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n' > CLAUDE.md
  rc=0; PATH="$bin:$PATH" sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 || rc=$?
  [ "$rc" -eq 143 ] || fail "interrupted install.sh exited $rc, want 143"
  [ -z "$(ls -A "$left")" ] || fail "interrupted install.sh left temp files behind"
  cd /; rm -rf "$work" "$bin" "$left"
  pass "install.sh (interrupted)"
}

# Makes $1/bin/curl, which notes its arguments in $1/calls and serves this source
# tree as the release tarball, to stdout or to the file after -o.
fake_curl() {
  mkdir -p "$1/bin" "$1/pack/dot-ai-main"
  cp -R "$REPO_ROOT/template" "$REPO_ROOT/agent-instructions.md" "$REPO_ROOT/package.json" \
    "$REPO_ROOT/install.sh" "$1/pack/dot-ai-main"
  tar czf "$1/dot-ai.tgz" -C "$1/pack" dot-ai-main
  cat > "$1/bin/curl" <<EOF
#!/bin/sh
echo "\$*" >> "$1/calls"
out=
while [ \$# -gt 0 ]; do case "\$1" in -o) out=\$2; shift ;; esac; shift; done
if [ -n "\$out" ]; then cat "$1/dot-ai.tgz" > "\$out"; else cat "$1/dot-ai.tgz"; fi
EOF
  chmod +x "$1/bin/curl"
}

# Piped into a shell, install.sh has no folder of its own: it downloads its source and
# uses nothing from the current folder, whatever that holds.
piped_case() {
  net=$(mktemp -d); fake_curl "$net"
  for how in stdin stdin-global command; do
    work=$(mktemp -d); home=$(mktemp -d); cd "$work"
    cp -R "$REPO_ROOT/template" "$REPO_ROOT/package.json" "$REPO_ROOT/install.sh" .
    printf 'PLANTED\n' | tee agent-instructions.md > template/.ai/README.md
    cp install.sh sh; cp install.sh bash
    rm -f "$net/calls"; target=CLAUDE.md
    case "$how" in
      stdin) HOME="$home" PATH="$net/bin:$PATH" sh -s -- --claude --no-plans < "$REPO_ROOT/install.sh" >/dev/null 2>&1 ;;
      stdin-global) target="$home/.claude/CLAUDE.md"
        HOME="$home" PATH="$net/bin:$PATH" sh -s -- --claude --global --no-plans < "$REPO_ROOT/install.sh" >/dev/null 2>&1 ;;
      command) HOME="$home" PATH="$net/bin:$PATH" sh -c "$(cat "$REPO_ROOT/install.sh")" sh --claude --no-plans >/dev/null 2>&1 ;;
    esac || fail "piped install.sh ($how): exited non-zero"
    [ -f "$net/calls" ] || fail "piped install.sh ($how): used the current folder as its source"
    grep -qF 'PLANTED' "$target" .ai/README.md && fail "piped install.sh ($how): wrote text from the current folder"
    grep -qF '.ai-version' "$target" || fail "piped install.sh ($how): no convention block in $target"
    cd /; rm -rf "$work" "$home"
  done
  rm -rf "$net"
  pass "install.sh (piped)"
}

# Run as a file from its source tree, install.sh uses that tree and downloads nothing.
clone_case() {
  net=$(mktemp -d); fake_curl "$net"; clone="$net/pack/dot-ai-main"
  printf 'FROM-CLONE\n' >> "$clone/agent-instructions.md"
  work=$(mktemp -d); mkdir "$work/abs" "$work/rel"
  ln -s "$clone" "$work/clone"
  ( cd "$work/abs" && PATH="$net/bin:$PATH" sh "$clone/install.sh" --claude --no-plans >/dev/null 2>&1 ) || fail "clone: absolute path failed"
  ( cd "$work/rel" && PATH="$net/bin:$PATH" sh ../clone/install.sh --claude --no-plans >/dev/null 2>&1 ) || fail "clone: relative path failed"
  ( cd "$clone" && PATH="$net/bin:$PATH" sh install.sh --claude --no-plans >/dev/null 2>&1 ) || fail "clone: sh install.sh failed"
  for d in "$work/abs" "$work/rel" "$clone"; do
    grep -qF 'FROM-CLONE' "$d/CLAUDE.md" || fail "clone: $d not made from the clone"
  done
  [ -e "$net/calls" ] && fail "clone: install.sh went online"
  rm -rf "$work" "$net"
  pass "install.sh (from a clone)"
}

# A download that fails, or brings nothing usable, stops the run before any write.
bad_download_case() {
  net=$(mktemp -d); fake_curl "$net"; clone="$net/pack/dot-ai-main"
  for how in fails empty junk no-instructions empty-instructions; do
    case "$how" in
      fails) printf '#!/bin/sh\nexit 22\n' > "$net/bin/curl" ;;
      empty) fake_curl "$net"; : > "$net/dot-ai.tgz" ;;
      junk) printf 'not a tarball\n' > "$net/dot-ai.tgz" ;;
      no-instructions) rm "$clone/agent-instructions.md"; tar czf "$net/dot-ai.tgz" -C "$net/pack" dot-ai-main ;;
      empty-instructions) : > "$clone/agent-instructions.md"; tar czf "$net/dot-ai.tgz" -C "$net/pack" dot-ai-main ;;
    esac
    work=$(mktemp -d); cd "$work"; printf 'mine\n' > CLAUDE.md
    rc=0; out=$(PATH="$net/bin:$PATH" sh -s -- --claude < "$REPO_ROOT/install.sh" 2>&1) || rc=$?
    [ "$rc" -ne 0 ] || fail "download ($how): exited 0"
    printf '%s\n' "$out" | grep -qF 'nothing was changed' || fail "download ($how): no clear message: $out"
    { [ "$(ls -A)" = CLAUDE.md ] && [ "$(cat CLAUDE.md)" = mine ]; } || fail "download ($how): wrote something"
    cd /; rm -rf "$work"
  done
  # The same in a source tree on disk.
  work=$(mktemp -d); cd "$work"
  sh "$clone/install.sh" --claude >/dev/null 2>&1 && fail "empty agent-instructions.md in a clone: exited 0"
  [ -z "$(ls -A)" ] || fail "empty agent-instructions.md in a clone: wrote something"
  cd /; rm -rf "$work" "$net"
  pass "install.sh (bad download)"
}

# If awk or jq prints nothing, the file they were to rewrite stays as it is.
empty_result_case() {
  work=$(mktemp -d); bin=$(mktemp -d); cd "$work"
  printf '<!-- BEGIN .ai-convention -->\nOLD\n<!-- END .ai-convention -->\n' > CLAUDE.md
  cp CLAUDE.md before
  # shellcheck disable=SC2016  # $a and $@ are for the script being written
  printf '#!/bin/sh\nfor a in "$@"; do case "$a" in bf=*) exit 0 ;; esac; done\nexec %s "$@"\n' "$(command -v awk)" > "$bin/awk"
  chmod +x "$bin/awk"
  PATH="$bin:$PATH" sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 && fail "empty awk result: exited 0"
  cmp CLAUDE.md before || fail "empty awk result: CLAUDE.md was changed"
  cd /; rm -rf "$work" "$bin"
  pass "install.sh (empty result)"
}

# Makes $1, a folder for $PATH with the tools install.sh needs and, of jq, node and
# python3, only $2. Fails if this machine doesn't have it.
only_engine() {
  mkdir -p "$1"
  for t in sh basename dirname sed head tail find mkdir cp cat mktemp grep awk cmp rm wc tr readlink $2; do
    real=/bin/$t; [ -x "$real" ] || real=/usr/bin/$t
    case "$t" in # the program itself: a version manager's stand-in looks for it on $PATH
      node) real=$(node -p process.execPath 2>/dev/null) || return 1 ;;
      python3) real=$(python3 -c 'import sys; print(sys.executable)' 2>/dev/null) || return 1 ;;
    esac
    [ -x "$real" ] || real=$(command -v "$t") || return 1
    ln -s "$real" "$1/$t"
  done
}

# install.sh merges settings the same with jq, node or python3, and as cli.js does.
# With none of them it writes no settings.
engines_case() {
  bin=$(mktemp -d); want=$(mktemp -d); got=$(mktemp -d); sh=$(command -v sh)
  settings() { # $1 = runner
    rm -rf .claude .gemini; mkdir .claude
    HOME="$want" $1 --claude --gemini > log 2>&1 || fail "settings ($engine): new files: exited non-zero"
    cat .claude/settings.local.json .gemini/settings.json; grep -F 'settings' log
    for pair in '|{"a":1,"general":{"b":2}}' 'null|5' '[]|{bad' '{}{}| '; do # Claude's|Gemini's
      printf '%s' "${pair%%|*}" > .claude/settings.local.json; printf '%s' "${pair#*|}" > .gemini/settings.json
      $1 --claude --gemini > log 2>&1 || fail "settings ($engine): $pair: exited non-zero"
      cat .claude/settings.local.json .gemini/settings.json; grep -F 'settings' log
    done
  }
  for d in "$want" "$got"; do ln -s nowhere "$d/.ai"; done # no scaffold: faster
  cd "$want"; engine=cli.js; settings "node $REPO_ROOT/bin/cli.js" > "$bin/want"
  [ "$(grep -cF 'skip (not a JSON object): ' "$bin/want")" -eq 3 ] || fail "cli.js: valid JSON that is no object not named as such"
  cd "$got"
  for engine in jq node python3; do
    if ! only_engine "$bin/$engine" "$engine"; then pass "install.sh ($engine not installed, skipped)"; continue; fi
    settings "env PATH=$bin/$engine $sh $REPO_ROOT/install.sh" > "$bin/got"
    diff "$bin/want" "$bin/got" || fail "install.sh: settings with $engine differ from cli.js"
    pass "install.sh (settings with $engine)"
  done
  only_engine "$bin/none" ""; rm -rf .claude .gemini
  PATH="$bin/none" "$sh" "$REPO_ROOT/install.sh" --claude > log 2>&1 || fail "no JSON engine: exited non-zero"
  grep -qF 'need jq, node, or python3' log || fail "no JSON engine: no message"
  [ -e .claude ] && fail "no JSON engine: wrote settings"
  cd /; rm -rf "$bin" "$want" "$got"
  pass "install.sh (settings without an engine)"
}

# Nothing is changed through a .ai that is a link; the project's config files are.
linked_layer_case() {
  a=$(mktemp -d); b=$(mktemp -d); out=$(mktemp -d)
  esc=$(printf 'x\033[2K\302\233y\nz')
  mkdir -p "$out/$esc" "$out/full/_incoming" "$out/p/.ai"; printf 'mine\n' > "$out/full/note.md"
  cp -R "$out/full" "$out/before"
  for to in "$out/full" "$out/$esc" "$out/nowhere" "$out/full/note.md" "$out/p/.ai"; do
    msg='— make .ai the real folder and link the other place to it'
    case "$to" in */.ai) msg='— run dot-ai where the real folder is' ;; esac
    for args in --dry-run ""; do
      for d in "$a" "$b"; do
        cd "$d"; rm -f .ai CLAUDE.md; ln -s "$to" .ai
        r="sh $REPO_ROOT/install.sh"; [ "$d" = "$a" ] || r="node $REPO_ROOT/bin/cli.js"
        # shellcheck disable=SC2086
        $r --claude --no-plans $args > "$out/log" 2>&1 || fail "linked .ai ($r): exited non-zero"
        grep -F '.ai' "$out/log" | grep -vF 'Installing' > log
        [ "$(readlink .ai)" = "$to" ] || fail "linked .ai ($r): link replaced"
      done
      diff "$a/log" "$b/log" || fail "linked .ai: messages differ"
      LC_ALL=C tr -d '\n' < "$a/log" | LC_ALL=C grep -q "[$(printf '\001')-$(printf '\037')]" && fail "linked .ai: control characters shown"
      case "$to" in "$out/$esc") grep -qF ' x?[2K?y?z ' "$a/log" || grep -qF '/x?[2K?y?z ' "$a/log" || fail "linked .ai: name not cleaned: $(cat "$a/log")" ;; esac
      [ "$(grep -cF "$msg" "$a/log")" -eq 1 ] || fail "linked .ai: not exactly one line: $(cat "$a/log")"
      [ "$(wc -l < "$a/log")" -eq 1 ] || fail "linked .ai: other lines about .ai: $(cat "$a/log")"
      diff -r "$out/before" "$out/full" || fail "linked .ai: wrote through the link"
      [ -z "$(ls -A "$out/$esc")" ] || fail "linked .ai: scaffolded an empty folder"
      [ -e "$out/nowhere" ] && fail "linked .ai: created the target of a dangling link"
      [ -n "$args" ] || cmp "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "linked .ai: CLAUDE.md differs"
    done
  done
  cd /; rm -rf "$a" "$b" "$out"
  pass "linked .ai"
}

# Very long lines of blanks take no time (the old code: over 100 s), and are handled as before.
long_line_case() {
  a=$(mktemp -d); b=$(mktemp -d)
  blanks=$(awk 'BEGIN { s = " "; while (length(s) < 400000) s = s s; print s "x" }')
  for d in "$a" "$b"; do
    { printf 'a%s\n%s\n' "$blanks" "$blanks"
      printf '<!-- BEGIN .ai-convention -->\nOLD%s\n<!-- END .ai-convention -->%s\nKEEP\n' "$blanks" "${blanks%x}"; } > "$d/CLAUDE.md"
  done
  start=$(date +%s)
  ( cd "$a" && sh "$REPO_ROOT/install.sh" --claude --no-plans >/dev/null 2>&1 ) || fail "long lines: install.sh failed"
  took=$(($(date +%s) - start)); [ "$took" -le 40 ] || fail "long lines: install.sh took $took s"
  ( cd "$b" && node "$REPO_ROOT/bin/cli.js" --claude --no-plans >/dev/null 2>&1 ) || fail "long lines: cli.js failed"
  cmp "$a/CLAUDE.md" "$b/CLAUDE.md" || fail "long lines: installers differ"
  grep -qF 'OLD' "$a/CLAUDE.md" && fail "long lines: block not updated"
  rm -rf "$a" "$b"
  pass "long lines"
}

# Run a command for at most 10 s: one that opens a FIFO would wait forever.
limited() {
  node -e 'const r = require("child_process").spawnSync(process.argv[1], process.argv.slice(2),
    { stdio: "inherit", timeout: 10000, killSignal: "SIGKILL" }); process.exit(r.status === null ? 124 : r.status)' "$@"
}

# A config or settings file that is no regular file, or larger than 5 MB, is skipped
# with one line and never opened.
special_files_case() {
  work=$(mktemp -d); cd "$work"; mkdir .claude; ln -s nowhere .ai # no scaffold: faster
  for kind in fifo folder device large limit; do
    for r in "sh $REPO_ROOT/install.sh" "node $REPO_ROOT/bin/cli.js"; do
      rm -rf CLAUDE.md .claude/settings.local.json
      for f in CLAUDE.md .claude/settings.local.json; do
        case "$kind" in
          fifo) mkfifo "$f"; why='not a regular file' ;;
          folder) mkdir "$f"; why='not a regular file' ;;
          device) ln -s /dev/zero "$f"; why='not a regular file' ;;
          large) head -c 5242881 /dev/zero | tr '\0' ' ' > "$f"; why='too large' ;;
          limit) head -c 5242880 /dev/zero | tr '\0' ' ' > "$f"; why='' ;;
        esac
      done
      rc=0
      # shellcheck disable=SC2086
      limited $r --claude > log 2>&1 || rc=$?
      [ "$rc" -eq 0 ] || fail "$kind file ($r): exited $rc: $(cat log)"
      if [ -z "$why" ]; then
        grep -qF 'appended block to: CLAUDE.md' log || fail "$kind file ($r): not read"
        grep -qF 'set plansDirectory' log || fail "$kind settings file ($r): not read"
      else
        for f in CLAUDE.md .claude/settings.local.json; do
          [ "$(grep -F "$f" log)" = "  skip ($why): $f" ] || fail "$kind file ($r): wrong message: $(cat log)"
        done
      fi
    done
  done
  cd /; rm -rf "$work"
  pass "files that are not read"
}

# These take a while and need nothing from the others, so they run beside them.
beside=$(mktemp)
( piped_case; clone_case; bad_download_case; empty_result_case; engines_case
  linked_layer_case; long_line_case; special_files_case; interrupt_case ) > "$beside" 2>&1 &
beside_pid=$!

template_ignore_naming_case
run_case "install.sh" "sh $REPO_ROOT/install.sh"
run_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
plans_case "install.sh" "sh $REPO_ROOT/install.sh"
plans_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
scaffold_case "install.sh" "sh $REPO_ROOT/install.sh"
scaffold_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
guard_case    "install.sh" "sh $REPO_ROOT/install.sh"
guard_case    "cli.js"     "node $REPO_ROOT/bin/cli.js"
global_case "install.sh" "sh $REPO_ROOT/install.sh"
global_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
bare_global_case "install.sh" "sh $REPO_ROOT/install.sh"
bare_global_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
help_case    "install.sh" "sh $REPO_ROOT/install.sh"
help_case    "cli.js"     "node $REPO_ROOT/bin/cli.js"
version_case "install.sh" "sh $REPO_ROOT/install.sh"
version_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
dryrun_case "install.sh" "sh $REPO_ROOT/install.sh"
dryrun_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
codex_home_case   "install.sh" "sh $REPO_ROOT/install.sh"
codex_home_case   "cli.js"     "node $REPO_ROOT/bin/cli.js"
dryrun_combo_case "install.sh" "sh $REPO_ROOT/install.sh"
dryrun_combo_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
unchanged_case "install.sh" "sh $REPO_ROOT/install.sh"
unchanged_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
crlf_stale_case "install.sh" "sh $REPO_ROOT/install.sh"
crlf_stale_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
crlf_stale_parity_case
begin_no_end_case "install.sh" "sh $REPO_ROOT/install.sh"
begin_no_end_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
trailing_space_end_case "install.sh" "sh $REPO_ROOT/install.sh"
trailing_space_end_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
indented_begin_case "install.sh" "sh $REPO_ROOT/install.sh"
indented_begin_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
inline_marker_prose_case "install.sh" "sh $REPO_ROOT/install.sh"
inline_marker_prose_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
malformed_marker_parity_case
end_before_begin_case "install.sh" "sh $REPO_ROOT/install.sh"
end_before_begin_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
nested_begin_case "install.sh" "sh $REPO_ROOT/install.sh"
nested_begin_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
two_blocks_case "install.sh" "sh $REPO_ROOT/install.sh"
two_blocks_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
two_blocks_parity_case
end_no_trailing_newline_case "install.sh" "sh $REPO_ROOT/install.sh"
end_no_trailing_newline_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
end_no_trailing_newline_parity_case
end_cr_space_case "install.sh" "sh $REPO_ROOT/install.sh"
end_cr_space_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
end_cr_space_parity_case
bom_marker_case "install.sh" "sh $REPO_ROOT/install.sh"
bom_marker_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
bom_later_line_case "install.sh" "sh $REPO_ROOT/install.sh"
bom_later_line_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
dup_block_warning_case "install.sh" "sh $REPO_ROOT/install.sh"
dup_block_warning_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
single_block_no_warning_case "install.sh" "sh $REPO_ROOT/install.sh"
single_block_no_warning_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
bom_marker_parity_case
inject_newline_parity_case
version_line_parity_case
newer_block_case "install.sh" "sh $REPO_ROOT/install.sh"
newer_block_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
newer_block_parity_case
inside_ai_case "install.sh" "sh $REPO_ROOT/install.sh"
inside_ai_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
inside_ai_symlink_case "install.sh" "sh $REPO_ROOT/install.sh"
inside_ai_symlink_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
incoming_fresh_case "install.sh" "sh $REPO_ROOT/install.sh"
incoming_fresh_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
incoming_existing_case "install.sh" "sh $REPO_ROOT/install.sh"
incoming_existing_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
incoming_dryrun_case "install.sh" "sh $REPO_ROOT/install.sh"
incoming_dryrun_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
incoming_ignored_case "install.sh" "sh $REPO_ROOT/install.sh"
incoming_ignored_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
links_case "install.sh" "sh $REPO_ROOT/install.sh"
links_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
links_parity_case
write_through_case "install.sh" "sh $REPO_ROOT/install.sh"
write_through_case "cli.js"     "node $REPO_ROOT/bin/cli.js"
rc=0; wait "$beside_pid" || rc=$?
cat "$beside"; rm -f "$beside"
[ "$rc" -eq 0 ] || exit 1
printf 'ALL PASS\n'
