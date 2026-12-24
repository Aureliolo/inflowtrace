import approvers from '../../data/approvers.json' with { type: 'json' };
import deployments from '../../data/deployments.json' with { type: 'json' };
import relayer from '../../data/sandbox-sender.json' with { type: 'json' };
import { sameAddress } from "./address.js";
const deployers = [deployments.deployer, ...deployments.history.map((d) => d.deployer)];
export const OWN_KEYS = [relayer.address, relayer.stellar, ...deployers];
export const isOwnKey = (sender) => OWN_KEYS.some((key) => sameAddress(key, sender));
export const isOwnAccount = (account) => isOwnKey(account) || approvers.approvers.some((a) => sameAddress(a.publicKey, account));
export const OWN_KEY_NOTE = 'The sender is one of our own keys, so it does not point to a customer.';
