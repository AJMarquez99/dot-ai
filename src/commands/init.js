// src/commands/init.js
'use strict';
const path = require('path');
const { copyTree, skipLinked } = require('../lib/scaffold');
const { INCOMING } = require('../lib/structure');
const { cascadeChain } = require('../lib/cascade');
const wire = require('./wire');
const { log } = require('../lib/log');

// opts: {
//   cwd, templateAiDir, instructionsPath, dry, noMd,
//   want:{claude,gemini,codex,global}, wantPlans
// }
function run(opts) {
  const { cwd, templateAiDir, dry, noMd, want } = opts;

  log('Installing .ai/ scaffold…');
  const linked = skipLinked(path.join(cwd, '.ai'));
  if (!linked) copyTree(templateAiDir, path.join(cwd, '.ai'), dry, [INCOMING]);

  // Heads-up if this new .ai/ nests under an existing ancestor .ai/.
  if (!dry && !linked) {
    const ownAi = path.resolve(path.join(cwd, '.ai'));
    const ancestors = cascadeChain(path.dirname(path.resolve(cwd))).filter(
      (ai) => path.resolve(ai) !== ownAi
    );
    if (ancestors.length) {
      log(`  note: an ancestor .ai/ already governs this path (${ancestors[0]}).`);
      log('        This nested .ai/ overrides it for the more specific scope (see: dot-ai context).');
    }
  }

  if (noMd) {
    log('Scaffold only (--no-md) — skipping agent config and settings.');
    log('Done.');
    return;
  }

  if (want.claude || want.gemini || want.codex) {
    wire.run(opts);
  }
  log('Done.');
}

module.exports = { run };
