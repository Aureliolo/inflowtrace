import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { run, type Io } from './cli.ts';
import { fakeLive } from './live/fake.ts';
import { runDemo } from './demo/run.ts';

const fixtures = fileURLToPath(new URL('../test/fixtures/demo', import.meta.url));
const data = (name: string): string => fileURLToPath(new URL(`../data/${name}`, import.meta.url));
const visible = (html: string): string => html.replace(/<style[\s\S]*?<\/style>/gu, '').replace(/<[^>]*>/gu, ' ');

describe('text a user sees', { timeout: 30_000 }, () => {
  const demoIo = (write: (path: string, text: string) => void) => ({
    read: (path: string) => readFileSync(path, 'utf8'),
    write,
    live: () => fakeLive(),
    fixtures,
    customers: data('customers.json'),
    approvers: data('approvers.json'),
    deployments: data('deployments.json'),
    now: () => new Date('2026-12-15T12:00:00Z'),
    say: vi.fn(),
  });

  it('never says stray in the demo output or the replay page, which call it an unmatched deposit', async () => {
    const written = new Map<string, string>();
    const { out } = await runDemo(
      ['--html', 'desk.html'],
      demoIo((path, text) => written.set(path, text)),
    );
    expect(out).toContain('9 unmatched deposits');
    expect(out).not.toMatch(/stray/iu);
    const page = written.get('desk.html') ?? '';
    expect(page).toContain('<title>Inflowtrace desk</title>');
    expect(visible(page)).not.toMatch(/stray/iu);
  });

  it('calls the second treasury page Test mode, never Sandbox, and keeps its old link', () => {
    const web = fileURLToPath(new URL('./web/', import.meta.url));
    for (const name of readdirSync(web).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts')))
      expect(readFileSync(web + name, 'utf8'), name).not.toMatch(/\bSandbox\b/u);
    expect(readFileSync(web + 'desk.ts', 'utf8')).toContain("['sandbox', 'Test mode'");
    const docs = fileURLToPath(new URL('../docs/', import.meta.url));
    const prose = (text: string): string => text.replace(/```[\s\S]*?```|`[^`\n]*`|Iris sandbox|\/#sandbox/gu, '');
    for (const path of [
      fileURLToPath(new URL('../README.md', import.meta.url)),
      ...readdirSync(docs)
        .filter((n) => n.endsWith('.md'))
        .map((n) => docs + n),
    ])
      expect(prose(readFileSync(path, 'utf8')), path).not.toMatch(/sandbox/iu);
  });

  it('says Test mode in the deploy usage and help prose, keeping the --sandbox flag', async () => {
    const help = (await run(['deploy', '--help'], {} as Io)).out;
    expect(help).toContain('--sandbox');
    expect(help.replace(/--sandbox|sandbox(?:-pq)?-approver\.json/gu, '')).not.toMatch(/sandbox/iu);
    expect(help).toContain('Test mode');
  });

  it('never says stray in the help of any command', async () => {
    const io = {} as Io;
    const top = (await run(['--help'], io)).out;
    const commands = top
      .split('\n')
      .flatMap((line) => (/^ {2}\w+ {2,}\S/u.test(line) ? [line.trim().split(' ')[0] ?? ''] : []));
    expect(commands.length).toBeGreaterThan(10);
    expect(top).not.toMatch(/stray/iu);
    for (const command of commands) expect((await run([command, '--help'], io)).out).not.toMatch(/stray/iu);
  });

  it('never says stray on the 404 page', () => {
    expect(visible(readFileSync(new URL('./web/404.html', import.meta.url), 'utf8'))).not.toMatch(/stray/iu);
  });
});
