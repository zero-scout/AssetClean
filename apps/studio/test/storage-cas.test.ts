import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as accountApi from "../src/account/api";
import * as cloudApi from "../src/cloud/api";
import { pullProject, pullVersion, readCloudLink, unpack, type CloudDoc } from "../src/cloud/sync";
import { createNode, createProject, type StudioProject } from "../src/model";
import { persistProjectToLocal, prepareLeaveOrReplaceProjectGuard } from "../src/project-lifecycle";
import * as thumbnailMod from "../src/workbench/thumbnail";
import {
  closeStorageDb,
  collectUnreferencedBlobs,
  deleteProject,
  duplicateProject,
  hashBlob,
  listProjects,
  listVersions,
  loadAllFullProjects,
  loadProject,
  confirmCloudSave,
  linkUploadedProject,
  loadProjectMeta,
  loadThumbnail,
  loadVersion,
  lookupLocalBlobs,
  migrateLegacyProjects,
  pinBlobHashes,
  renameProject,
  restoreProject,
  saveProject,
  setAutoMigrationEnabled,
  setCloudLink,
  snapshotProject,
  trashProject,
  type CloudLink,
} from "../src/workbench/storage";

/* ============================================================================
   Spec-faithful In-Memory IndexedDB Engine (multi-tab versionchange/onblocked,
   atomic multi-store readwrite serialization + rollback on abort, compound
   indexes, key ranges, cursors, and detailed I/O instrumentation).
   ============================================================================ */

type StoreStats = {
  reads: number;
  keyReads: number;
  writes: number;
  deletes: number;
  blobWrites: number;
  blobReads: number;
  jsonBytesWritten: number;
};

type KeyPart = number | string | KeyPart[];

function compareIdbKeys(a: unknown, b: unknown): number {
  if (a === b) return 0;
  const rank = (v: unknown) => (typeof v === "number" ? 1 : typeof v === "string" ? 2 : Array.isArray(v) ? 3 : 4);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (typeof a === "number" && typeof b === "number") return a - b;
  if (typeof a === "string" && typeof b === "string") return a < b ? -1 : 1;
  if (Array.isArray(a) && Array.isArray(b)) {
    const len = Math.min(a.length, b.length);
    for (let i = 0; i < len; i += 1) {
      const cmp = compareIdbKeys(a[i], b[i]);
      if (cmp !== 0) return cmp;
    }
    return a.length - b.length;
  }
  return String(a) < String(b) ? -1 : 1;
}

class MockIDBKeyRange {
  readonly lower: unknown;
  readonly upper: unknown;
  readonly lowerOpen: boolean;
  readonly upperOpen: boolean;

  constructor(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false) {
    this.lower = lower;
    this.upper = upper;
    this.lowerOpen = lowerOpen;
    this.upperOpen = upperOpen;
  }

  includes(key: unknown): boolean {
    if (this.lower !== undefined) {
      const cmp = compareIdbKeys(key, this.lower);
      if (cmp < 0 || (cmp === 0 && this.lowerOpen)) return false;
    }
    if (this.upper !== undefined) {
      const cmp = compareIdbKeys(key, this.upper);
      if (cmp > 0 || (cmp === 0 && this.upperOpen)) return false;
    }
    return true;
  }

  static only(value: unknown): MockIDBKeyRange {
    return new MockIDBKeyRange(value, value, false, false);
  }

  static bound(lower: unknown, upper: unknown, lowerOpen = false, upperOpen = false): MockIDBKeyRange {
    return new MockIDBKeyRange(lower, upper, lowerOpen, upperOpen);
  }
}

function clonePreservingBlobs<T>(value: T): T {
  if (value === null || value === undefined || typeof value !== "object") return value;
  if (value instanceof Blob) return value;
  if (Array.isArray(value)) return value.map((item) => clonePreservingBlobs(item)) as unknown as T;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (v !== undefined) out[k] = clonePreservingBlobs(v);
  }
  return out as T;
}

function countBlobsInValue(value: unknown): number {
  if (value === null || value === undefined || typeof value !== "object") return 0;
  if (value instanceof Blob) return 1;
  if (Array.isArray(value)) return value.reduce((sum, item) => sum + countBlobsInValue(item), 0);
  let total = 0;
  for (const v of Object.values(value)) total += countBlobsInValue(v);
  return total;
}

function measureJsonBytesWithoutBlobs(value: unknown): number {
  const json = JSON.stringify(value, (_k, v) => (v instanceof Blob ? undefined : v));
  return json ? json.length : 0;
}

function extractKey(record: unknown, keyPath: string | string[]): unknown {
  if (!record || typeof record !== "object") return undefined;
  const obj = record as Record<string, unknown>;
  if (Array.isArray(keyPath)) {
    const parts = keyPath.map((k) => obj[k]);
    return parts.some((p) => p === undefined) ? undefined : parts;
  }
  return obj[keyPath];
}

function keyToMapId(key: unknown): string {
  return JSON.stringify(key);
}

interface InternalStoreDef {
  name: string;
  keyPath: string;
  indexes: Map<string, string | string[]>;
  data: Map<string, { key: unknown; value: unknown }>;
}

interface InternalDbState {
  name: string;
  version: number;
  stores: Map<string, InternalStoreDef>;
  connections: Set<MockIDBDatabase>;
  activeRwTx: MockIDBTransaction | null;
  rwQueue: Array<() => void>;
}

class MockDOMStringList extends Array<string> {
  contains(name: string): boolean {
    return this.includes(name);
  }
  item(index: number): string | null {
    return this[index] ?? null;
  }
}

class MockIDBRequest<T = unknown> {
  result!: T;
  error: DOMException | Error | null = null;
  readyState: "pending" | "done" = "pending";
  onsuccess: ((ev: Event) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  onupgradeneeded: ((ev: Event) => unknown) | null = null;
  onblocked: ((ev: Event) => unknown) | null = null;
  transaction: MockIDBTransaction | null = null;
}

class MockIDBCursor {
  readonly source: MockIDBObjectStore | MockIDBIndex;
  readonly direction: IDBCursorDirection;
  readonly key: unknown;
  readonly primaryKey: unknown;
  readonly value: unknown;
  private readonly onContinue: () => void;
  private readonly onDelete: () => MockIDBRequest<undefined>;

  constructor(opts: {
    source: MockIDBObjectStore | MockIDBIndex;
    direction: IDBCursorDirection;
    key: unknown;
    primaryKey: unknown;
    value: unknown;
    onContinue: () => void;
    onDelete: () => MockIDBRequest<undefined>;
  }) {
    this.source = opts.source;
    this.direction = opts.direction;
    this.key = opts.key;
    this.primaryKey = opts.primaryKey;
    this.value = opts.value;
    this.onContinue = opts.onContinue;
    this.onDelete = opts.onDelete;
  }

  continue(): void {
    this.onContinue();
  }

  delete(): MockIDBRequest<undefined> {
    return this.onDelete();
  }
}

class MockIDBIndex {
  readonly name: string;
  readonly keyPath: string | string[];
  private readonly store: MockIDBObjectStore;

  constructor(store: MockIDBObjectStore, name: string, keyPath: string | string[]) {
    this.store = store;
    this.name = name;
    this.keyPath = keyPath;
  }

  private matchesQuery(indexKey: unknown, query?: unknown): boolean {
    if (query === undefined || query === null) return true;
    if (query instanceof MockIDBKeyRange) return query.includes(indexKey);
    return compareIdbKeys(indexKey, query) === 0;
  }

  private sortedEntries(query?: unknown, direction: IDBCursorDirection = "next") {
    const entries: Array<{ indexKey: unknown; primaryKey: unknown; value: unknown }> = [];
    for (const entry of this.store._map().values()) {
      const ik = extractKey(entry.value, this.keyPath);
      if (ik === undefined) continue;
      if (!this.matchesQuery(ik, query)) continue;
      entries.push({ indexKey: ik, primaryKey: entry.key, value: entry.value });
    }
    entries.sort((a, b) => {
      const cmp = compareIdbKeys(a.indexKey, b.indexKey);
      return cmp !== 0 ? cmp : compareIdbKeys(a.primaryKey, b.primaryKey);
    });
    if (direction === "prev" || direction === "prevunique") entries.reverse();
    return entries;
  }

  getAll(query?: unknown): MockIDBRequest<unknown[]> {
    return this.store._tx._enqueue(() => {
      const items = this.sortedEntries(query, "next").map((e) => clonePreservingBlobs(e.value));
      this.store._recordRead(items);
      return items;
    });
  }

  openCursor(query?: unknown, direction: IDBCursorDirection = "next"): MockIDBRequest<MockIDBCursor | null> {
    return this._openCursor(query, direction, false);
  }

  openKeyCursor(query?: unknown, direction: IDBCursorDirection = "next"): MockIDBRequest<MockIDBCursor | null> {
    return this._openCursor(query, direction, true);
  }

  private _openCursor(
    query: unknown,
    direction: IDBCursorDirection,
    keyOnly: boolean,
  ): MockIDBRequest<MockIDBCursor | null> {
    const req = new MockIDBRequest<MockIDBCursor | null>();
    req.transaction = this.store._tx;
    let items: Array<{ indexKey: unknown; primaryKey: unknown; value: unknown }> | null = null;
    let idx = 0;

    const step = () => {
      this.store._tx._scheduleRequest(req, () => {
        if (items === null) items = this.sortedEntries(query, direction);
        if (idx >= items.length) return null;
        const current = items[idx++]!;
        if (keyOnly) {
          this.store._recordKeyRead();
        } else {
          this.store._recordRead(current.value);
        }
        return new MockIDBCursor({
          source: this,
          direction,
          key: current.indexKey,
          primaryKey: current.primaryKey,
          value: keyOnly ? undefined : clonePreservingBlobs(current.value),
          onContinue: step,
          onDelete: () => this.store.delete(current.primaryKey),
        });
      });
    };
    step();
    return req;
  }
}

class MockIDBObjectStore {
  readonly name: string;
  readonly keyPath: string;
  readonly _tx: MockIDBTransaction;
  private readonly def: InternalStoreDef;

  constructor(tx: MockIDBTransaction, def: InternalStoreDef) {
    this._tx = tx;
    this.def = def;
    this.name = def.name;
    this.keyPath = def.keyPath;
  }

  _map(): Map<string, { key: unknown; value: unknown }> {
    return this._tx._workingMap(this.name);
  }

  _recordRead(value: unknown): void {
    const st = this._tx._harness._statsOf(this.name);
    st.reads += 1;
    st.blobReads += countBlobsInValue(value);
  }

  _recordKeyRead(): void {
    const st = this._tx._harness._statsOf(this.name);
    st.keyReads += 1;
  }

  createIndex(name: string, keyPath: string | string[]): MockIDBIndex {
    this.def.indexes.set(name, keyPath);
    return new MockIDBIndex(this, name, keyPath);
  }

  index(name: string): MockIDBIndex {
    const kp = this.def.indexes.get(name);
    if (!kp) throw new Error(`Index ${name} not found on store ${this.name}`);
    return new MockIDBIndex(this, name, kp);
  }

  get(key: unknown): MockIDBRequest<unknown> {
    return this._tx._enqueue(() => {
      const entry = this._map().get(keyToMapId(key));
      const val = entry ? clonePreservingBlobs(entry.value) : undefined;
      this._recordRead(val);
      return val;
    });
  }

  getKey(key: unknown): MockIDBRequest<unknown> {
    return this._tx._enqueue(() => {
      this._recordKeyRead();
      const entry = this._map().get(keyToMapId(key));
      return entry ? entry.key : undefined;
    });
  }

  getAll(): MockIDBRequest<unknown[]> {
    return this._tx._enqueue(() => {
      const entries = [...this._map().values()].sort((a, b) => compareIdbKeys(a.key, b.key));
      const values = entries.map((e) => clonePreservingBlobs(e.value));
      this._recordRead(values);
      return values;
    });
  }

  getAllKeys(): MockIDBRequest<unknown[]> {
    return this._tx._enqueue(() => {
      this._recordKeyRead();
      const entries = [...this._map().values()].sort((a, b) => compareIdbKeys(a.key, b.key));
      return entries.map((e) => e.key);
    });
  }

  count(): MockIDBRequest<number> {
    return this._tx._enqueue(() => {
      this._recordKeyRead();
      return this._map().size;
    });
  }

  put(value: unknown): MockIDBRequest<unknown> {
    if (this._tx.mode === "readonly") throw new Error("Cannot put in readonly transaction");
    return this._tx._enqueue(() => {
      const key = extractKey(value, this.keyPath);
      if (key === undefined) throw new Error(`Missing keyPath "${this.keyPath}" on put into ${this.name}`);
      const cloned = clonePreservingBlobs(value);
      this._map().set(keyToMapId(key), { key, value: cloned });
      const st = this._tx._harness._statsOf(this.name);
      st.writes += 1;
      st.blobWrites += countBlobsInValue(cloned);
      st.jsonBytesWritten += measureJsonBytesWithoutBlobs(cloned);
      return key;
    });
  }

  delete(key: unknown): MockIDBRequest<undefined> {
    if (this._tx.mode === "readonly") throw new Error("Cannot delete in readonly transaction");
    return this._tx._enqueue(() => {
      this._map().delete(keyToMapId(key));
      const st = this._tx._harness._statsOf(this.name);
      st.deletes += 1;
      return undefined;
    });
  }

  openCursor(query?: unknown, direction: IDBCursorDirection = "next"): MockIDBRequest<MockIDBCursor | null> {
    return this._openCursor(query, direction, false);
  }

  openKeyCursor(query?: unknown, direction: IDBCursorDirection = "next"): MockIDBRequest<MockIDBCursor | null> {
    return this._openCursor(query, direction, true);
  }

  private _openCursor(
    query: unknown,
    direction: IDBCursorDirection,
    keyOnly: boolean,
  ): MockIDBRequest<MockIDBCursor | null> {
    const req = new MockIDBRequest<MockIDBCursor | null>();
    req.transaction = this._tx;
    let items: Array<{ key: unknown; value: unknown }> | null = null;
    let idx = 0;

    const step = () => {
      this._tx._scheduleRequest(req, () => {
        if (items === null) {
          items = [...this._map().values()]
            .filter((e) => {
              if (query === undefined || query === null) return true;
              if (query instanceof MockIDBKeyRange) return query.includes(e.key);
              return compareIdbKeys(e.key, query) === 0;
            })
            .sort((a, b) => compareIdbKeys(a.key, b.key));
          if (direction === "prev" || direction === "prevunique") items.reverse();
        }
        if (idx >= items.length) return null;
        const current = items[idx++]!;
        if (keyOnly) this._recordKeyRead();
        else this._recordRead(current.value);
        return new MockIDBCursor({
          source: this,
          direction,
          key: current.key,
          primaryKey: current.key,
          value: keyOnly ? undefined : clonePreservingBlobs(current.value),
          onContinue: step,
          onDelete: () => this.delete(current.key),
        });
      });
    };
    step();
    return req;
  }
}

class MockIDBTransaction {
  readonly mode: IDBTransactionMode;
  readonly db: MockIDBDatabase;
  readonly _harness: InMemoryIdbHarness;
  private readonly scope: Set<string>;
  private readonly state: InternalDbState;
  private workingCopies = new Map<string, Map<string, { key: unknown; value: unknown }>>();
  private pendingOps: Array<() => void> = [];
  private started = false;
  private finished = false;
  private aborted = false;
  private pumpScheduled = false;

  error: Error | null = null;
  oncomplete: ((ev: Event) => unknown) | null = null;
  onerror: ((ev: Event) => unknown) | null = null;
  onabort: ((ev: Event) => unknown) | null = null;

  constructor(
    harness: InMemoryIdbHarness,
    db: MockIDBDatabase,
    state: InternalDbState,
    storeNames: string[],
    mode: IDBTransactionMode,
  ) {
    this._harness = harness;
    this.db = db;
    this.state = state;
    this.mode = mode;
    this.scope = new Set(storeNames);
    for (const name of storeNames) {
      if (!state.stores.has(name)) {
        throw new Error(`NotFoundError: Object store "${name}" not found`);
      }
    }
    this._harness.txCount += 1;
    if (mode === "readwrite") {
      this._harness.rwTxCount += 1;
      this._acquireRwLock();
    } else {
      this._begin();
    }
  }

  private _acquireRwLock(): void {
    const start = () => {
      this.state.activeRwTx = this;
      this._begin();
    };
    if (!this.state.activeRwTx) {
      start();
    } else {
      this.state.rwQueue.push(start);
    }
  }

  private _releaseRwLock(): void {
    if (this.state.activeRwTx === this) {
      this.state.activeRwTx = null;
      const next = this.state.rwQueue.shift();
      if (next) queueMicrotask(next);
    }
  }

  private _begin(): void {
    this.started = true;
    for (const name of this.scope) {
      const def = this.state.stores.get(name)!;
      if (this.mode === "readwrite") {
        const copy = new Map<string, { key: unknown; value: unknown }>();
        for (const [k, v] of def.data) copy.set(k, { key: v.key, value: clonePreservingBlobs(v.value) });
        this.workingCopies.set(name, copy);
      } else {
        this.workingCopies.set(name, def.data);
      }
    }
    this._schedulePump();
  }

  _workingMap(name: string): Map<string, { key: unknown; value: unknown }> {
    const m = this.workingCopies.get(name);
    if (!m) throw new Error(`Store "${name}" is not in transaction scope`);
    return m;
  }

  objectStore(name: string): MockIDBObjectStore {
    if (!this.scope.has(name)) throw new Error(`NotFoundError: Store "${name}" not in transaction scope`);
    const def = this.state.stores.get(name)!;
    return new MockIDBObjectStore(this, def);
  }

  _enqueue<T>(op: () => T): MockIDBRequest<T> {
    const req = new MockIDBRequest<T>();
    req.transaction = this;
    this._scheduleRequest(req, op);
    return req;
  }

  _scheduleRequest<T>(req: MockIDBRequest<T>, op: () => T): void {
    if (this.finished || this.aborted) throw new Error("InvalidStateError: Transaction is already finished");
    this.pendingOps.push(() => {
      if (this.aborted || this.finished) return;
      try {
        req.result = op();
        req.readyState = "done";
        req.onsuccess?.(new Event("success"));
      } catch (err) {
        req.error = err instanceof Error ? err : new Error(String(err));
        this.error = req.error;
        req.onerror?.(new Event("error"));
        this.abort();
      }
    });
    if (this.started) this._schedulePump();
  }

  private _schedulePump(): void {
    if (this.pumpScheduled || this.finished || this.aborted) return;
    this.pumpScheduled = true;
    queueMicrotask(() => {
      this.pumpScheduled = false;
      this._pump();
    });
  }

  private _pump(): void {
    if (this.finished || this.aborted) return;
    if (this.pendingOps.length > 0) {
      const op = this.pendingOps.shift()!;
      op();
      if (!this.aborted && !this.finished) {
        this._schedulePump();
      }
      return;
    }
    // No pending operations left: commit atomically!
    this._commit();
  }

  private _commit(): void {
    if (this.finished || this.aborted) return;
    this.finished = true;
    if (this.mode === "readwrite") {
      for (const [name, copy] of this.workingCopies) {
        this.state.stores.get(name)!.data = copy;
      }
    }
    this._releaseRwLock();
    this.oncomplete?.(new Event("complete"));
  }

  abort(): void {
    if (this.finished || this.aborted) return;
    this.aborted = true;
    this.finished = true;
    this.pendingOps.length = 0;
    // Working copies are discarded; committed stores remain untouched (100% atomic rollback!)
    this._releaseRwLock();
    queueMicrotask(() => {
      this.onabort?.(new Event("abort"));
    });
  }
}

class MockIDBDatabase {
  readonly name: string;
  readonly version: number;
  readonly _state: InternalDbState;
  private readonly harness: InMemoryIdbHarness;
  private closed = false;
  onversionchange: ((ev: IDBVersionChangeEvent) => unknown) | null = null;
  onclose: ((ev: Event) => unknown) | null = null;

  constructor(harness: InMemoryIdbHarness, state: InternalDbState, version: number) {
    this.harness = harness;
    this._state = state;
    this.name = state.name;
    this.version = version;
    state.connections.add(this);
  }

  get objectStoreNames(): DOMStringList {
    return new MockDOMStringList(...this._state.stores.keys()) as unknown as DOMStringList;
  }

  createObjectStore(name: string, options?: { keyPath?: string }): MockIDBObjectStore {
    const def: InternalStoreDef = {
      name,
      keyPath: options?.keyPath ?? "id",
      indexes: new Map(),
      data: new Map(),
    };
    this._state.stores.set(name, def);
    const dummyTx = {
      _harness: this.harness,
      mode: "versionchange" as IDBTransactionMode,
      _workingMap: (n: string) => this._state.stores.get(n)!.data,
    } as unknown as MockIDBTransaction;
    return new MockIDBObjectStore(dummyTx, def);
  }

  transaction(storeNames: string | string[], mode: IDBTransactionMode = "readonly"): MockIDBTransaction {
    if (this.closed) throw new Error("InvalidStateError: Database connection is closing");
    const list = Array.isArray(storeNames) ? storeNames : [storeNames];
    return new MockIDBTransaction(this.harness, this, this._state, list, mode);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this._state.connections.delete(this);
    this.harness._onConnectionClosed(this._state.name);
  }
}

class InMemoryIdbHarness {
  private readonly dbs = new Map<string, InternalDbState>();
  private readonly blockedWaiters = new Map<string, Array<() => void>>();
  private stats = new Map<string, StoreStats>();
  txCount = 0;
  rwTxCount = 0;

  resetStats(): void {
    this.stats.clear();
    this.txCount = 0;
    this.rwTxCount = 0;
  }

  _statsOf(storeName: string): StoreStats {
    let st = this.stats.get(storeName);
    if (!st) {
      st = { reads: 0, keyReads: 0, writes: 0, deletes: 0, blobWrites: 0, blobReads: 0, jsonBytesWritten: 0 };
      this.stats.set(storeName, st);
    }
    return st;
  }

  getStats(storeName: string): StoreStats {
    return { ...this._statsOf(storeName) };
  }

  getTotalStats(): StoreStats {
    const total: StoreStats = { reads: 0, keyReads: 0, writes: 0, deletes: 0, blobWrites: 0, blobReads: 0, jsonBytesWritten: 0 };
    for (const st of this.stats.values()) {
      total.reads += st.reads;
      total.keyReads += st.keyReads;
      total.writes += st.writes;
      total.deletes += st.deletes;
      total.blobWrites += st.blobWrites;
      total.blobReads += st.blobReads;
      total.jsonBytesWritten += st.jsonBytesWritten;
    }
    return total;
  }

  inspectStore(dbName: string, storeName: string): Array<{ key: unknown; value: unknown }> {
    const db = this.dbs.get(dbName);
    const store = db?.stores.get(storeName);
    if (!store) return [];
    return [...store.data.values()];
  }

  mutateStoreDirectly(
    dbName: string,
    storeName: string,
    mutator: (data: Map<string, { key: unknown; value: unknown }>) => void,
  ): void {
    const db = this.dbs.get(dbName);
    const store = db?.stores.get(storeName);
    if (!store) throw new Error(`Store ${storeName} not found in ${dbName}`);
    mutator(store.data);
  }

  _onConnectionClosed(name: string): void {
    const state = this.dbs.get(name);
    if (!state || state.connections.size > 0) return;
    const waiters = this.blockedWaiters.get(name);
    if (waiters && waiters.length > 0) {
      this.blockedWaiters.delete(name);
      for (const fn of waiters) queueMicrotask(fn);
    }
  }

  factory(): IDBFactory {
    return {
      open: (name: string, requestedVersion?: number) => {
        const req = new MockIDBRequest<MockIDBDatabase>();
        queueMicrotask(() => {
          let state = this.dbs.get(name);
          if (!state) {
            state = {
              name,
              version: 0,
              stores: new Map(),
              connections: new Set(),
              activeRwTx: null,
              rwQueue: [],
            };
            this.dbs.set(name, state);
          }
          const targetVersion = requestedVersion ?? (state.version || 1);
          if (targetVersion < state.version) {
            req.error = new Error(`VersionError: requested ${targetVersion} < existing ${state.version}`);
            req.onerror?.(new Event("error"));
            return;
          }

          const finishOpen = () => {
            const oldVersion = state!.version;
            const needsUpgrade = targetVersion > oldVersion;
            const db = new MockIDBDatabase(this, state!, targetVersion);
            req.result = db;
            if (needsUpgrade) {
              state!.version = targetVersion;
              const ev = Object.assign(new Event("upgradeneeded"), {
                oldVersion,
                newVersion: targetVersion,
              });
              req.onupgradeneeded?.(ev);
            }
            req.readyState = "done";
            req.onsuccess?.(new Event("success"));
          };

          if (targetVersion > state.version && state.connections.size > 0) {
            // Fire onversionchange on every open connection (simulating other tabs!)
            const existing = [...state.connections];
            for (const conn of existing) {
              const ev = Object.assign(new Event("versionchange"), {
                oldVersion: state.version,
                newVersion: targetVersion,
              }) as unknown as IDBVersionChangeEvent;
              conn.onversionchange?.(ev);
            }
            if (state.connections.size > 0) {
              req.onblocked?.(new Event("blocked"));
              const list = this.blockedWaiters.get(name) ?? [];
              list.push(finishOpen);
              this.blockedWaiters.set(name, list);
              return;
            }
          }
          finishOpen();
        });
        return req as unknown as IDBOpenDBRequest;
      },
    } as unknown as IDBFactory;
  }
}

/* ============================================================================
   Test Helpers
   ============================================================================ */

function makeTestProject(
  name: string,
  blobs: { img?: Blob; fontTex?: Blob; audio?: Blob; animFrame?: Blob },
  extra?: Partial<StudioProject>,
): StudioProject {
  const base = createProject(name, 1280, 720);
  const assets: StudioProject["assets"] = [];
  const children = [];

  if (blobs.img) {
    assets.push({
      id: "asset_bg",
      kind: "image",
      fileName: "bg.png",
      relativePath: "assets/bg.png",
      mimeType: "image/png",
      width: 1280,
      height: 720,
      source: "psd",
      blob: blobs.img,
    });
    children.push({ ...createNode("image", "psd"), id: "node_bg", name: "背景图", assetId: "asset_bg" });
  }
  if (blobs.fontTex) {
    assets.push({
      id: "asset_fnt",
      kind: "bitmap-font",
      fileName: "score.fnt",
      relativePath: "assets/score.fnt",
      mimeType: "text/plain",
      width: 256,
      height: 128,
      source: "manual",
      blob: new Blob(["info face=Score"], { type: "text/plain" }),
      textureBlob: blobs.fontTex,
      texturePath: "assets/score.png",
    });
  }
  children.push({ ...createNode("text", "manual"), id: "node_title", name: "标题", text: name });

  return {
    ...base,
    assets,
    root: { ...base.root, children },
    ...(blobs.audio
      ? {
          audios: [
            {
              id: "aud_1",
              name: "按钮音效",
              fileName: "click.mp3",
              mimeType: "audio/mpeg",
              kind: "sfx",
              durationSec: 0.5,
              createdAt: 1000,
              blob: blobs.audio,
            },
          ],
        }
      : {}),
    ...(blobs.animFrame
      ? {
          animations: [
            {
              id: "anim_1",
              name: "spark",
              fps: 12,
              loop: "loop",
              width: 64,
              height: 64,
              createdAt: 1000,
              frames: [
                {
                  id: "f1",
                  name: "spark_01.png",
                  width: 64,
                  height: 64,
                  blob: blobs.animFrame,
                },
              ],
            },
          ],
        }
      : {}),
    ...extra,
  };
}

/** Seed a real v2 schema database ("projects" + "versions") with inline Blobs. */
async function seedLegacyV2Database(
  idb: IDBFactory,
  projects: Array<{
    id: string;
    name: string;
    createdAt: number;
    updatedAt: number;
    deletedAt?: number;
    source: "psd" | "png" | "blank";
    cloud?: CloudLink;
    thumbnail?: Blob;
    warnings: string[];
    project: StudioProject;
  }>,
  versions: Array<{
    vid: string;
    projectId: string;
    createdAt: number;
    nodeCount: number;
    label: string;
    hash: string;
    thumbnail?: Blob;
    project: StudioProject;
  }>,
): Promise<void> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const req = idb.open("cocos-ui-studio", 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains("projects")) d.createObjectStore("projects", { keyPath: "id" });
      if (!d.objectStoreNames.contains("versions")) {
        d.createObjectStore("versions", { keyPath: "vid" }).createIndex("projectId", "projectId");
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(["projects", "versions"], "readwrite");
    const pStore = tx.objectStore("projects");
    const vStore = tx.objectStore("versions");
    for (const p of projects) {
      pStore.put({
        id: p.id,
        name: p.name,
        createdAt: p.createdAt,
        updatedAt: p.updatedAt,
        ...(p.deletedAt !== undefined ? { deletedAt: p.deletedAt } : {}),
        width: p.project.canvas.width,
        height: p.project.canvas.height,
        source: p.source,
        nodeCount: p.project.root.children.length,
        ...(p.thumbnail ? { thumbnail: p.thumbnail } : {}),
        ...(p.cloud ? { cloud: p.cloud } : {}),
        warnings: p.warnings,
        project: p.project,
      });
    }
    for (const v of versions) {
      vStore.put(v);
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

  db.close();
}

/* ============================================================================
   Test Suite — Wave 2 Pillar 1 Verification Gates
   ============================================================================ */

describe("Wave 2 Pillar 1: IDB v3 CAS Storage, Online Migration, Single-Tx GC & HTTP Reuse", () => {
  let harness: InMemoryIdbHarness;
  const origIndexedDB = globalThis.indexedDB;
  const origKeyRange = globalThis.IDBKeyRange;

  beforeEach(() => {
    vi.restoreAllMocks();
    closeStorageDb();
    setAutoMigrationEnabled(false); // 确定性控制迁移时机
    harness = new InMemoryIdbHarness();
    vi.stubGlobal("indexedDB", harness.factory());
    vi.stubGlobal("IDBKeyRange", MockIDBKeyRange);
  });

  afterEach(() => {
    closeStorageDb();
    setAutoMigrationEnabled(true);
    vi.unstubAllGlobals();
    if (origIndexedDB !== undefined) {
      Object.defineProperty(globalThis, "indexedDB", { value: origIndexedDB, configurable: true, writable: true });
    }
    if (origKeyRange !== undefined) {
      Object.defineProperty(globalThis, "IDBKeyRange", { value: origKeyRange, configurable: true, writable: true });
    }
  });

  /* ------------------------------------------------------------------------
     Gate 1: v2 -> v3 Online Migration, Dual-Read Fallback & Crash Rollback
     ------------------------------------------------------------------------ */
  it("Gate 1: v2→v3 同步建表保旧数据 + 双读回退 + 迁移中途崩溃原子回滚 + 恢复后续迁 100% 比特一致", async () => {
    const sharedPng = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4, 5, 6])], { type: "image/png" });
    const exclusivePng = new Blob(["unique-project-2-png-bytes"], { type: "image/png" });
    const fontTex = new Blob(["bitmap-font-atlas-png"], { type: "image/png" });
    const audioBlob = new Blob(["mp3-click-sfx-bytes"], { type: "audio/mpeg" });
    const animBlob = new Blob(["anim-frame-01-png"], { type: "image/png" });
    const thumb1 = new Blob(["webp-thumb-1"], { type: "image/webp" });
    const thumb2 = new Blob(["webp-thumb-2"], { type: "image/webp" });

    const p1 = makeTestProject("旧项目A", { img: sharedPng, fontTex, audio: audioBlob, animFrame: animBlob });
    const p2 = makeTestProject("旧项目B", { img: sharedPng });
    const p3 = makeTestProject("旧项目C", { img: exclusivePng });

    await seedLegacyV2Database(
      harness.factory(),
      [
        {
          id: "legacy_1",
          name: "旧项目A",
          createdAt: 1000,
          updatedAt: 3000,
          source: "psd",
          cloud: { id: "c1", revision: 2, syncedAt: 2500, dirty: false, accountId: 101 },
          thumbnail: thumb1,
          warnings: ["warn-a"],
          project: p1,
        },
        {
          id: "legacy_2",
          name: "旧项目B",
          createdAt: 1100,
          updatedAt: 2000,
          source: "png",
          cloud: { id: "c2", revision: 1, syncedAt: 1900, dirty: true, accountId: 202 },
          thumbnail: thumb2,
          warnings: [],
          project: p2,
        },
        {
          id: "legacy_3",
          name: "旧项目C",
          createdAt: 1200,
          updatedAt: 1500,
          source: "blank",
          warnings: [],
          project: p3,
        },
      ],
      [
        { vid: "v1_1", projectId: "legacy_1", createdAt: 2100, nodeCount: 2, label: "初版", hash: "h1", thumbnail: thumb1, project: p1 },
        { vid: "v1_2", projectId: "legacy_1", createdAt: 2900, nodeCount: 2, label: "二版", hash: "h2", thumbnail: thumb1, project: p1 },
        { vid: "v2_1", projectId: "legacy_2", createdAt: 1800, nodeCount: 2, label: "B版1", hash: "h3", project: p2 },
        { vid: "v2_2", projectId: "legacy_2", createdAt: 1950, nodeCount: 2, label: "B版2", hash: "h4", project: p2 },
        { vid: "v3_1", projectId: "legacy_3", createdAt: 1400, nodeCount: 2, label: "C版1", hash: "h5", project: p3 },
      ],
    );

    // 1) 刚升级到 v3（尚未迁移）：旧表必须原封不动，且所有读接口通过双读回退正常工作
    const beforeList = await listProjects();
    expect(beforeList.map((x) => x.id)).toEqual(["legacy_1", "legacy_2", "legacy_3"]);
    expect(await beforeList[0]!.thumbnail!.text()).toBe("webp-thumb-1");
    expect(harness.inspectStore("cocos-ui-studio", "projects")).toHaveLength(3);
    expect(harness.inspectStore("cocos-ui-studio", "versions")).toHaveLength(5);

    const beforeLoaded1 = await loadProject("legacy_1");
    expect(beforeLoaded1?.cloud).toEqual(beforeList[0]?.cloud);
    expect(await beforeLoaded1!.project.assets[0]!.blob!.arrayBuffer()).toEqual(await sharedPng.arrayBuffer());
    expect(await beforeLoaded1!.project.assets[1]!.textureBlob!.text()).toBe("bitmap-font-atlas-png");
    expect(await beforeLoaded1!.project.audios![0]!.blob!.text()).toBe("mp3-click-sfx-bytes");
    expect(await beforeLoaded1!.project.animations![0]!.frames[0]!.blob.text()).toBe("anim-frame-01-png");
    expect((await listVersions("legacy_1")).map((v) => v.vid)).toEqual(["v1_2", "v1_1"]);

    // 2) 模拟迁移中途崩溃（在 legacy_2 提交前强行抛错中止事务）
    await expect(
      migrateLegacyProjects({
        onBeforeCommit: (pid) => {
          if (pid === "legacy_2") throw new Error("SIMULATED_TAB_CRASH_BEFORE_COMMIT");
        },
      }),
    ).rejects.toThrow("SIMULATED_TAB_CRASH_BEFORE_COMMIT");

    // 校验原子回滚：legacy_1 已安全落盘 v3 且离开旧表；legacy_2 与 legacy_3 在旧表 100% 完好且 v3 无半截脏数据
    expect(harness.inspectStore("cocos-ui-studio", "project_meta").map((e) => e.key)).toEqual(["legacy_1"]);
    expect(harness.inspectStore("cocos-ui-studio", "projects").map((e) => e.key).sort()).toEqual(["legacy_2", "legacy_3"]);
    expect(harness.inspectStore("cocos-ui-studio", "version_meta").map((e) => e.key).sort()).toEqual(["v1_1", "v1_2"]);
    expect(harness.inspectStore("cocos-ui-studio", "versions").map((e) => e.key).sort()).toEqual(["v2_1", "v2_2", "v3_1"]);

    // 崩溃重开后双读回退：3 个项目和 5 个版本全部比特一致可读！
    closeStorageDb();
    const midList = await listProjects();
    expect(midList.map((x) => x.id)).toEqual(["legacy_1", "legacy_2", "legacy_3"]);
    const midLoaded2 = await loadProject("legacy_2");
    expect(await midLoaded2!.project.assets[0]!.blob!.arrayBuffer()).toEqual(await sharedPng.arrayBuffer());

    // 3) 恢复后跑完剩余迁移
    const res = await migrateLegacyProjects();
    expect(res).toEqual({ migrated: 2, remaining: 0 });
    expect(harness.inspectStore("cocos-ui-studio", "projects")).toHaveLength(0);
    expect(harness.inspectStore("cocos-ui-studio", "versions")).toHaveLength(0);
    expect(harness.inspectStore("cocos-ui-studio", "project_meta")).toHaveLength(3);
    expect(harness.inspectStore("cocos-ui-studio", "version_meta")).toHaveLength(5);
    expect(harness.inspectStore("cocos-ui-studio", "version_docs")).toHaveLength(5);

    // 4) 验证 CAS 去重（sharedPng 被 legacy_1、legacy_2 和 4 个版本共享，但 blobs 中只存 1 份！）
    // 以及 project_docs / version_docs 内零内联 Blob！
    const sharedHash = await hashBlob(sharedPng);
    const blobEntries = harness.inspectStore("cocos-ui-studio", "blobs");
    expect(blobEntries.filter((e) => e.key === sharedHash)).toHaveLength(1);
    for (const doc of harness.inspectStore("cocos-ui-studio", "project_docs")) {
      expect(countBlobsInValue(doc.value)).toBe(0);
    }
    for (const vdoc of harness.inspectStore("cocos-ui-studio", "version_docs")) {
      expect(countBlobsInValue(vdoc.value)).toBe(0);
    }

    // 5) 迁移后水化校验 100% 比特一致 + ProjectSummary.thumbnail + cloud.accountId 完好
    const afterList = await listProjects();
    expect(afterList.map((x) => x.id)).toEqual(["legacy_1", "legacy_2", "legacy_3"]);
    expect(afterList[0]!.cloud?.accountId).toBe(101);
    expect(afterList[1]!.cloud?.accountId).toBe(202);
    expect(await afterList[0]!.thumbnail!.text()).toBe("webp-thumb-1");
    expect(await afterList[1]!.thumbnail!.text()).toBe("webp-thumb-2");
    expect(await (await loadThumbnail("legacy_1"))!.text()).toBe("webp-thumb-1");

    const after1 = await loadProject("legacy_1");
    expect(after1?.cloud).toEqual(afterList[0]?.cloud);
    expect(after1!.warnings).toEqual(["warn-a"]);
    expect(after1!.source).toBe("psd");
    expect(await after1!.project.assets[0]!.blob!.arrayBuffer()).toEqual(await sharedPng.arrayBuffer());
    expect(await after1!.project.assets[1]!.textureBlob!.text()).toBe("bitmap-font-atlas-png");
    expect(await after1!.project.audios![0]!.blob!.text()).toBe("mp3-click-sfx-bytes");
    expect(await after1!.project.animations![0]!.frames[0]!.blob.text()).toBe("anim-frame-01-png");
    expect(after1!.project.assets[0]!.previewUrl).toMatch(/^blob:/);

    const afterVer = await loadVersion("v2_2");
    expect(await afterVer!.assets[0]!.blob!.arrayBuffer()).toEqual(await sharedPng.arrayBuffer());
    const fullAll = await loadAllFullProjects();
    expect(fullAll).toHaveLength(3);
    expect(fullAll[0]!.project.assets[0]!.previewUrl).toBeUndefined();
  });

  /* ------------------------------------------------------------------------
     Gate 2: Multi-Tab Upgrade (onversionchange & onblocked)
     ------------------------------------------------------------------------ */
  it("Gate 2: 多标签升级触发 onversionchange 自动关闭旧连接，不卡死 onblocked", async () => {
    const idb = harness.factory();
    // Tab 1 先打开 v2 连接，并模拟带 onversionchange 的标签页
    const tab1V2 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open("cocos-ui-studio", 2);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("projects", { keyPath: "id" });
        req.result.createObjectStore("versions", { keyPath: "vid" }).createIndex("projectId", "projectId");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    let tab1VersionChangeFired = false;
    tab1V2.onversionchange = () => {
      tab1VersionChangeFired = true;
      tab1V2.close();
    };

    // Tab 2 调用我们的 storage.ts（升级到 v3）
    const list = await listProjects();
    expect(tab1VersionChangeFired).toBe(true);
    expect(list).toEqual([]);

    // 反向测试：现在 storage.ts 持有 v3 连接，模拟 Tab 2 请求升级到 v4：
    // storage.ts 的 db.onversionchange 必须自动 close 释放连接，让 v4 升级无阻塞完成！
    let blockedFired = false;
    const tab2V4 = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open("cocos-ui-studio", 4);
      req.onblocked = () => {
        blockedFired = true;
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    expect(blockedFired).toBe(false);
    expect(tab2V4.version).toBe(4);
    tab2V4.close();
  });

  it("Gate 2b: 若旧标签页延迟关闭触发 onblocked，打印警告并在关闭后平滑完成升级", async () => {
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const idb = harness.factory();
    const slowTab = await new Promise<IDBDatabase>((resolve, reject) => {
      const req = idb.open("cocos-ui-studio", 2);
      req.onupgradeneeded = () => {
        req.result.createObjectStore("projects", { keyPath: "id" });
        req.result.createObjectStore("versions", { keyPath: "vid" }).createIndex("projectId", "projectId");
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });

    slowTab.onversionchange = () => {
      // 延迟 15ms 再关闭，强制触发 request.onblocked
      setTimeout(() => slowTab.close(), 15);
    };

    const list = await listProjects();
    expect(list).toEqual([]);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  /* ------------------------------------------------------------------------
     Gate 3: Autosave Zero-Blob-Rewrite, Visual-Dirty Thumbnail Gating,
             O(1) 5-Min Snapshot Guard, 20-Snapshot Pruning & 0-Leak Delete + GC
     ------------------------------------------------------------------------ */
  it("Gate 3a: 热自动保存零 Blob 重写、零历史反序列化、视觉脏标门控与 2.5s 节流", async () => {
    let thumbRenderCount = 0;
    vi.spyOn(thumbnailMod, "renderThumbnail").mockImplementation(async () => {
      thumbRenderCount += 1;
      return new Blob([`rendered-webp-thumb-${thumbRenderCount}`], { type: "image/webp" });
    });

    const bigImg = new Blob([new Uint8Array(64 * 1024).fill(7)], { type: "image/png" });
    const p = makeTestProject("自动保存测试", { img: bigImg });

    // 首次保存：写入 1 个资产 Blob + 1 个缩略图 Blob，生成首版快照
    await saveProject("p_hot", p, { source: "psd", warnings: [] });
    expect(thumbRenderCount).toBe(1);
    expect(await listVersions("p_hot")).toHaveLength(1);

    // 重置 I/O 计数：做一次非视觉改动（仅改节点名称 + 添加批注）
    harness.resetStats();
    const arrayBufferSpy = vi.spyOn(bigImg, "arrayBuffer");
    const nonVisualEdit: StudioProject = {
      ...p,
      annotations: [{ id: "ann_1", nodeId: "node_bg", author: "QA", text: "改文案", createdAt: Date.now() }],
      root: {
        ...p.root,
        children: p.root.children.map((c) => (c.id === "node_bg" ? { ...c, name: "背景图_重命名" } : c)),
      },
    };

    const t0 = performance.now();
    await saveProject("p_hot", nonVisualEdit, { source: "psd", warnings: [] });
    const elapsedMs = performance.now() - t0;

    // 断言：0 次哈希（WeakMap 命中）、0 次缩略图重绘、0 次 blobs 写入、0 次 version 表读/写、仅 1 个原子写事务！
    expect(arrayBufferSpy).not.toHaveBeenCalled();
    expect(thumbRenderCount).toBe(1);
    expect(harness.rwTxCount).toBe(1);
    expect(harness.getStats("blobs").writes).toBe(0);
    expect(harness.getStats("blobs").reads).toBe(0);
    expect(harness.getStats("version_meta").reads).toBe(0);
    expect(harness.getStats("version_docs").reads).toBe(0);
    expect(harness.getStats("version_meta").writes).toBe(0);
    expect(harness.getStats("project_docs").blobWrites).toBe(0);
    expect(harness.getStats("project_docs").jsonBytesWritten).toBeLessThan(100 * 1024);
    expect(elapsedMs).toBeLessThan(50);

    // 视觉改动（移动节点坐标）但在 2.5s 节流期内（非 force）→ 跳过 renderThumbnail
    const visualEdit1: StudioProject = {
      ...nonVisualEdit,
      root: {
        ...nonVisualEdit.root,
        children: nonVisualEdit.root.children.map((c) =>
          c.id === "node_bg" ? { ...c, frame: { ...c.frame, x: 200 } } : c,
        ),
      },
    };
    await saveProject("p_hot", visualEdit1, { source: "psd", warnings: [] });
    expect(thumbRenderCount).toBe(1); // 被 2.5s 节流门控跳过！

    // 节流窗口（>= 2500ms）过去后，即使直接再次自动保存 visualEdit1，因节流跳过时保留了旧 visualSig，仍能准确补绘新缩略图！
    const realNow = Date.now();
    const nowSpy = vi.spyOn(Date, "now").mockReturnValue(realNow + 3000);
    try {
      await saveProject("p_hot", visualEdit1, { source: "psd", warnings: [] });
      expect(thumbRenderCount).toBe(2);
    } finally {
      nowSpy.mockRestore();
    }

    // 再次视觉改动带 snapshot: "force" → 立刻无视节流重绘缩略图并记新快照
    const visualEdit2: StudioProject = {
      ...visualEdit1,
      root: {
        ...visualEdit1.root,
        children: visualEdit1.root.children.map((c) =>
          c.id === "node_bg" ? { ...c, frame: { ...c.frame, y: 180 } } : c,
        ),
      },
    };
    await saveProject("p_hot", visualEdit2, { source: "psd", warnings: [], snapshot: "force", snapshotLabel: "手动存盘" });
    expect(thumbRenderCount).toBe(3);
    expect(await listVersions("p_hot")).toHaveLength(2);

    // snapshotProject() 独立快照（仅改项目内容并手动打快照，0 Blob 读写）
    await saveProject("p_hot", { ...visualEdit2, lockedIds: ["node_bg"] }, { source: "psd", warnings: [] });
    harness.resetStats();
    await snapshotProject("p_hot", "同步前的本机版本");
    expect(harness.getStats("blobs").reads).toBe(0);
    expect(harness.getStats("blobs").writes).toBe(0);
    const versAfterSnap = await listVersions("p_hot");
    expect(versAfterSnap).toHaveLength(3);
    expect(versAfterSnap[0]!.label).toBe("同步前的本机版本");
  });

  it("Gate 3b: 25 次强制快照严格裁剪至 20 版 + deleteProject 0 孤儿快照泄漏 + 单事务原子 GC 并发防误删", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);

    const sharedBlob = new Blob(["shared-across-A-and-B"], { type: "image/png" });
    const exclusiveA = new Blob(["exclusive-to-project-A"], { type: "image/png" });
    const oldReusedBlob = new Blob(["older-than-60s-reused-in-tab-B"], { type: "image/png" });

    const projA = makeTestProject("项目A", { img: sharedBlob, audio: exclusiveA, animFrame: oldReusedBlob });

    // 保存 25 个不同版本（每次修改标题文字）→ 必须严格裁剪到 20 版（version_meta 与 version_docs 同步裁剪！）
    for (let i = 1; i <= 25; i += 1) {
      const iterProj: StudioProject = {
        ...projA,
        root: {
          ...projA.root,
          children: projA.root.children.map((c) => (c.id === "node_title" ? { ...c, text: `第${i}版` } : c)),
        },
      };
      await saveProject("proj_A", iterProj, { source: "psd", warnings: [], snapshot: "force", snapshotLabel: `版本 ${i}` });
    }
    const versionsA = await listVersions("proj_A");
    expect(versionsA).toHaveLength(20);
    expect(versionsA[0]!.label).toBe("版本 25");
    expect(versionsA[19]!.label).toBe("版本 6");
    expect(harness.inspectStore("cocos-ui-studio", "version_meta")).toHaveLength(20);
    expect(harness.inspectStore("cocos-ui-studio", "version_docs")).toHaveLength(20);
    // 20 份历史快照共享同一批不可变 Blob（磁盘仅 1.0x 唯一 Blob 数量，不复制 20 份！）
    expect(harness.inspectStore("cocos-ui-studio", "blobs")).toHaveLength(3);

    // 另建一个共享 sharedBlob 的项目 B
    const projB = makeTestProject("项目B", { img: sharedBlob });
    await saveProject("proj_B", projB, { source: "png", warnings: [] });

    // 把 blobs 里所有记录的 lastSeenAt 老化到 120 秒前（模拟 >60s 老 Blob）
    const agedTime = Date.now() - 120_000;
    harness.mutateStoreDirectly("cocos-ui-studio", "blobs", (map) => {
      for (const entry of map.values()) {
        (entry.value as { lastSeenAt: number }).lastSeenAt = agedTime;
      }
    });

    // 模拟跨标签并发：Tab A 删除 proj_A + 触发单事务 GC，同时 Tab B 保存 proj_C 复用 >60s 老 Blob oldReusedBlob！
    const projC = makeTestProject("项目C_复用老Blob", { img: oldReusedBlob });
    await Promise.all([
      deleteProject("proj_A"),
      saveProject("proj_C", projC, { source: "png", warnings: [] }),
    ]);

    // 再次显式跑一次立即 GC 确保收尾干净
    await collectUnreferencedBlobs({ graceMs: 0 });

    // 断言：
    // 1) proj_A 的 20 份 version_meta 与 20 份 version_docs 100% 清零（0 孤儿快照泄漏！）
    expect(await listVersions("proj_A")).toHaveLength(0);
    expect(harness.inspectStore("cocos-ui-studio", "version_meta").filter((e) => (e.value as { projectId: string }).projectId === "proj_A")).toHaveLength(0);
    expect(harness.inspectStore("cocos-ui-studio", "version_docs").filter((e) => (e.value as { projectId: string }).projectId === "proj_A")).toHaveLength(0);

    // 2) exclusiveA 已被回收；sharedBlob（proj_B 引用）和 oldReusedBlob（proj_C 并发复用）100% 存活！
    const [hShared, hExclusive, hReused] = await Promise.all([
      hashBlob(sharedBlob),
      hashBlob(exclusiveA),
      hashBlob(oldReusedBlob),
    ]);
    const remainingBlobHashes = new Set(harness.inspectStore("cocos-ui-studio", "blobs").map((e) => e.key));
    expect(remainingBlobHashes.has(hExclusive)).toBe(false);
    expect(remainingBlobHashes.has(hShared)).toBe(true);
    expect(remainingBlobHashes.has(hReused)).toBe(true);

    // 确认 proj_C 水化后 oldReusedBlob 完好无损
    const loadedC = await loadProject("proj_C");
    expect(await loadedC!.project.assets[0]!.blob!.text()).toBe("older-than-60s-reused-in-tab-B");

    // 3) 校验 60s 宽限期 & pinBlobHashes 保护
    const freshBlob = new Blob(["fresh-unreferenced-blob"], { type: "image/png" });
    const hFresh = await hashBlob(freshBlob);
    await saveProject("proj_temp", makeTestProject("临时", { img: freshBlob }), { source: "png", warnings: [] });
    await deleteProject("proj_temp", { skipGc: true });
    // 默认 60s 宽限期内：刚写入的未引用 Blob 不会被误删
    const gcGrace = await collectUnreferencedBlobs();
    expect(gcGrace.deleted).toBe(0);
    expect(harness.inspectStore("cocos-ui-studio", "blobs").some((e) => e.key === hFresh)).toBe(true);
    // 钉选保护下即使 graceMs=0 也不删
    const unpin = pinBlobHashes([hFresh]);
    const gcPinned = await collectUnreferencedBlobs({ graceMs: 0 });
    expect(gcPinned.deleted).toBe(0);
    unpin();
    // 释放钉选后 graceMs=0 立即回收
    const gcFinal = await collectUnreferencedBlobs({ graceMs: 0 });
    expect(gcFinal.deleted).toBe(1);
    expect(harness.inspectStore("cocos-ui-studio", "blobs").some((e) => e.key === hFresh)).toBe(false);
  });

  function localSaver(id: string) {
    const info = { id, source: "psd" as const };
    const savedRef = { current: undefined as StudioProject | undefined };
    const setSaveState = vi.fn();
    const setNotice = vi.fn();
    const synced: Array<[string, number]> = [];
    let latest: StudioProject;
    function persist(target: StudioProject, snapshot: "auto" | "force" = "auto") {
      latest = target;
      return persistProjectToLocal({
        target, info, projectWarnings: [target.name], snapshot, savedRef, setSaveState, setNotice,
        getStorage: async () => ({ saveProject }),
        isLatest: () => target === latest,
        onAfterLocalSave: savedAt => synced.push([target.name, savedAt]),
      });
    }
    return { info, persist, savedRef, setSaveState, setNotice, synced };
  }

  function blockHash() {
    const img = new Blob(["slow"], { type: "image/png" });
    const read = img.arrayBuffer.bind(img);
    let signal!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { signal = resolve; });
    const pending = new Promise<void>(resolve => { release = resolve; });
    vi.spyOn(img, "arrayBuffer").mockImplementation(async () => {
      signal();
      await pending;
      return read();
    });
    return { img, started, release };
  }

  it("写入期间撤销回上次已保存的同一对象，也必须重新落盘", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const editor = localSaver("undo-while-saving");
    const original = makeTestProject("original", {});
    await editor.persist(original);
    const slow = blockHash();
    const saving = editor.persist(makeTestProject("pending", { img: slow.img }));
    await slow.started;
    const redoSave = original !== editor.savedRef.current ? editor.persist(original) : undefined;
    slow.release();
    expect(await saving).toBe(false);
    expect(await redoSave).toBe(true);
    expect((await loadProject(editor.info.id))?.project.name).toBe("original");
    expect(editor.savedRef.current).toBe(original);
    expect(editor.synced.map(([name]) => name)).toEqual(["original", "original"]);
  });

  it("慢自动保存后手动保存同一项目，磁盘、编辑器和云同步均以手动版本为准，不阻塞其他项目", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const slow = blockHash();
    const editor = localSaver("ordered");
    const first = editor.persist(makeTestProject("first", { img: slow.img }));
    await slow.started;
    const second = makeTestProject("second", {});
    const manual = editor.persist(second, "force");
    const other = localSaver("other");
    await expect(other.persist(makeTestProject("other", {}))).resolves.toBe(true);
    const early = await loadProjectMeta(editor.info.id);
    slow.release();
    const results = await Promise.all([first, manual]);
    const loaded = await loadProject(editor.info.id);
    expect(loaded?.project.name).toBe("second");
    expect(loaded?.warnings).toEqual(["second"]);
    expect(editor.savedRef.current).toBe(second);
    expect(editor.synced).toEqual([["second", loaded?.updatedAt]]);
    expect(results).toEqual([false, true]);
    expect(early).toBeUndefined();
    expect((await listVersions(editor.info.id)).map(item => item.label)).toEqual(["手动保存", "自动保存"]);
  });

  it("前一次读取素材失败不会阻断队列中的下一次保存，也不会覆盖新版本状态", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const editor = localSaver("recovery");
    const broken = new Blob(["broken"]);
    vi.spyOn(broken, "arrayBuffer").mockRejectedValue(new Error("读取失败"));
    const first = editor.persist(makeTestProject("bad", { img: broken }));
    const second = editor.persist(makeTestProject("good", {}), "force");
    await expect(Promise.all([first, second])).resolves.toEqual([false, true]);
    expect((await loadProjectMeta(editor.info.id))?.name).toBe("good");
    expect(editor.setSaveState).not.toHaveBeenCalledWith("error");
    expect(editor.setNotice).not.toHaveBeenCalled();
    expect(editor.synced.map(([name]) => name)).toEqual(["good"]);
  });

  it.each([true, false])("离开时等待正在手动保存的同一份编辑，不重复写入或询问放弃（自动保存 %s）", async autosave => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const slow = blockHash();
    const editor = localSaver("exit");
    const project = makeTestProject("manual", { img: slow.img });
    const manual = editor.persist(project, "force");
    await slow.started;
    const confirmDiscard = vi.fn(() => true);
    const persistFn = vi.fn(() => editor.persist(project));
    let left = false;
    const leave = prepareLeaveOrReplaceProjectGuard({
      project, current: editor.info, savedProject: undefined, warnings: [], autosave, persistFn, confirmDiscard,
    }).then(result => { left = true; return result; });
    await new Promise(resolve => setTimeout(resolve, 0));
    const early = left;
    slow.release();
    await expect(Promise.all([manual, leave])).resolves.toEqual([true, true]);
    expect(early).toBe(false);
    expect(confirmDiscard).not.toHaveBeenCalled();
    expect(persistFn).not.toHaveBeenCalled();
    expect(editor.synced).toHaveLength(1);
  });

  it("离开项目的保存尚未结束时，同一稿的定时自动保存不能取消导航或重复写入", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const slow = blockHash();
    const editor = localSaver("exit-same");
    const project = makeTestProject("saving", { img: slow.img });
    const leave = prepareLeaveOrReplaceProjectGuard({
      project, current: editor.info, savedProject: undefined, warnings: [], autosave: true,
      persistFn: target => editor.persist(target),
    });
    await slow.started;
    const automatic = editor.persist(project);
    slow.release();
    expect(await Promise.all([leave, automatic])).toEqual([true, true]);
    expect(editor.synced).toHaveLength(1);
    expect(editor.setSaveState.mock.calls).toEqual([["saving"], ["saved"]]);
  });

  it("退出刷盘期间出现新编辑，旧稿成功落盘也不能放行或触发旧稿云同步", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const slow = blockHash();
    const project = makeTestProject("saving", { img: slow.img });
    const current = { id: "exit-edited", source: "psd" as const };
    let latest = project;
    const savedRef = { current: undefined as StudioProject | undefined };
    const onAfterLocalSave = vi.fn();
    const leave = prepareLeaveOrReplaceProjectGuard({
      project, current, savedProject: undefined, warnings: [], autosave: true,
      persistFn: (target, info, projectWarnings) => persistProjectToLocal({
        target, info, projectWarnings, savedRef, setSaveState: vi.fn(), setNotice: vi.fn(), onAfterLocalSave,
        getStorage: async () => ({ saveProject }), isLatest: () => latest === target,
      }),
    });
    await slow.started;
    latest = makeTestProject("newer", {});
    slow.release();
    await expect(leave).resolves.toBe(false);
    expect((await loadProjectMeta(current.id))?.name).toBe(project.name);
    expect(savedRef.current).toBeUndefined();
    expect(onAfterLocalSave).not.toHaveBeenCalled();
  });

  it.each([true, false])("事务内提交前校验失败，项目、历史与素材全部回滚（首次保存 %s）", async fresh => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const id = "commit";
    const link: CloudLink = { id: "remote", revision: 1, syncedAt: 1, dirty: false, accountId: 1 };
    const options = { source: "psd" as const, warnings: [], cloud: link, snapshot: "force" as const };
    const updatedAt = fresh ? undefined : await saveProject(id, makeTestProject("old", {}), options);
    const error = new Error("account_changed");
    const beforeCommit = vi.fn(() => { throw error; });
    await expect(saveProject(id, makeTestProject("new", { img: new Blob(["new"]) }), {
      ...options, beforeCommit, expectedLocal: updatedAt === undefined ? undefined : { link, updatedAt },
    })).rejects.toBe(error);
    expect(beforeCommit).toHaveBeenCalledTimes(1);
    expect((await loadProjectMeta(id))?.name).toBe(fresh ? undefined : "old");
    expect(await listVersions(id)).toHaveLength(fresh ? 0 : 1);
    expect(harness.inspectStore("cocos-ui-studio", "blobs")).toHaveLength(0);
  });

  /* ------------------------------------------------------------------------
     Gate 4: Concurrent saveProject + setCloudLink Zero-Overwrite RMW Race,
             plus Atomic Metadata Ops (rename/trash/restore/duplicate)
     ------------------------------------------------------------------------ */
  it("迟到的推送不能抹掉其他标签页保存的内容、重绑或解绑", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const img = new Blob(["cross-tab"], { type: "image/png" });
    const link: CloudLink = { id: "first", revision: 1, syncedAt: 5000, dirty: true, accountId: 7 };
    const next = { ...link, revision: 2, dirty: false };
    const id = "cross-tab";
    const first = await saveProject(id, makeTestProject("A", { img }), { source: "psd", warnings: [], cloud: link });
    const second = await saveProject(id, makeTestProject("B", { img }), { source: "psd", warnings: [] });
    const pull = (updatedAt: number) => saveProject(id, makeTestProject("下载", { img }), {
      source: "psd", warnings: [], cloud: next, expectedLocal: { link, updatedAt },
    });
    await expect(pull(first)).rejects.toThrow("下载期间");
    expect((await loadProjectMeta(id))?.name).toBe("B");
    expect(await confirmCloudSave(id, link, next, first)).toEqual({ ...next, dirty: true });
    expect((await loadProjectMeta(id))?.cloud?.dirty).toBe(true);
    expect(await confirmCloudSave(id, link, next, second)).toBeUndefined();
    for (const other of [{ ...link, id: "other" }, { ...link, accountId: 8 }, undefined]) {
      await setCloudLink(id, other);
      await expect(pull(second)).rejects.toThrow("下载期间");
      expect(await confirmCloudSave(id, link, next, first)).toBeUndefined();
      expect((await loadProjectMeta(id))?.cloud).toEqual(other);
    }
  });

  it("首次上传后保留期间的编辑，拒绝改写已关联的项目", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const img = new Blob(["upload"], { type: "image/png" });
    const link: CloudLink = { id: "first", revision: 1, syncedAt: 5000, dirty: false, accountId: 7 };
    await saveProject("upload", makeTestProject("后来修改", { img }), { source: "psd", warnings: [] });
    const { updatedAt } = (await loadProjectMeta("upload"))!;
    expect((await linkUploadedProject("upload", link, updatedAt - 1)).dirty).toBe(true);
    await expect(linkUploadedProject("upload", { ...link, id: "second" }, updatedAt)).rejects.toThrow("已关联");
    expect((await loadProjectMeta("upload"))?.cloud).toEqual({ ...link, dirty: true });
    await setCloudLink("upload", undefined);
    expect((await linkUploadedProject("upload", link, updatedAt)).dirty).toBe(false);
  });

  it("Gate 4: 并发 saveProject + setCloudLink 零互相覆盖 + 元数据操作零 Blob 读写", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const img = new Blob(["metadata-race-png"], { type: "image/png" });
    const p1 = makeTestProject("初始名", { img });
    await saveProject("p_race", p1, { source: "psd", warnings: [] });

    const link: CloudLink = { id: "cloud_99", revision: 5, syncedAt: 5000, dirty: false, accountId: 7 };
    const p2 = makeTestProject("并发新内容", { img });

    // 并发触发 saveProject 与 setCloudLink（顺序 1：saveProject 先入队）
    await Promise.all([
      saveProject("p_race", p2, { source: "psd", warnings: ["w2"] }),
      setCloudLink("p_race", link),
    ]);

    // 无论哪一个事务先提交：新项目内容（"并发新内容"）与云端关联（cloud_99, rev 5）都必须完整保留，绝不丢失任一方！
    const meta = await loadProjectMeta("p_race");
    const loaded = await loadProject("p_race");
    expect(meta!.name).toBe("并发新内容");
    expect(meta!.cloud?.id).toBe("cloud_99");
    expect(meta!.cloud?.revision).toBe(5);
    expect(meta!.cloud?.accountId).toBe(7);
    expect(loaded!.project.name).toBe("并发新内容");
    expect(loaded!.warnings).toEqual(["w2"]);

    // 反向并发顺序（顺序 2：setCloudLink 先提交，saveProject 后提交）+ viewer 角色不标 dirty
    const viewerLink: CloudLink = { id: "cloud_99", revision: 6, syncedAt: 6000, dirty: false, role: "viewer", accountId: 7 };
    const p3 = makeTestProject("并发新内容_反向", { img });
    await Promise.all([
      setCloudLink("p_race", viewerLink),
      saveProject("p_race", p3, { source: "psd", warnings: ["w3"] }),
    ]);
    const metaReverse = await loadProjectMeta("p_race");
    expect(metaReverse!.name).toBe("并发新内容_反向");
    expect(metaReverse!.cloud?.revision).toBe(6);
    expect(metaReverse!.cloud?.role).toBe("viewer");
    expect(metaReverse!.cloud?.dirty).toBe(false);

    // 测试 setCloudLink / trashProject / restoreProject / renameProject / duplicateProject / readCloudLink 全部零 Blob 读写！
    harness.resetStats();
    await setCloudLink("p_race", { ...link, revision: 6, dirty: false });
    await trashProject("p_race");
    await restoreProject("p_race");
    await renameProject("p_race", "改名后");
    const copyId = await duplicateProject("p_race");
    const readLink = await readCloudLink("p_race");

    expect(readLink?.revision).toBe(6);
    expect(copyId).toBeTruthy();
    expect(harness.getStats("blobs").reads).toBe(0);
    expect(harness.getStats("blobs").writes).toBe(0);
    expect((await loadProject("p_race"))!.project.name).toBe("改名后");
    const copyLoaded = await loadProject(copyId!);
    expect(copyLoaded!.project.name).toBe("改名后 副本");
    expect(await copyLoaded!.project.assets[0]!.blob!.text()).toBe("metadata-race-png");
  });

  /* ------------------------------------------------------------------------
     Gate 5: Plain HTTP (crypto.subtle = undefined) 100% Local Blob Reuse,
             Strict Cross-Account accountId Isolation & O(A) unpack
     ------------------------------------------------------------------------ */
  it("Gate 5: 明文 HTTP（crypto.subtle=undefined）下 100% 本地 Blob 复用 + 严格跨账号 accountId 隔离 + 零全库扫描", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);

    const imgAcc1 = new Blob(["account-1-private-image"], { type: "image/png" });
    const audAcc1 = new Blob(["account-1-private-audio"], { type: "audio/mpeg" });
    const imgAcc2 = new Blob(["account-2-secret-image"], { type: "image/png" });
    const imgLocal = new Blob(["pure-local-image"], { type: "image/png" });
    const imgLegacyCloud = new Blob(["legacy-cloud-no-accountid"], { type: "image/png" });
    const imgRemoteNew = new Blob(["brand-new-cloud-only-image"], { type: "image/png" });

    // 先在 HTTPS 下算出参考哈希，验证与 HTTP 纯 JS 兜底 100% 一致
    const [hAcc1, hAud1, hAcc2, hLocal, hLegacyCloud, hRemoteNew] = await Promise.all([
      hashBlob(imgAcc1),
      hashBlob(audAcc1),
      hashBlob(imgAcc2),
      hashBlob(imgLocal),
      hashBlob(imgLegacyCloud),
      hashBlob(imgRemoteNew),
    ]);

    await saveProject("p_acc1", makeTestProject("账号1项目", { img: imgAcc1, audio: audAcc1 }), {
      source: "psd",
      warnings: [],
      cloud: { id: "c_acc1", revision: 1, syncedAt: 1000, dirty: false, accountId: 1 },
    });
    await saveProject("p_acc2", makeTestProject("账号2私密项目", { img: imgAcc2 }), {
      source: "psd",
      warnings: [],
      cloud: { id: "c_acc2", revision: 1, syncedAt: 1000, dirty: false, accountId: 2 },
    });
    await saveProject("p_local", makeTestProject("纯本机项目", { img: imgLocal }), {
      source: "png",
      warnings: [],
    });
    await saveProject("p_legacy_cloud", makeTestProject("旧云端无accountId", { img: imgLegacyCloud }), {
      source: "psd",
      warnings: [],
      cloud: { id: "c_old", revision: 1, syncedAt: 1000, dirty: false },
    });

    // 关闭 crypto.subtle 模拟生产明文 HTTP 非安全上下文！
    const origCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: { randomUUID: origCrypto.randomUUID.bind(origCrypto), subtle: undefined },
      configurable: true,
    });

    try {
      // 验证纯 JS 兜底哈希与 WebCrypto 100% 比特一致
      const freshClone = new Blob(["account-1-private-image"], { type: "image/png" });
      expect(await hashBlob(freshClone)).toBe(hAcc1);

      // 构造拉取的云端文档：包含账号1、纯本机、旧无accountId云端、账号2私密、以及全新远端资源
      const base = createProject("HTTP拉取测试", 1280, 720);
      const doc: CloudDoc = {
        project: {
          ...base,
          assets: [
            { id: "a1", fileName: "a1.png", relativePath: "assets/a1.png", mimeType: "image/png", source: "psd" },
            { id: "a2", fileName: "a2.png", relativePath: "assets/a2.png", mimeType: "image/png", source: "psd" },
            { id: "a3", fileName: "a3.png", relativePath: "assets/a3.png", mimeType: "image/png", source: "psd" },
            { id: "a4", fileName: "a4.png", relativePath: "assets/a4.png", mimeType: "image/png", source: "psd" },
            { id: "a5", fileName: "a5.png", relativePath: "assets/a5.png", mimeType: "image/png", source: "psd" },
          ],
        },
        files: [
          { assetId: "a1", slot: "blob", hash: hAcc1, size: imgAcc1.size, type: "image/png" },
          { assetId: "a2", slot: "blob", hash: hLocal, size: imgLocal.size, type: "image/png" },
          { assetId: "a3", slot: "blob", hash: hLegacyCloud, size: imgLegacyCloud.size, type: "image/png" },
          { assetId: "a4", slot: "blob", hash: hAcc2, size: imgAcc2.size, type: "image/png" },
          { assetId: "a5", slot: "blob", hash: hRemoteNew, size: imgRemoteNew.size, type: "image/png" },
        ],
        audios: [
          {
            id: "aud_pull",
            name: "音效",
            fileName: "click.mp3",
            mimeType: "audio/mpeg",
            createdAt: 1000,
            hash: hAud1,
            size: audAcc1.size,
          },
        ],
        warnings: [],
        source: "psd",
      };

      // 以账号 1 登录拉取
      vi.spyOn(accountApi, "currentUserId").mockResolvedValue(1);
      vi.spyOn(cloudApi, "getCloudProject").mockResolvedValue({
        project: {
          id: "c_pull",
          name: "HTTP拉取测试",
          width: 1280,
          height: 720,
          nodeCount: 0,
          source: "psd",
          revision: 3,
          thumbnail: null,
          createdAt: 1000,
          updatedAt: 2000,
        },
        role: "owner",
        doc,
        files: [],
      });

      const fetchedHashes: string[] = [];
      vi.spyOn(cloudApi, "fetchCloudFile").mockImplementation(async (_cid, hash, type) => {
        fetchedHashes.push(hash);
        if (hash === hAcc2) return new Blob(["account-2-secret-image"], { type });
        if (hash === hRemoteNew) return new Blob(["brand-new-cloud-only-image"], { type });
        throw new Error(`Unexpected network fetch for locally reusable hash: ${hash}`);
      });

      harness.resetStats();
      const pulled = await pullProject("c_pull", undefined, "p_acc1");

      // 断言：
      // 1) hAcc1 / hAud1 / hLocal / hLegacyCloud 全部 100% 本地复用（0 次网络请求！）
      // 2) hAcc2 属于账号 2，严格隔离不可复用 → 必须走网络 fetchCloudFile！
      // 3) hRemoteNew 本地不存在 → 走网络 fetchCloudFile！
      expect(fetchedHashes.sort()).toEqual([hAcc2, hRemoteNew].sort());
      expect(harness.getStats("blobs").reads).toBe(4); // 仅点查命中的 4 个键，绝不扫全库！
      expect(await pulled.project.assets.find((a) => a.id === "a1")!.blob!.text()).toBe("account-1-private-image");
      expect(await pulled.project.assets.find((a) => a.id === "a2")!.blob!.text()).toBe("pure-local-image");
      expect(await pulled.project.assets.find((a) => a.id === "a3")!.blob!.text()).toBe("legacy-cloud-no-accountid");
      expect(await pulled.project.assets.find((a) => a.id === "a4")!.blob!.text()).toBe("account-2-secret-image");
      expect(await pulled.project.assets.find((a) => a.id === "a5")!.blob!.text()).toBe("brand-new-cloud-only-image");
      expect(await pulled.project.audios![0]!.blob!.text()).toBe("account-1-private-audio");

      // 退出登录态（accountId = null）：仅允许复用纯本机项目，所有云端副本（含旧版无 accountId）严格隔离！
      const signedOutMap = await lookupLocalBlobs([hAcc1, hAcc2, hLocal, hLegacyCloud], undefined, null);
      expect([...signedOutMap.keys()]).toEqual([hLocal]);

      // 明文 HTTP 下 pullVersion 同样 100% 复用并水化 previewUrl
      vi.spyOn(cloudApi, "getCloudVersion").mockResolvedValue({
        version: { id: 9, label: "v9", nodeCount: 1, thumbnail: null, createdAt: 3000 },
        doc: {
          ...doc,
          project: { ...base, assets: [doc.project.assets[0]!] },
          files: [doc.files[0]!],
          audios: doc.audios,
        },
        files: [],
      });
      const verFetchSpy = vi.spyOn(cloudApi, "fetchCloudFile").mockImplementation(async () => {
        throw new Error("pullVersion should reuse 100% locally over HTTP");
      });
      const pulledVer = await pullVersion("c_pull", 9, undefined, "p_acc1");
      expect(verFetchSpy).not.toHaveBeenCalled();
      expect(pulledVer.project.assets[0]!.previewUrl).toMatch(/^blob:/);
      expect(pulledVer.project.audios![0]!.previewUrl).toMatch(/^blob:/);

      // 明文 HTTP 下 unpack 依然会拦截被篡改的外部 reusable Blob！
      const tamperedFetchSpy = vi.spyOn(cloudApi, "fetchCloudFile").mockResolvedValue(
        new Blob(["account-1-private-image"], { type: "image/png" }),
      );
      await unpack(
        "c_pull",
        {
          ...doc,
          project: { ...base, assets: [doc.project.assets[0]!] },
          files: [doc.files[0]!],
          audios: undefined,
        },
        undefined,
        undefined,
        new Map([[hAcc1, new Blob(["tampered-on-http"], { type: "image/png" })]]),
      );
      expect(tamperedFetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: origCrypto, configurable: true });
    }
  });

  /* ------------------------------------------------------------------------
     Gate 6: Scale & Footprint Verification (10 Projects × 40 Blobs + 20 Snapshots)
     ------------------------------------------------------------------------ */
  it("Gate 6: 10 项目 × 40 资产 + 20 快照的 listProjects / lookupLocalBlobs / saveProject 零放大门禁", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockImplementation(async () => new Blob(["thumb-15kb"], { type: "image/webp" }));

    const shared40: Blob[] = Array.from({ length: 40 }, (_, i) => new Blob([`asset-payload-${i}-${"x".repeat(256)}`], { type: "image/png" }));
    const hashes40 = await Promise.all(shared40.map((b) => hashBlob(b)));

    const build40Project = (title: string): StudioProject => {
      const base = createProject(title, 1920, 1080);
      return {
        ...base,
        assets: shared40.map((blob, i) => ({
          id: `a_${i}`,
          kind: "image",
          fileName: `img_${i}.png`,
          relativePath: `assets/img_${i}.png`,
          mimeType: "image/png",
          width: 256,
          height: 256,
          source: "psd",
          blob,
        })),
        root: {
          ...base.root,
          children: [{ ...createNode("text", "manual"), id: "t_title", text: title }],
        },
      };
    };

    for (let p = 0; p < 10; p += 1) {
      await saveProject(`scale_${p}`, build40Project(`大型项目_${p}`), { source: "psd", warnings: [] });
    }
    // 活跃项目再存 19 个强制快照 → 满 20 快照
    const activeProj = build40Project("大型项目_0");
    for (let s = 1; s < 20; s += 1) {
      await saveProject(
        "scale_0",
        {
          ...activeProj,
          root: { ...activeProj.root, children: [{ ...createNode("text", "manual"), id: "t_title", text: `快照_${s}` }] },
        },
        { source: "psd", warnings: [], snapshot: "force" },
      );
    }

    // 1) 去重存储验证：10 个项目 + 20 个快照，blobs 表中仅 40 资产 + 1 缩略图 = 41 条（<= 1.15x 唯一体积！）
    expect(harness.inspectStore("cocos-ui-studio", "blobs")).toHaveLength(41);
    expect(await listVersions("scale_0")).toHaveLength(20);

    // 2) listProjects 零 project_docs / blobs 读取，延迟 <= 2 ms（留足测试环境余量仍验证量级）
    harness.resetStats();
    const tList0 = performance.now();
    const listed = await listProjects();
    const listMs = performance.now() - tList0;
    expect(listed).toHaveLength(10);
    expect(listed.every((item) => item.thumbnail instanceof Blob)).toBe(true);
    expect(harness.getStats("blobs").reads).toBe(0);
    expect(harness.getStats("project_docs").reads).toBe(0);
    expect(listMs).toBeLessThan(20);

    // 3) 40 键 lookupLocalBlobs：仅读 1 份 preferred project_docs + 点查 40 个 blobs，0 扫描其他 9 个项目！
    harness.resetStats();
    const tLookup0 = performance.now();
    const found = await lookupLocalBlobs(hashes40, "scale_0", undefined);
    const lookupMs = performance.now() - tLookup0;
    expect(found.size).toBe(40);
    expect(harness.getStats("project_docs").reads).toBe(1);
    expect(harness.getStats("blobs").reads).toBe(40);
    expect(lookupMs).toBeLessThan(20);

    // 4) 热自动保存：0 blobs 写入、0 version 读取、仅写 ~10 KB JSON
    harness.resetStats();
    const tSave0 = performance.now();
    await saveProject(
      "scale_0",
      {
        ...activeProj,
        lockedIds: ["t_title"],
      },
      { source: "psd", warnings: [] },
    );
    const saveMs = performance.now() - tSave0;
    expect(harness.getStats("blobs").writes).toBe(0);
    expect(harness.getStats("blobs").reads).toBe(0);
    expect(harness.getStats("version_meta").reads).toBe(0);
    expect(harness.getStats("version_docs").reads).toBe(0);
    expect(harness.getStats("project_docs").jsonBytesWritten).toBeLessThan(100 * 1024);
    expect(saveMs).toBeLessThan(20);
  });

  /* ------------------------------------------------------------------------
     Gate 7: Legacy Save + Remaining Legacy Versions Migration, Legacy GC Guard,
             & HTTP Large-Blob Worker Boot Fallback
     ------------------------------------------------------------------------ */
  it("Gate 7: 未迁移旧项目先 saveProject 后仍保留旧历史版本、旧表存在时 GC 安全跳过、大文件 HTTP Worker 异常平滑回退", async () => {
    vi.spyOn(thumbnailMod, "renderThumbnail").mockResolvedValue(undefined);
    const pngV2 = new Blob(["legacy-v2-blob-before-save"], { type: "image/png" });
    const projV2 = makeTestProject("未迁移旧项目", { img: pngV2 });

    await seedLegacyV2Database(
      harness.factory(),
      [
        {
          id: "leg_save",
          name: "未迁移旧项目",
          createdAt: 1000,
          updatedAt: 1500,
          source: "psd",
          warnings: [],
          project: projV2,
        },
      ],
      [
        { vid: "leg_v1", projectId: "leg_save", createdAt: 1200, nodeCount: 2, label: "旧历史1", hash: "lh1", project: projV2 },
        // 模拟旧版 v2 deleteProject 遗留的孤儿历史版本（已无对应项目）
        { vid: "orphan_v1", projectId: "deleted_in_v2", createdAt: 1100, nodeCount: 1, label: "孤儿", hash: "oh1", project: projV2 },
      ],
    );

    // 未迁移前直接编辑并 saveProject：leg_save 迁入 v3 且旧 projects 删去，但旧 versions 中 leg_v1 仍通过双读可见
    await saveProject("leg_save", makeTestProject("已保存新版", { img: pngV2 }), { source: "psd", warnings: [] });
    const dualVersions = await listVersions("leg_save");
    expect(dualVersions.some((v) => v.vid === "leg_v1")).toBe(true);
    expect(dualVersions.length).toBeGreaterThanOrEqual(2);

    // 只要旧版 versions 表仍有记录，GC 必须安全跳过删除（skippedLegacy: true）
    const gcWhileLegacy = await collectUnreferencedBlobs({ graceMs: 0 });
    expect(gcWhileLegacy.skippedLegacy).toBe(true);
    expect(gcWhileLegacy.deleted).toBe(0);

    // 运行 migrateLegacyProjects：leg_v1 迁入 version_meta/version_docs，orphan_v1 被自动清理，旧表全部归零
    await migrateLegacyProjects();
    expect(harness.inspectStore("cocos-ui-studio", "projects")).toHaveLength(0);
    expect(harness.inspectStore("cocos-ui-studio", "versions")).toHaveLength(0);
    expect((await listVersions("leg_save")).some((v) => v.vid === "leg_v1")).toBe(true);
    const loadedOldVer = await loadVersion("leg_v1");
    expect(await loadedOldVer!.assets[0]!.blob!.text()).toBe("legacy-v2-blob-before-save");

    // 现在旧表已空，GC 正常执行
    const gcClean = await collectUnreferencedBlobs({ graceMs: 0 });
    expect(gcClean.skippedLegacy).toBe(false);

    // 测试大文件（16 KB >= 8 KB Worker 阈值）在明文 HTTP 下即使 Worker 启动失败也能平滑回退到主线程纯 JS SHA-256
    const bigBytes = new Uint8Array(16 * 1024);
    for (let i = 0; i < bigBytes.length; i += 1) bigBytes[i] = (i * 31) & 0xff;
    const expectedHttpsHash = await hashBlob(new Blob([bigBytes], { type: "image/png" }));

    const origCrypto = globalThis.crypto;
    const origWorker = globalThis.Worker;
    Object.defineProperty(globalThis, "crypto", {
      value: { randomUUID: origCrypto.randomUUID.bind(origCrypto), subtle: undefined },
      configurable: true,
    });
    class FailingWorker {
      constructor() {
        throw new Error("Simulated Worker boot failure");
      }
    }
    vi.stubGlobal("Worker", FailingWorker);
    try {
      const httpHash = await hashBlob(new Blob([bigBytes], { type: "image/png" }));
      expect(httpHash).toBe(expectedHttpsHash);
    } finally {
      Object.defineProperty(globalThis, "crypto", { value: origCrypto, configurable: true });
      if (origWorker === undefined) delete (globalThis as { Worker?: unknown }).Worker;
      else vi.stubGlobal("Worker", origWorker);
    }
  });

  it("loadProject(id, onProgress) 在多资源 CAS 水化时真实递增上报进度，且回调抛错不中断事务", async () => {
    const img = new Blob(["img-bytes"], { type: "image/png" });
    const fontTex = new Blob(["font-bytes"], { type: "image/png" });
    const audio = new Blob(["audio-bytes"], { type: "audio/wav" });
    const animFrame = new Blob(["anim-bytes"], { type: "image/png" });
    const proj = makeTestProject("大项目进度测试", { img, fontTex, audio, animFrame });
    await saveProject("proj_progress", proj, { source: "psd", warnings: [] });

    const steps: Array<[number, number]> = [];
    const loaded = await loadProject("proj_progress", (done, total) => {
      steps.push([done, total]);
    });
    expect(loaded).toBeDefined();
    expect(loaded!.project.name).toBe("大项目进度测试");
    expect(steps.length).toBeGreaterThanOrEqual(1);
    const last = steps[steps.length - 1]!;
    // img(1) + bitmap-font(.fnt + textureBlob = 2) + audio(1) + animFrame(1) = 5 个去重 Blob
    expect(last[1]).toBe(5);
    expect(last[0]).toBe(last[1]);
    for (let i = 1; i < steps.length; i += 1) {
      expect(steps[i]![0]).toBeGreaterThanOrEqual(steps[i - 1]![0]);
      expect(steps[i]![1]).toBe(5);
    }

    // 进度回调即使抛错也不能影响项目正常读取
    const loadedWithThrow = await loadProject("proj_progress", () => {
      throw new Error("boom in ui progress callback");
    });
    expect(loadedWithThrow).toBeDefined();
    expect(loadedWithThrow!.project.name).toBe("大项目进度测试");

    // 零资源空项目也能安全回调 (0, 0) 并返回完整项目
    const blank = createProject("空白进度测试", 1280, 720);
    await saveProject("proj_blank_progress", blank, { source: "blank", warnings: [] });
    const blankSteps: Array<[number, number]> = [];
    const loadedBlank = await loadProject("proj_blank_progress", (done, total) => {
      blankSteps.push([done, total]);
    });
    expect(loadedBlank).toBeDefined();
    expect(blankSteps).toEqual([[0, 0]]);
  });
});
