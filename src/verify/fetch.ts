import { limit } from '../memos/horizon.ts';
import { pacedFetch } from '../web/iris.ts';

export const DEADLINE_MS = 100_000;

export const verifyFetch = (net: (url: string, init: RequestInit) => Promise<Response>, deadline: AbortSignal) =>
  pacedFetch(
    async (url: string, init: RequestInit) => {
      deadline.throwIfAborted();
      const signal = AbortSignal.any([limit({ signal: deadline }).signal, deadline]);
      const response = await net(url, { ...init, signal });
      if (response.status >= 500) throw new Error(`The node answered ${String(response.status)}.`);
      return response;
    },
    { limit: 4, waits: [1000, 3000], retryTimeouts: false },
  );
