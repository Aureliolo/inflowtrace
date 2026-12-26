import { readdirSync, readFileSync } from 'node:fs';
import { parseDeployments } from '../deploy/record.ts';
import { netFetch } from '../memos/horizon.ts';
import { DEPLOYMENTS, root } from '../paths.ts';
import { targetsOf } from '../ttl/extend.ts';
import { verify } from './check.ts';
import { DEADLINE_MS, verifyFetch } from './fetch.ts';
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

const fetchFn = verifyFetch(netFetch, AbortSignal.timeout(DEADLINE_MS));

const citations = citationsIn(names.map((name) => ({ name, text: read(name) })));
const { code } = await verify(citations, current, fetchFn, (line) => {
  console.log(line);
});
process.exitCode = code;
