export declare const TESTNET_RPC = "https://soroban-testnet.stellar.org";
export declare const RPC_PACE: {
    limit: number;
    waits: number[];
    retryTimeouts: boolean;
};
interface RpcResponse {
    ok: boolean;
    status: number;
    json(): Promise<unknown>;
}
export type RpcFetch = (url: string, init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
}) => Promise<RpcResponse>;
export declare function rpcCall(fetchFn: RpcFetch, url: string, method: string, params?: object): Promise<unknown>;
export {};
