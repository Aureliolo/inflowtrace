export interface Hook {
    recipient: string;
    customerId?: bigint;
}
export type HookParse = {
    ok: true;
    hook: Hook;
} | {
    ok: false;
    reason: string;
};
export declare function buildCustomerHook(id: bigint): Uint8Array;
export declare function parseCustomerHook(data: Uint8Array): bigint | undefined;
export declare function buildHookData({ recipient, customerId }: Hook): Uint8Array;
export declare function parseHookData(data: Uint8Array): HookParse;
export declare function parseForwarderHook(data: Uint8Array): {
    parsed: HookParse;
    padding: boolean;
    extra: boolean;
};
