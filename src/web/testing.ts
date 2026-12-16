import { readFileSync } from 'node:fs';
import { parseConfig } from './config.ts';

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The build's own inputs: the committed deployment record and the demo customers. */
export const config = parseConfig(read('../../docs/deployments.json'), read('../../test/fixtures/demo/customers.json'));
