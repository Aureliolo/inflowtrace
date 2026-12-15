import { run } from './cli.ts';
import { loadDotEnv } from './env.ts';

loadDotEnv();
const { code, out } = await run(process.argv.slice(2));
console.log(out.trimEnd());
process.exitCode = code;
