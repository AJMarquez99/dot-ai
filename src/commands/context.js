// src/commands/context.js
'use strict';
const { cascadeChain } = require('../lib/cascade');
const { log, out } = require('../lib/log');

// opts: { cwd }
function run(opts) {
  const chain = cascadeChain(opts.cwd);
  if (chain.length === 0) {
    log('context: no .ai/ directory found at or above the current directory.');
    process.exit(2);
  }
  out('Effective .ai/ cascade (broad → specific):');
  const ordered = [...chain].reverse(); // chain is nearest-first; print broad first
  ordered.forEach((ai, i) => {
    const label = ordered.length === 1 ? 'project'
      : i === 0 ? 'outermost'
      : i === ordered.length - 1 ? 'nearest' : 'ancestor';
    out(`  ${i + 1}. ${ai}  [${label}]`);
  });
}

module.exports = { run };
