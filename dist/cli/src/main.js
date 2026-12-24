import { run } from "./cli.js";
import { loadDotEnv } from "./env.js";
loadDotEnv();
const { code, out } = await run(process.argv.slice(2));
console.log(out.trimEnd());
process.exitCode = code;
