const { ObjectId } = require("mongodb");

/**
 * Strict, synchronous-mutation in-memory stand-in for a MongoDB Db used in tests.
 * Preserves ObjectId and Date instances (never uses structuredClone/JSON round-trip),
 * enforces unique (and sparse-unique) indexes with error code 11000, implements the
 * Mongo query operators used by the server, applies inclusion/exclusion projections,
 * and performs findOneAndDelete atomically (no await before splice).
 *
 * Never connects to any network or real database.
 */

function isPlainObject(v) {
  return v !== null && typeof v === "object" && (v.constructor === Object || Object.getPrototypeOf(v) === null);
}

function cloneValue(v) {
  if (v instanceof ObjectId) return new ObjectId(Buffer.from(v.id));
  if (v instanceof Date) return new Date(v.getTime());
  if (v instanceof RegExp) return new RegExp(v.source, v.flags);
  if (Array.isArray(v)) return v.map(cloneValue);
  if (isPlainObject(v)) {
    const out = {};
    for (const [k, val] of Object.entries(v)) out[k] = cloneValue(val);
    return out;
  }
  return v;
}

function getPath(obj, keyPath) {
  return keyPath.split(".").reduce((acc, k) => (acc === null || acc === undefined ? undefined : acc[k]), obj);
}

function cmp(a, b) {
  const va = a instanceof Date ? a.getTime() : a;
  const vb = b instanceof Date ? b.getTime() : b;
  if (va < vb) return -1;
  if (va > vb) return 1;
  return 0;
}

function equalVals(a, b) {
  if (a instanceof ObjectId || b instanceof ObjectId) {
    return a instanceof ObjectId && b instanceof ObjectId && a.equals(b);
  }
  if (a instanceof Date || b instanceof Date) {
    return a instanceof Date && b instanceof Date && a.getTime() === b.getTime();
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => equalVals(x, b[i]));
  }
  return a === b;
}

function matchValue(val, cond) {
  if (cond instanceof RegExp) {
    return typeof val === "string" && cond.test(val);
  }
  if (cond !== null && typeof cond === "object" && !(cond instanceof ObjectId) && !(cond instanceof Date) && !Array.isArray(cond)) {
    const keys = Object.keys(cond);
    if (keys.some((k) => k.startsWith("$"))) {
      for (const op of keys) {
        const operand = cond[op];
        switch (op) {
          case "$gt":
            if (val === undefined || val === null || cmp(val, operand) <= 0) return false;
            break;
          case "$gte":
            if (val === undefined || val === null || cmp(val, operand) < 0) return false;
            break;
          case "$lt":
            if (val === undefined || val === null || cmp(val, operand) >= 0) return false;
            break;
          case "$lte":
            if (val === undefined || val === null || cmp(val, operand) > 0) return false;
            break;
          case "$ne":
            if (equalVals(val, operand)) return false;
            break;
          case "$in":
            if (!Array.isArray(operand) || !operand.some((x) => equalVals(val, x))) return false;
            break;
          case "$nin":
            if (Array.isArray(operand) && operand.some((x) => equalVals(val, x))) return false;
            break;
          case "$exists":
            if ((val !== undefined) !== Boolean(operand)) return false;
            break;
          case "$regex": {
            const re = operand instanceof RegExp ? operand : new RegExp(operand, cond.$options || "");
            if (typeof val !== "string" || !re.test(val)) return false;
            break;
          }
          case "$options":
            break;
          default:
            throw new Error(`InMemoryDb: unsupported query operator ${op}`);
        }
      }
      return true;
    }
  }
  return equalVals(val, cond);
}

function matchFilter(doc, filter) {
  if (!filter) return true;
  for (const [key, cond] of Object.entries(filter)) {
    if (key === "$and") {
      if (!cond.every((sub) => matchFilter(doc, sub))) return false;
      continue;
    }
    if (key === "$or") {
      if (!cond.some((sub) => matchFilter(doc, sub))) return false;
      continue;
    }
    if (!matchValue(getPath(doc, key), cond)) return false;
  }
  return true;
}

function applyProjection(doc, projection) {
  const cloned = cloneValue(doc);
  if (!projection || Object.keys(projection).length === 0) return cloned;
  const keys = Object.keys(projection).filter((k) => k !== "_id");
  const inclusion = keys.some((k) => Boolean(projection[k])) || (keys.length === 0 && projection._id === 1);
  if (inclusion) {
    const out = {};
    if (projection._id !== 0 && cloned._id !== undefined) out._id = cloned._id;
    for (const k of keys) {
      if (projection[k] && cloned[k] !== undefined) out[k] = cloned[k];
    }
    return out;
  }
  for (const k of Object.keys(projection)) {
    if (!projection[k]) delete cloned[k];
  }
  return cloned;
}

function sortDocs(docs, spec) {
  const entries = Object.entries(spec || {});
  if (!entries.length) return docs;
  return [...docs].sort((a, b) => {
    for (const [k, dir] of entries) {
      const va = getPath(a, k);
      const vb = getPath(b, k);
      if (va === undefined && vb === undefined) continue;
      if (va === undefined) return dir >= 0 ? -1 : 1;
      if (vb === undefined) return dir >= 0 ? 1 : -1;
      const c = cmp(va, vb);
      if (c !== 0) return dir >= 0 ? c : -c;
    }
    return 0;
  });
}

class InMemoryCursor {
  constructor(docs) {
    this._docs = docs.map(cloneValue);
    this._sort = null;
    this._skip = 0;
    this._limit = null;
    this._projection = null;
  }
  sort(spec) {
    this._sort = spec;
    return this;
  }
  skip(n) {
    this._skip = n;
    return this;
  }
  limit(n) {
    this._limit = n;
    return this;
  }
  project(p) {
    this._projection = p;
    return this;
  }
  async toArray() {
    let out = sortDocs(this._docs, this._sort);
    if (this._skip) out = out.slice(this._skip);
    if (this._limit !== null) out = out.slice(0, this._limit);
    return out.map((d) => applyProjection(d, this._projection));
  }
}

class InMemoryCollection {
  constructor(db, name) {
    this._db = db;
    this.collectionName = name;
    this._docs = [];
    this._indexes = [];
  }

  async createIndex(keys, options = {}) {
    this._indexes.push({ keys: { ...keys }, options: { ...options } });
    return Object.keys(keys).map((k) => `${k}_${keys[k]}`).join("_");
  }

  _checkUnique(candidate, ignoreId) {
    for (const { keys, options } of this._indexes) {
      if (!options.unique) continue;
      const fields = Object.keys(keys);
      const keyMissing = (doc) => fields.some((f) => getPath(doc, f) === undefined);
      if (options.sparse && keyMissing(candidate)) continue;
      for (const existing of this._docs) {
        if (ignoreId !== undefined && ignoreId !== null && existing._id && existing._id.equals(ignoreId)) continue;
        if (options.sparse && keyMissing(existing)) continue;
        const allMatch = fields.every((f) => equalVals(getPath(existing, f), getPath(candidate, f)));
        if (allMatch) {
          const err = new Error(`E11000 duplicate key error on ${this.collectionName} index ${JSON.stringify(keys)}`);
          err.code = 11000;
          throw err;
        }
      }
    }
  }

  _runFaultHook(op, args) {
    if (typeof this._db._faultHook === "function") {
      const err = this._db._faultHook(op, this.collectionName, args);
      if (err) throw err;
    }
  }

  async findOne(filter = {}, options = {}) {
    this._runFaultHook("findOne", [filter]);
    let matches = this._docs.filter((d) => matchFilter(d, filter));
    if (options.sort) matches = sortDocs(matches, options.sort);
    return matches.length ? applyProjection(matches[0], options.projection) : null;
  }

  find(filter = {}, options = {}) {
    this._runFaultHook("find", [filter]);
    const cursor = new InMemoryCursor(this._docs.filter((d) => matchFilter(d, filter)));
    if (options.projection) cursor.project(options.projection);
    if (options.sort) cursor.sort(options.sort);
    return cursor;
  }

  async insertOne(doc) {
    this._runFaultHook("insertOne", [doc]);
    const record = cloneValue(doc);
    if (record._id === undefined) record._id = new ObjectId();
    this._checkUnique(record, null);
    this._docs.push(record);
    return { acknowledged: true, insertedId: cloneValue(record._id) };
  }

  async insertMany(docs) {
    const ids = [];
    for (const doc of docs) {
      const res = await this.insertOne(doc);
      ids.push(res.insertedId);
    }
    return { acknowledged: true, insertedIds: ids };
  }

  async updateOne(filter, update, options = {}) {
    this._runFaultHook("updateOne", [filter, update]);
    const idx = this._docs.findIndex((d) => matchFilter(d, filter));
    if (idx === -1) {
      if (options.upsert) {
        const base = {};
        for (const [k, v] of Object.entries(filter)) {
          if (!k.startsWith("$") && (typeof v !== "object" || v instanceof ObjectId || v instanceof Date || v === null)) {
            base[k] = v;
          }
        }
        this._applyUpdate(base, update);
        await this.insertOne(base);
        return { acknowledged: true, matchedCount: 0, modifiedCount: 0, upsertedId: cloneValue(base._id || null) };
      }
      return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    }
    const next = cloneValue(this._docs[idx]);
    this._applyUpdate(next, update);
    this._checkUnique(next, next._id);
    this._docs[idx] = next;
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  }

  _applyUpdate(target, update) {
    for (const [op, fields] of Object.entries(update)) {
      if (op === "$set") {
        for (const [k, v] of Object.entries(fields)) target[k] = cloneValue(v);
      } else if (op === "$inc") {
        for (const [k, v] of Object.entries(fields)) target[k] = (typeof target[k] === "number" ? target[k] : 0) + v;
      } else if (op === "$unset") {
        for (const k of Object.keys(fields)) delete target[k];
      } else {
        throw new Error(`InMemoryDb: unsupported update operator ${op}`);
      }
    }
  }

  async deleteOne(filter) {
    this._runFaultHook("deleteOne", [filter]);
    const idx = this._docs.findIndex((d) => matchFilter(d, filter));
    if (idx === -1) return { acknowledged: true, deletedCount: 0 };
    this._docs.splice(idx, 1);
    return { acknowledged: true, deletedCount: 1 };
  }

  async findOneAndDelete(filter, options = {}) {
    this._runFaultHook("findOneAndDelete", [filter]);
    let candidates = this._docs.map((d, idx) => ({ d, idx })).filter(({ d }) => matchFilter(d, filter));
    if (options.sort) {
      const sorted = sortDocs(candidates.map((c) => c.d), options.sort);
      const firstSorted = sorted[0];
      candidates = candidates.filter((c) => c.d === firstSorted);
    }
    if (!candidates.length) return null;
    const { d } = candidates[0];
    const pos = this._docs.indexOf(d);
    const [removed] = this._docs.splice(pos, 1);
    return applyProjection(removed, options.projection);
  }

  async countDocuments(filter = {}) {
    this._runFaultHook("countDocuments", [filter]);
    return this._docs.filter((d) => matchFilter(d, filter)).length;
  }

  async aggregate() {
    throw new Error("InMemoryDb: aggregate is not supported — server stats are computed in JS by design.");
  }

  _rawDocs() {
    return this._docs;
  }
}

class InMemoryDb {
  constructor() {
    this._collections = new Map();
    this._faultHook = null;
  }

  collection(name) {
    if (!this._collections.has(name)) {
      this._collections.set(name, new InMemoryCollection(this, name));
    }
    return this._collections.get(name);
  }

  async seed(name, docs) {
    const col = this.collection(name);
    for (const doc of docs) {
      const withDefaults = name === "users" && doc.tokenVersion === undefined ? { ...doc, tokenVersion: 0 } : doc;
      await col.insertOne(withDefaults);
    }
  }

  _raw(name) {
    return this.collection(name)._rawDocs();
  }
}

module.exports = { InMemoryDb, ObjectId };
