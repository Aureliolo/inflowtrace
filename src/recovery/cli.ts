import { deskItems, historyNote, ownLines, strayLines, type DeploymentRef } from '../desk/items.ts';
import { renderPage } from '../desk/document.ts';
import type { DepositFactory } from '../deposit/address.ts';
import { parse, usageError } from '../live/args.ts';
import { messageOf, type CliResult } from '../result.ts';
import { parseApprovals, parseApprovers, suggestionsJson } from './approve.ts';
import { exportDecisions } from './export.ts';
import { named, parseCustomers, parseDeposits, readAs } from './load.ts';

export const RECOVER_USAGE =
  'inflowtrace recover <deposits.json> <customers.json> [--html <out.html>] [--decisions <out.json>] [--approvals <file> --approvers <file>] [--csv <out.csv>] [--deployments <file>]';

const INTRO = [
  'Each unmatched deposit shows its reason, the likely owners and the decision the desk suggests.',
  'These are suggestions until a named approver signs one with "inflowtrace approve". An approval counts only when its signature checks against the approvers list.',
];

export interface RecoverContext {
  ownAccounts?: readonly string[];
  deployments?: readonly DeploymentRef[];
  depositFactories?: readonly DepositFactory[];
}

export function runRecover(
  args: string[],
  read: (path: string) => string,
  write: (path: string, text: string) => void,
  { ownAccounts = [], deployments = [], depositFactories = [] }: RecoverContext = {},
): CliResult {
  let parsed;
  try {
    parsed = parse({
      args,
      allowPositionals: true,
      options: {
        html: { type: 'string' },
        decisions: { type: 'string' },
        approvals: { type: 'string' },
        approvers: { type: 'string' },
        csv: { type: 'string' },
      },
    });
  } catch (error) {
    return usageError(error, RECOVER_USAGE);
  }
  const {
    values,
    positionals: [depositsPath, customersPath, ...extra],
  } = parsed;
  if (depositsPath === undefined || customersPath === undefined || extra.length)
    return { code: 2, out: `Usage: ${RECOVER_USAGE}` };
  if (
    (values.approvals === undefined) !== (values.approvers === undefined) ||
    (values.csv !== undefined && values.approvals === undefined)
  ) {
    return { code: 2, out: `--approvals and --approvers go together, and --csv needs them.\nUsage: ${RECOVER_USAGE}` };
  }
  try {
    const customersFile = read(customersPath);
    const { customers, treasury } = named(customersPath, () => parseCustomers(customersFile));
    const approvals = values.approvals === undefined ? [] : readAs(read, values.approvals, parseApprovals);
    const approvers = values.approvers === undefined ? [] : readAs(read, values.approvers, parseApprovers);
    const depositsFile = read(depositsPath);
    const items = deskItems({
      deposits: named(depositsPath, () => parseDeposits(depositsFile)),
      records: [],
      customers,
      treasury: { ...treasury, ownAccounts },
      approvals,
      approvers,
      deployments,
      depositFactories,
    });
    const strays = items.flatMap((item) => (item.status === 'stray' ? [item] : []));
    const written: string[] = [];
    if (values.html !== undefined) {
      write(values.html, renderPage(items, treasury, INTRO));
      written.push(`Page written to ${values.html}`);
    }
    if (values.decisions !== undefined) {
      write(
        values.decisions,
        suggestionsJson(
          items,
          customers.map((c) => c.id),
        ),
      );
      written.push(
        `Suggestions written to ${values.decisions}. Approve one with: inflowtrace approve ${values.decisions} --tx <hash> --approvers <file>`,
      );
    }
    if (values.csv !== undefined) {
      const valid = strays.flatMap((s) => (s.approval?.signature === 'valid' ? [s.approval.decision] : []));
      write(values.csv, exportDecisions(valid));
      written.push(`${String(valid.length)} valid approvals written to ${values.csv}`);
    }
    const shown = items.flatMap((item) =>
      item.status === 'stray' ? strayLines(item) : item.status === 'own' ? ownLines(item) : [],
    );
    const report = shown.length ? [...shown, historyNote(items)].filter(Boolean).join('\n') : 'No exceptions.';
    return { code: 0, out: [report, ...written].join('\n') + '\n' };
  } catch (error) {
    return { code: 2, out: `Cannot read the files: ${messageOf(error)}\n` };
  }
}
