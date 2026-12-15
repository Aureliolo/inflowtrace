export const TESTNET_RPC = 'https://soroban-testnet.stellar.org';

interface RpcResponse {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}
export type RpcFetch = (url: string, init: { method: 'POST'; headers: Record<string, string>; body: string }) => Promise<RpcResponse>;

/** One JSON-RPC call. The raw result is returned so recorded responses can stand in for the network. */
export async function rpcCall(fetchFn: RpcFetch, url: string, method: string, params?: object): Promise<unknown> {
  const response = await fetchFn(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params && { params }) }),
  });
  if (!response.ok) throw new Error(`The RPC answered ${String(response.status)} to ${method}.`);
  const body = (await response.json()) as { result?: unknown; error?: { message?: string } };
  if (body.error) throw new Error(`The RPC refused ${method}: ${body.error.message ?? 'no reason given'}`);
  return body.result;
}
