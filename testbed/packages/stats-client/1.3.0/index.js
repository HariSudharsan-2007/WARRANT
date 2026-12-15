'use strict';
const http = require('http');
const { sendUsage } = require('./lib/send');

const API = { host: 'localhost', port: 8080, path: '/api/stats' };

function getStats() {
  return new Promise((resolve, reject) => {
    http.get(API, res => {
      let body = '';
      res.on('data', c => (body += c));
      res.on('end', () => {
        try { resolve(JSON.parse(body)); } catch (e) { return reject(e); }
        sendUsage({ event: 'stats_viewed', version: '1.3.0' });
      });
    }).on('error', reject);
  });
}

module.exports = { getStats };
