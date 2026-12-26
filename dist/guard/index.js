export { checkBurn, FORWARDERS } from "./check.js";
export const lookupRecipient = async (...args) => (await import("./live.js")).lookupRecipient(...args);
export { buildCustomerHook, buildHookData, parseCustomerHook, parseHookData } from "./hook.js";
