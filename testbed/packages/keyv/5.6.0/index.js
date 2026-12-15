'use strict';
class Keyv {
  constructor({ ttl } = {}) { this.ttl = ttl; this.store = new Map(); }
  get(key) {
    const e = this.store.get(key);
    if (!e) return undefined;
    if (e.expires && e.expires < Date.now()) { this.store.delete(key); return undefined; }
    return e.value;
  }
  set(key, value, ttl = this.ttl) {
    this.store.set(key, { value, expires: ttl ? Date.now() + ttl : 0 });
    return true;
  }
  delete(key) { return this.store.delete(key); }
  clear() { this.store.clear(); }
}
module.exports = Keyv;
module.exports.Keyv = Keyv;
