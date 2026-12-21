import { readFileSync } from 'node:fs';
import { parseDeployments } from '../deploy/record.ts';
import { loadDotEnv } from '../env.ts';
import { realExec } from '../stellar-cli.ts';
import { DEFAULT_LEDGERS, extendAll, report } from './extend.ts';

loadDotEnv();
const ledgers = Number(process.argv[2] ?? DEFAULT_LEDGERS);
if (!Number.isInteger(ledgers) || ledgers < 1) {
  console.log('Usage: npm run ttl:extend [-- <ledgers>]. The count must be a whole number.');
  process.exitCode = 2;
} else {
  const record = parseDeployments(readFileSync(new URL('../../data/deployments.json', import.meta.url), 'utf8'));
  const fetchRpc: Parameters<typeof extendAll>[2]['fetch'] = (url, init) => fetch(url, init);
  console.log(report(await extendAll(record, ledgers, { exec: realExec, fetch: fetchRpc, env: process.env })));
}
