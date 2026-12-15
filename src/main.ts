import { run } from './cli.ts';

const { code, out } = run(process.argv.slice(2));
console.log(out.trimEnd());
process.exitCode = code;
