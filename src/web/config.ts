import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { parseCustomers } from '../recovery/load.ts';
import type { Customer, Treasury } from '../recovery/types.ts';

export const MERCHANT_NAME = 'Northwind Supply';

export const RETURN_HOSTS = ['inflowtrace.pages.dev', 'localhost', '127.0.0.1'];

export const TEST_PAYMENT_ENDPOINT = 'https://inflowtrace-relayer.auroso.workers.dev/test-payment';

export const RELAY_ENDPOINT = 'https://inflowtrace-relayer.auroso.workers.dev/relay';

export const WEBHOOKS_ENDPOINT = 'https://inflowtrace-relayer.auroso.workers.dev/webhooks';

export const SETTLE_ENDPOINT = 'https://inflowtrace-relayer.auroso.workers.dev/settle';

export const REFUND_LEG_ENDPOINT = 'https://inflowtrace-relayer.auroso.workers.dev/refund-leg';

export interface WebConfig {
  deployments: Deployments;
  customers: Customer[];
  treasury: Treasury;
}

export function parseConfig(deploymentsJson: string, customersJson: string): WebConfig {
  return { deployments: parseDeployments(deploymentsJson), ...parseCustomers(customersJson) };
}
