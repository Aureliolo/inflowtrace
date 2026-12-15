import { parseArgs } from 'node:util';
import { deskItems } from '../demo/demo.ts';
import { renderPage } from '../demo/page.ts';
import type { CliResult } from '../result.ts';
import { parseCustomers, parseDeposits } from './load.ts';
import { RECOVER_USAGE } from './cli.ts';

const RECOVER_HTML_USAGE = `${RECOVER_USAGE} --html <out.html>`;

const INTRO = ['Each stray shows its reason, the likely owners and what the desk suggests.', 'Nothing here is signed, since this run has no approver key.'];

/** The review page for a deposits file, with no chain records and no signing. */
export function runRecoverHtml(args: string[], read: (path: string) => string, write: (path: string, text: string) => void): CliResult {
  try {
    const { values, positionals } = parseArgs({ args, allowPositionals: true, options: { html: { type: 'string' } } });
    const [depositsPath, customersPath] = positionals;
    if (values.html === undefined || depositsPath === undefined || customersPath === undefined || positionals.length > 2) {
      return { code: 2, out: `Usage: ${RECOVER_HTML_USAGE}` };
    }
    const { customers, treasury } = parseCustomers(read(customersPath));
    const items = deskItems({ deposits: parseDeposits(read(depositsPath)), records: [], customers, treasury, now: new Date() });
    write(values.html, renderPage(items, treasury, INTRO, 'No chain record in this run.'));
    return { code: 0, out: `Page written to ${values.html}\n` };
  } catch (error) {
    return { code: 2, out: `Cannot write the page: ${error instanceof Error ? error.message : String(error)}\n` };
  }
}
