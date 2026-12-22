import type { LockStorage } from './send-lock.ts';

export function memoryStorage(): LockStorage {
  const map = new Map<string, unknown>();
  return { get: (key) => Promise.resolve(map.get(key)), put: (key, value) => (map.set(key, value), Promise.resolve()) };
}
