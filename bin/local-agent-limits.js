'use strict';

function createBoundedMap(options = {}) {
  const entries = new Map();
  const maxEntries = Number.isInteger(options.maxEntries) && options.maxEntries > 0 ? options.maxEntries : 20;
  const maxBytes = Number.isFinite(options.maxBytes) && options.maxBytes > 0 ? options.maxBytes : 32 * 1024 * 1024;
  const measure = typeof options.measure === 'function' ? options.measure : () => 1;
  const expiresAt = typeof options.expiresAt === 'function' ? options.expiresAt : () => null;
  let retainedBytes = 0;
  function cleanup(now = Date.now()) {
    for (const [key, value] of entries) {
      const expiry = expiresAt(value);
      if (Number.isFinite(expiry) && expiry <= now) {
        retainedBytes -= measure(value);
        entries.delete(key);
      }
    }
  }
  function get(key, now = Date.now()) { cleanup(now); return entries.get(key); }
  function set(key, value) {
    cleanup();
    const previous = entries.get(key);
    const nextBytes = measure(value);
    const currentBytes = retainedBytes - (previous ? measure(previous) : 0);
    if (!Number.isFinite(nextBytes) || nextBytes < 0 ||
        (!previous && entries.size >= maxEntries) ||
        currentBytes + nextBytes > maxBytes) return false;
    entries.set(key, value);
    retainedBytes = currentBytes + nextBytes;
    return true;
  }
  function remove(key) {
    const previous = entries.get(key);
    if (!previous) return false;
    retainedBytes -= measure(previous);
    return entries.delete(key);
  }
  return { get, set, delete: remove, cleanup,
    get size() { return entries.size; },
    get retainedBytes() { return retainedBytes; } };
}
module.exports = { createBoundedMap };
