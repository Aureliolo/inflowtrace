import type { lookupRecipient as Lookup } from './live.ts';
export { checkBurn, FORWARDERS } from './check.ts';
export type { BurnPlan, CheckResult, LiveFacts, Network, RefusalCode, Route, Warning } from './check.ts';
export type { LiveIo } from './live.ts';
export declare const lookupRecipient: typeof Lookup;
export { buildCustomerHook, buildHookData, parseCustomerHook, parseHookData } from './hook.ts';
export type { Hook, HookParse } from './hook.ts';
