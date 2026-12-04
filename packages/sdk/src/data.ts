import { dataKey, dataValue, MAX_DATA_BYTES, message } from '@gp/protocol';
import type { createRpc } from './rpc.js';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key?(index: number): string | null;
  readonly length?: number;
}

const KEY_PREFIX = 'gp:data:';

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).byteLength;
}

function createMemoryStorage(): StorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => { map.set(key, value); },
    removeItem: (key) => { map.delete(key); },
    key: (index) => Array.from(map.keys())[index] ?? null,
    get length() { return map.size; },
  };
}

export function resolveStorage(provided?: StorageLike): StorageLike {
  if (provided) return provided;
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    const descriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    if (descriptor && 'value' in descriptor && descriptor.value) {
      return descriptor.value as StorageLike;
    }
  } catch {
    // Fall back when storage access is blocked in sandboxed frames.
  }
  return createMemoryStorage();
}

export function createDataModule({
  assertEnabled,
  connection,
  storage: providedStorage,
  report,
}: {
  assertEnabled: () => void;
  connection: () => ReturnType<typeof createRpc> | undefined;
  storage?: StorageLike;
  report?: (event: string) => void;
}) {
  const storage = resolveStorage(providedStorage);
  const trackedKeys = new Set<string>();

  function allLocalKeys(): string[] {
    const keys = new Set<string>(trackedKeys);
    if (typeof storage.length === 'number' && typeof storage.key === 'function') {
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k?.startsWith(KEY_PREFIX)) keys.add(k.slice(KEY_PREFIX.length));
      }
    }
    return Array.from(keys);
  }

  function localGet(key: string): string | null {
    return storage.getItem(KEY_PREFIX + key);
  }

  function localSet(key: string, value: string) {
    const nextBytes = utf8Bytes(JSON.stringify(value));
    let otherBytes = 0;
    for (const existingKey of allLocalKeys()) {
      if (existingKey === key) continue;
      const existingVal = localGet(existingKey);
      if (existingVal !== null) otherBytes += utf8Bytes(JSON.stringify(existingVal));
    }
    if (otherBytes + nextBytes > MAX_DATA_BYTES) {
      throw new Error('Cloud data limit of 1 MB exceeded');
    }
    storage.setItem(KEY_PREFIX + key, value);
    trackedKeys.add(key);
  }

  function localRemove(key: string) {
    storage.removeItem(KEY_PREFIX + key);
    trackedKeys.delete(key);
  }

  function localClear() {
    for (const key of allLocalKeys()) {
      storage.removeItem(KEY_PREFIX + key);
    }
    trackedKeys.clear();
  }

  function parseKey(key: string) {
    const parsed = dataKey.safeParse(key);
    if (!parsed.success) throw new Error('Invalid data key');
    return parsed.data;
  }

  function parseValue(value: string) {
    const parsed = dataValue.safeParse(value);
    if (!parsed.success || utf8Bytes(JSON.stringify(value)) > MAX_DATA_BYTES) {
      throw new Error('Cloud data limit of 1 MB exceeded');
    }
    return parsed.data;
  }

  return {
    async getItem(key: string): Promise<string | null> {
      assertEnabled();
      const validKey = parseKey(key);
      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('data.get', { key: validKey }), 'data.value');
        if (reply.synced) return reply.value;
      } else {
        report?.(`data.getItem (${validKey})`);
      }
      return localGet(validKey);
    },

    async setItem(key: string, value: string): Promise<void> {
      assertEnabled();
      const validKey = parseKey(key);
      const validValue = parseValue(value);
      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('data.set', { key: validKey, value: validValue }), 'data.ack');
        if (reply.synced) {
          if (reply.error === 'limitExceeded') throw new Error('Cloud data limit of 1 MB exceeded');
          if (reply.error) throw new Error('Failed to save cloud data');
          return;
        }
      } else {
        report?.(`data.setItem (${validKey})`);
      }
      localSet(validKey, validValue);
    },

    async removeItem(key: string): Promise<void> {
      assertEnabled();
      const validKey = parseKey(key);
      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('data.remove', { key: validKey }), 'data.ack');
        if (reply.synced) {
          if (reply.error) throw new Error('Failed to remove cloud data');
          return;
        }
      } else {
        report?.(`data.removeItem (${validKey})`);
      }
      localRemove(validKey);
    },

    async clear(): Promise<void> {
      assertEnabled();
      const rpc = connection();
      if (rpc) {
        const reply = await rpc.request(message('data.clear', {}), 'data.ack');
        if (reply.synced) {
          if (reply.error) throw new Error('Failed to clear cloud data');
          return;
        }
      } else {
        report?.('data.clear');
      }
      localClear();
    },
  };
}
