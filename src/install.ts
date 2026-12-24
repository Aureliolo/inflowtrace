import { readFileSync } from 'node:fs';
import { commandHelp, HELP_FLAGS, overview } from './help.ts';
import { memosCommand } from './memos/command.ts';
import type { CliResult } from './result.ts';

const COMMANDS = { memos: memosCommand };

async function run([name, ...rest]: string[]): Promise<CliResult> {
  if (name === undefined) return { code: 2, out: overview(COMMANDS) };
  if (HELP_FLAGS.has(name) || name === 'help') return { code: 0, out: overview(COMMANDS) };
  if (name === '--version') {
    const manifest = new URL('../../../package.json', import.meta.url);
    return { code: 0, out: (JSON.parse(readFileSync(manifest, 'utf8')) as { version: string }).version };
  }
  if (name !== 'memos') {
    const clone = 'git clone https://github.com/Aureliolo/inflowtrace.git';
    console.error(`inflowtrace ${name} needs a clone. Run "${clone}", then "npm ci" in the inflowtrace folder.`);
    return { code: 2, out: '' };
  }
  if (rest.some((arg) => HELP_FLAGS.has(arg))) return { code: 0, out: await commandHelp(memosCommand) };
  return memosCommand.run(rest, {
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    say: (line) => {
      console.log(line);
    },
  });
}

const { code, out } = await run(process.argv.slice(2));
if (out !== '') console.log(out.trimEnd());
process.exitCode = code;
