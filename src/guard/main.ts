import { readFileSync } from 'node:fs';
import { runGuard } from './cli.js';

const { code, out } = runGuard(process.argv.slice(2), (path) => readFileSync(path, 'utf8'));
console.log(out);
process.exitCode = code;
