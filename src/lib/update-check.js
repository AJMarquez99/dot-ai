// src/lib/update-check.js
'use strict';
// Is a newer dot-ai on npm? The only network use in dot-ai: one GET that sends
// nothing but the package name, and stays silent on any failure.
const pkg = require('../../package.json');
const { compareVersions } = require('./version-line');

const REGISTRY = 'https://registry.npmjs.org';
const MAX_BYTES = 4096; // the reply is a few dozen bytes

const isSet = (value) => Boolean(value) && value !== '0';
const turnedOff = ({ DOT_AI_NO_UPDATE_CHECK: off, CI }) => isSet(off) || (isSet(CI) && CI !== 'false');

// A lookup for the request, in place of getaddrinfo: that runs on a worker thread
// which process.exit() waits for, however long it takes. This one can be cancelled.
// It asks DNS only, so a name that is only in the hosts file means no notice.
const lookupWith = (resolver, isOver) => (hostname, options, callback) => {
  const resolve = (family, otherwise) => resolver[`resolve${family}`](hostname, (error, addresses) => {
    if (isOver()) return; // cancelled: nothing more to ask or tell
    if (error || !addresses.length) return otherwise(error || new Error(`no address for ${hostname}`));
    if (options.all) return callback(null, addresses.map((address) => ({ address, family })));
    return callback(null, addresses[0], family);
  });
  resolve(4, () => resolve(6, callback));
};

// The `latest` version npm has, or null. Never rejects. timeoutMs covers the whole
// exchange; redirects are not followed. dnsServers is for the tests.
function latestVersion(options) {
  const { timeoutMs = 1500, dnsServers } = options || {};
  if (turnedOff(process.env)) return Promise.resolve(null);
  return new Promise((resolve) => {
    let request, resolver, timer, over = false;
    const done = (version) => {
      over = true;
      clearTimeout(timer);
      if (resolver) resolver.cancel();
      if (request) request.destroy();
      resolve(version);
    };
    const fail = () => done(null);
    try {
      // DOT_AI_REGISTRY is for the tests only, so that they never contact npm.
      const registry = process.env.DOT_AI_REGISTRY || REGISTRY;
      const url = new URL(`${registry.replace(/\/+$/, '')}/-/package/${pkg.name.replace('/', '%2f')}/dist-tags`);
      // Required here so that no other command loads the network modules.
      const client = require(url.protocol === 'http:' ? 'http' : 'https');
      const { Resolver } = require('dns');
      resolver = new Resolver();
      if (dnsServers) resolver.setServers(dnsServers);
      const lookup = lookupWith(resolver, () => over); // not called for an IP address
      timer = setTimeout(fail, timeoutMs);
      request = client.get(url, { agent: false, lookup }, (response) => { // no agent: the socket is never kept
        let body = '';
        response.on('error', fail);
        response.on('close', fail); // cut off; after 'end' this changes nothing
        if (response.statusCode !== 200) return fail();
        response.setEncoding('utf8');
        response.on('data', (chunk) => {
          body += chunk;
          if (body.length > MAX_BYTES) fail();
        });
        response.on('end', () => {
          let latest;
          try { ({ latest } = JSON.parse(body)); } catch { return fail(); }
          done(typeof latest === 'string' && /^\d{1,6}\.\d{1,6}\.\d{1,6}$/.test(latest) ? latest : null);
        });
      });
      request.on('error', fail);
    } catch { fail(); } // a registry that is no URL
  });
}

// The line to print if a newer version is out, else null.
async function releaseNotice() {
  const latest = await latestVersion();
  return compareVersions(latest, pkg.version) > 0 ? `dot-ai ${latest} is available (you have ${pkg.version})` : null;
}

module.exports = { latestVersion, releaseNotice };
