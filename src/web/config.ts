import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { parseCustomers } from '../recovery/load.ts';
import type { Customer, Treasury } from '../recovery/types.ts';
import { DELIVERIES_PATH, LEG_PATH, RELAY_PATH, SETTLE_PATH, TEST_PATH } from '../worker/routes.ts';

export const MERCHANT_NAME = 'Northwind Supply';

export const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1']);

export const RETURN_HOSTS = ['inflowtrace.paradisia.ch', 'inflowtrace.pages.dev', ...LOCAL_HOSTS];

const API =
  typeof location !== 'undefined' && LOCAL_HOSTS.has(location.hostname)
    ? 'https://inflowtrace-relayer.auroso.workers.dev'
    : '/api';

export const TEST_PAYMENT_ENDPOINT = API + TEST_PATH;

export const RELAY_ENDPOINT = API + RELAY_PATH;

export const WEBHOOKS_ENDPOINT = API + DELIVERIES_PATH;

export const SETTLE_ENDPOINT = API + SETTLE_PATH;

export const REFUND_LEG_ENDPOINT = API + LEG_PATH;

export interface WebConfig {
  deployments: Deployments;
  customers: Customer[];
  treasury: Treasury;
}

export function parseConfig(deploymentsJson: string, customersJson: string): WebConfig {
  return { deployments: parseDeployments(deploymentsJson), ...parseCustomers(customersJson) };
}
