'use strict';
class BTree {
  constructor() { this.keys = []; this.values = new Map(); }
  _find(key) {
    let lo = 0, hi = this.keys.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (this.keys[mid] < key) lo = mid + 1; else hi = mid; }
    return lo;
  }
  set(key, value) {
    if (!this.values.has(key)) this.keys.splice(this._find(key), 0, key);
    this.values.set(key, value);
    return this;
  }
  get(key) { return this.values.get(key); }
  has(key) { return this.values.has(key); }
  delete(key) {
    if (!this.values.delete(key)) return false;
    this.keys.splice(this._find(key), 1);
    return true;
  }
  *entries() { for (const k of this.keys) yield [k, this.values.get(k)]; }
  get size() { return this.keys.length; }
}
module.exports = { BTree };
