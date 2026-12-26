import { readdirSync, readFileSync } from 'node:fs';
import { parseDeployments } from '../deploy/record.ts';
import { limit, netFetch } from '../guard/live.ts';
import { DEPLOYMENTS, root } from '../paths.ts';
import { targetsOf } from '../ttl/extend.ts';
import { pacedFetch } from '../web/iris.ts';
import { verify } from './check.ts';
import { citationsIn } from './links.ts';

const read = (name: string): string => readFileSync(root(name), 'utf8');
const names = [
  'README.md',
  ...readdirSync(root('docs'))
    .filter((file) => file.endsWith('.md'))
    .sort()
    .map((file) => `docs/${file}`),
];
const current = targetsOf(parseDeployments(read(DEPLOYMENTS))).filter(({ label }) => !label.startsWith('previous'));

const fetchFn = pacedFetch(
  async (url: string, init: RequestInit) => {
    const response = await netFetch(url, limit(init));
    // A busy or broken node is asked again, so it throws.
    if (response.status >= 500) throw new Error(`The node answered ${String(response.status)}.`);
    return response;
  },
  { limit: 4, waits: [1000, 3000, 9000] },
);

const { code, out } = await verify(citationsIn(names.map((name) => ({ name, text: read(name) }))), current, fetchFn);
console.log(out);
process.exitCode = code;
