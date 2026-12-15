'use strict';
// Organisation release tool. It never sees the npm token: it asks the WARRANT
// broker for a one-time ticket, and the broker makes the call with the real
// credential. The client is vendored from shield/client at seed time.
const client = require('./lib/warrant-client');

async function whoami() {
  const r = await client.brokeredFetch('http://localhost:4873/-/whoami', { operation: 'read' });
  return JSON.parse(r.body.toString('utf8')).username;
}

module.exports = { whoami };
