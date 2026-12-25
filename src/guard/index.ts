import type { lookupRecipient as Lookup } from './live.ts';

export { checkBurn, FORWARDERS } from './check.ts';
export type { BurnPlan, CheckResult, LiveFacts, Network, RefusalCode, Route, Warning } from './check.ts';
export type { LiveIo } from './live.ts';

export const lookupRecipient: typeof Lookup = async (...args) => (await import('./live.ts')).lookupRecipient(...args);
export { buildCustomerHook, buildHookData, parseCustomerHook, parseHookData } from './hook.ts';
export type { Hook, HookParse } from './hook.ts';
