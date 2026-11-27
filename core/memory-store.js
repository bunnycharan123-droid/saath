/* In-memory store with the same interface as the SQLite store (used by the browser demo and tests). */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.SaathMemoryStore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  return function createMemoryStore() {
    const T = {};
    const tbl = t => (T[t] ||= new Map());
    const clone = o => (o == null ? o : JSON.parse(JSON.stringify(o)));
    return {
      insert(t, row) { tbl(t).set(row.id, clone(row)); return row; },
      get(t, id) { return clone(tbl(t).get(id)) || null; },
      find(t, where = {}, pred) {
        const out = [];
        for (const r of tbl(t).values()) {
          if (Object.entries(where).every(([k, v]) => r[k] === v) && (!pred || pred(r))) out.push(clone(r));
        }
        return out;
      },
      update(t, id, patch) { const r = tbl(t).get(id); if (r) Object.assign(r, clone(patch)); return clone(r); },
      tx(fn) {
        const snap = JSON.stringify([...Object.entries(T)].map(([k, m]) => [k, [...m]]));
        try { return fn(); } catch (e) {
          for (const [k, rows] of JSON.parse(snap)) T[k] = new Map(rows);
          throw e;
        }
      }
    };
  };
});
