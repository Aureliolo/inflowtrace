import { parseArgs } from 'node:util';
import { deskItems, strayLines } from '../demo/demo.ts';
import { renderPage } from '../demo/page.ts';
import type { CliResult } from '../result.ts';
import { suggestionsJson } from './approve.ts';
import { parseCustomers, parseDeposits } from './load.ts';

export const RECOVER_USAGE = 'inflowtrace recover <deposits.json> <customers.json> [--html <out.html>] [--decisions <out.json>]';

const NO_RECORD = 'No chain record in this run.';
const INTRO = [
  'Each stray shows its reason, the likely owners and the decision the desk suggests.',
  'These are suggestions. Nothing here is signed or approved until a named approver signs it with "inflowtrace approve".',
];

/** Prints each stray as the demo does. --html adds the review page, --decisions the file that approve reads. */
export function runRecover(args: string[], read: (path: string) => string, write: (path: string, text: string) => void): CliResult {
  let parsed;
  try {
    parsed = parseArgs({ args, allowPositionals: true, options: { html: { type: 'string' }, decisions: { type: 'string' } } });
  } catch (error) {
    return { code: 2, out: `${error instanceof Error ? error.message : String(error)}\nUsage: ${RECOVER_USAGE}` };
  }
  const { values, positionals: [depositsPath, customersPath, ...extra] } = parsed;
  if (depositsPath === undefined || customersPath === undefined || extra.length) return { code: 2, out: `Usage: ${RECOVER_USAGE}` };
  try {
    const { customers, treasury } = parseCustomers(read(customersPath));
    const items = deskItems({ deposits: parseDeposits(read(depositsPath)), records: [], customers, treasury, now: new Date() });
    const strays = items.flatMap((item) => (item.status === 'stray' ? [item] : []));
    const written: string[] = [];
    if (values.html !== undefined) {
      write(values.html, renderPage(items, treasury, INTRO, NO_RECORD));
      written.push(`Page written to ${values.html}`);
    }
    if (values.decisions !== undefined) {
      write(values.decisions, suggestionsJson(items, customers.map((c) => c.id)));
      written.push(`Suggestions written to ${values.decisions}. Approve one with: inflowtrace approve ${values.decisions} --stray <hash> --approvers docs/approvers.json`);
    }
    const report = strays.length ? strays.flatMap((s) => strayLines(s, NO_RECORD)).join('\n') : 'No exceptions.';
    return { code: 0, out: [report, ...written].join('\n') + '\n' };
  } catch (error) {
    return { code: 2, out: `Cannot read the files: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}
