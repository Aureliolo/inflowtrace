import { vi } from 'vitest';
import { NODE_STUBS, receiptOf } from './rpc-stubs.ts';

export function stubRpc(answers: Record<string, unknown> = {}): string[] {
  const urls: string[] = [];
  vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
    urls.push(String(input instanceof Request ? input.url : input));
    const { id, method } = JSON.parse(init?.body as string) as { id: number; method: string };
    const all: Record<string, unknown> = {
      ...NODE_STUBS,
      eth_getBalance: '0x0',
      eth_sendRawTransaction: `0x${'ab'.repeat(32)}`,
      eth_call: `0x${'cd'.repeat(32)}`,
      eth_getTransactionReceipt: receiptOf(`0x${'ab'.repeat(32)}`, '0x1', `0x${'12'.repeat(20)}`),
      ...answers,
    };
    return Promise.resolve(Response.json({ jsonrpc: '2.0', id, result: all[method] ?? null }));
  });
  return urls;
}
