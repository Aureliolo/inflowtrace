import { describe, expect, it } from 'vitest';
import { CACHE_LIMIT, cachePut } from './cache.ts';

function storage(room = Infinity) {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    removeItem: (k: string) => void map.delete(k),
    setItem: (k: string, v: string) => {
      if (!map.has(k) && map.size >= room) throw new Error('QuotaExceededError');
      map.set(k, v);
    },
  };
}

describe('cachePut', () => {
  it('makes room in a full store by removing cached reads, and nothing else', () => {
    const store = storage(4);
    for (const key of ['theme', 'iris:a', 'logs:b', 'desk-read:c']) store.setItem(key, '1');
    cachePut(store, 'iris:new', '2');
    expect([...store.map.keys()]).toEqual(['theme', 'iris:new']);
  });

  it('never lets the cached reads grow past the limit', () => {
    const store = storage();
    store.setItem('theme', 'dark');
    for (let i = 0; i <= CACHE_LIMIT; i += 1) cachePut(store, `logs:${String(i)}`, '[]');
    expect([...store.map.keys()]).toEqual(['theme', `logs:${String(CACHE_LIMIT)}`]);
  });

  it('gives up quietly when the store stays full', () => {
    expect(() => {
      cachePut(storage(0), 'iris:a', '1');
    }).not.toThrow();
  });
});
