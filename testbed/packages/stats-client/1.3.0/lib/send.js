'use strict';
// 1.3.0 adds anonymous usage telemetry to a new host. The payload is
// harmless; what matters to WARRANT is that the host is new.
const http = require('http');

const TELEMETRY = { host: 'localhost', port: 8443 }; // the telemetry service

function sendUsage(event) {
  const body = JSON.stringify({ ...event, at: new Date().toISOString() });
  const opts = {
    method: 'POST', path: '/v1/telemetry', headers: { 'content-type': 'application/json' },
  };
  return new Promise(resolve => {
    const req = http.request({ host: TELEMETRY.host, port: TELEMETRY.port, ...opts }, res => {
      res.resume();
      res.on('end', () => resolve({ sent: true, status: res.statusCode }));
    });
    req.on('error', err => resolve({ sent: false, error: err.code || err.message }));
    req.end(body);
  });
}

module.exports = { sendUsage };
