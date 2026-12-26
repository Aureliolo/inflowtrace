import approvers from '../../data/approvers.json' with { type: 'json' };
import deployments from '../../data/deployments.json' with { type: 'json' };
import relayer from '../../data/sandbox-sender.json' with { type: 'json' };
import { parseDeployments } from '../deploy/record.ts';
import { sameAddress } from './address.ts';

const record = parseDeployments(JSON.stringify(deployments));
const deployers = [record, ...(record.history ?? [])].map((d) => d.deployer);

export const OWN_KEYS: readonly string[] = [relayer.address, relayer.stellar, ...deployers];

export const isOwnKey = (sender: string): boolean => OWN_KEYS.some((key) => sameAddress(key, sender));

export const isOwnAccount = (account: string): boolean =>
  isOwnKey(account) || approvers.approvers.some((a) => sameAddress(a.publicKey, account));

export const OWN_KEY_NOTE = 'The sender is one of our own keys, so it does not point to a customer.';
