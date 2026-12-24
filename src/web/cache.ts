const CACHED = /^(iris|logs|desk-read):/;
export const CACHE_LIMIT = 400;

type CacheStore = Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'length' | 'key' | 'removeItem'>>;

export function cachePut(store: CacheStore, key: string, value: string): void {
  const old = Array.from({ length: store.length ?? 0 }, (_, i) => store.key?.(i) ?? '').filter((k) => CACHED.test(k));
  const drop = (): void => {
    for (const k of old) store.removeItem?.(k);
  };
  if (old.length >= CACHE_LIMIT) drop();
  try {
    store.setItem(key, value);
  } catch {
    drop();
    try {
      store.setItem(key, value);
    } catch {
      return;
    }
  }
}
