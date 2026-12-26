import { xdr } from '@stellar/stellar-sdk';
import { type RpcFetch } from './rpc.ts';
export declare function readPersistent(fetchFn: RpcFetch, rpcUrl: string, contract: string, keys: readonly xdr.ScVal[]): Promise<unknown[]>;
