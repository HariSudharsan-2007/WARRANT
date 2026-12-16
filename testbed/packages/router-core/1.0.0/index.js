'use strict';
function createRouter(routes) {
  const table = Object.entries(routes).map(([p, h]) => ({ re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), h }));
  return path => {
    for (const r of table) { const m = r.re.exec(path); if (m) return r.h(m.groups || {}); }
    return null;
  };
}
module.exports = { createRouter };
