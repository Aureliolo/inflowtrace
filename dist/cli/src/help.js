export const HELP_FLAGS = new Set(['--help', '-h']);
export function overview(commands) {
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
export async function commandHelp(command) {
    return [
        `Usage: ${await command.usage()}`,
        '',
        command.summary,
        '',
        'Options:',
        ...command.options.map((line) => `  ${line}`),
    ].join('\n');
}
