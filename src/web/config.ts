import { parseDeployments, type Deployments } from '../deploy/record.ts';
import { parseCustomers } from '../recovery/load.ts';
import type { Customer, Treasury } from '../recovery/types.ts';

export interface WebConfig {
  deployments: Deployments;
  customers: Customer[];
  treasury: Treasury;
}

export function parseConfig(deploymentsJson: string, customersJson: string): WebConfig {
  return { deployments: parseDeployments(deploymentsJson), ...parseCustomers(customersJson) };
}
