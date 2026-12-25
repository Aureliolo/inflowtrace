const CACHED = /^(iris|logs|desk-read):/;
export const CACHE_LIMIT = 400;

type CacheStore = Pick<Storage, 'setItem'> & Partial<Pick<Storage, 'length' | 'key' | 'removeItem'>>;

export function cachePut(store: CacheStore, key: string, value: string): void {
  const old = Array.from({ length: store.length ?? 0 }, (_, i) => store.key?.(i) ?? '').filter((k) => CACHED.test(k));
  const reads = old.filter((k) => !k.startsWith('desk-read:'));
  const drop = (keys: string[]): void => {
    for (const k of keys) store.removeItem?.(k);
  };
  const put = (): boolean => {
    try {
      store.setItem(key, value);
      return true;
    } catch {
      return false;
    }
  };
  if (old.length >= CACHE_LIMIT) drop(reads);
  if (put()) return;
  drop(reads);
  if (put()) return;
  if (!key.startsWith('desk-read:')) return;
  drop(old);
  put();
}
