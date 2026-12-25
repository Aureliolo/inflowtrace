import { readFileSync } from 'node:fs';
const HELP_FLAGS = new Set(['--help', '-h']);
export const CLONE_ONLY = new Set(('guard recover approve w deposit-address burn relay watch refund receive-refund credit release ' +
    'payout pay scan attack demo deploy-factory deploy').split(' '));
export const netIo = {
    fetch: (url, init) => fetch(url, init),
    now: () => new Date(),
    say: (line) => {
        console.log(line);
    },
};
function overview(commands) {
    const width = Math.max(...Object.keys(commands).map((name) => name.length));
    const lines = Object.entries(commands).map(([name, { summary }]) => `  ${name.padEnd(width)}  ${summary}`);
    return [
        'Usage: inflowtrace <command> [options]',
        '       inflowtrace --version',
        '',
        'Commands:',
        ...lines,
        '',
        'Run "inflowtrace <command> --help" for the usage of one command.',
    ].join('\n');
}
async function commandHelp(command) {
    return [
        `Usage: ${await command.usage()}`,
        '',
        command.summary,
        '',
        'Options:',
        ...command.options.map((line) => `  ${line}`),
    ].join('\n');
}
export async function dispatch([name, ...rest], commands, manifest, io) {
    if (name === undefined)
        return { code: 2, out: overview(commands) };
    if (HELP_FLAGS.has(name) || name === 'help')
        return { code: 0, out: overview(commands) };
    if (name === '--version')
        return { code: 0, out: JSON.parse(readFileSync(manifest, 'utf8')).version };
    const command = Object.hasOwn(commands, name) ? commands[name] : undefined;
    if (command === undefined)
        return { code: 2, out: `Unknown command: ${name}\n\n${overview(commands)}` };
    if (rest.some((arg) => HELP_FLAGS.has(arg)))
        return { code: 0, out: await commandHelp(command) };
    return command.run(rest, await io(command));
}
