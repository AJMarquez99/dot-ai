// src/lib/structure.js
'use strict';
// Single source of truth for the canonical .ai/ layout. init/sync scaffold from
// the template tree; doctor (Plan 2) validates against this list; sync reconciles
// to it. Each folder answers one distinct question (see SPEC.md).

const FOLDERS = [
  'knowledge', 'guidelines', 'runbooks', 'scripts', 'templates',
  'data', 'plans', 'audits', 'lessons', 'notes', 'context', 'archive',
];

// Optional extension folders — scaffolded only on request, but recognized so
// they're never flagged as stale/non-canonical.
const OPTIONAL_FOLDERS = ['skills', 'agents'];

// Inherently project-scoped folders: promote (Plan 3) warns when moving their
// contents to a broader level; doctor (Plan 2) flags them at broad levels.
const PROJECT_BOUND = ['context', 'plans', 'audits'];

// Folders with no ## Index: context/ is disposable session state, archive/ is
// date-stamped and pruned (its filenames are the index).
const UNINDEXED = ['context', 'archive'];

// Drop folder for user files. Scaffolded once: an existing one is never added to
// or changed. Deliberately not in FOLDERS (it has no index and is gitignored).
const INCOMING = '_incoming';
// Marks dot-ai's own _incoming/README.md; a user's README without it is left alone.
const INCOMING_MARKER = '<!-- dot-ai:_incoming -->';

// Answers lines for folders that have no template README of their own, used when
// `dot-ai index` seeds one (the generic folder-README template has placeholders).
const FOLDER_ANSWERS = {
  skills: '**Answers: what codified workflows exist.** Agent-agnostic skills, reimplemented per tool (e.g. `.claude/skills/`).',
  agents: '**Answers: what agent definitions exist.** Agent-agnostic agent definitions, reimplemented per tool (e.g. `.claude/agents/`).',
};

function isCanonical(name) {
  return FOLDERS.includes(name) || OPTIONAL_FOLDERS.includes(name);
}

module.exports = { FOLDERS, OPTIONAL_FOLDERS, PROJECT_BOUND, UNINDEXED, INCOMING, INCOMING_MARKER, FOLDER_ANSWERS, isCanonical };
