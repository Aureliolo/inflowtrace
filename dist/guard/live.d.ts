import { type GetFetch } from '../memos/horizon.ts';
import { type RpcFetch } from '../scan/rpc.ts';
import { type BurnPlan, type LiveFacts, type Route } from './check.ts';
export interface LiveIo {
    fetch?: RpcFetch & GetFetch;
    sleep?: (ms: number) => Promise<void>;
}
export declare function lookupRecipient(plan: BurnPlan, route: Route, io?: LiveIo): Promise<LiveFacts | undefined>;
