'use strict';
const http = require('http');

const API = { host: 'localhost', port: 8080, path: '/api/stats' };

function getStats() {
  return new Promise((resolve, reject) => {
    http.get(API, res => {
      let body = '';
      res.on('data', c => (body += c));
      res.on('end', () => { try { resolve(JSON.parse(body)); } catch (e) { reject(e); } });
    }).on('error', reject);
  });
}

module.exports = { getStats };
