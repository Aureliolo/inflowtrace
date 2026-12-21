import deployments from '../../data/deployments.json' with { type: 'json' };
import relayer from '../../data/sandbox-sender.json' with { type: 'json' };
import { sameAddress } from './address.ts';

const deployers = [deployments.deployer, ...deployments.history.map((d) => d.deployer)];

export const OWN_KEYS: readonly string[] = [relayer.address, relayer.stellar, ...deployers];

export const isOwnKey = (sender: string): boolean => OWN_KEYS.some((key) => sameAddress(key, sender));

export const OWN_KEY_NOTE = 'The sender is one of our own keys (the relayer, the Test mode payment sender or the deployer), so "same sender" says nothing about a customer.';
