import { CHAINS, type ChainName } from '../burn/chains.ts';

export type Network = ChainName | 'stellar-testnet' | 'stellar-public' | 'ethereum' | 'base' | 'arbitrum';

export interface Citation {
  network: Network;
  hash: string;
  refused: boolean;
  files: string[];
}

const HOSTS = new Map<string, Network>([
  ...(Object.keys(CHAINS) as ChainName[]).map((name): [string, Network] => [new URL(CHAINS[name].explorer).host, name]),
  ['etherscan.io', 'ethereum'],
  ['basescan.org', 'base'],
  ['arbiscan.io', 'arbitrum'],
  ['stellar.expert/explorer/testnet', 'stellar-testnet'],
  ['stellar.expert/explorer/public', 'stellar-public'],
  ['horizon-testnet.stellar.org', 'stellar-testnet'],
  ['horizon.stellar.org', 'stellar-public'],
]);

const LINK = /https:\/\/([\w.-]+(?:\/explorer\/\w+)?)\/(?:tx|transactions)\/((?:0x)?[0-9a-f]{64})(?![0-9a-f])/giu;

// A transaction is presented as refused when its section heading or its table row speaks of refused attacks.
const REFUSED = /\battacks?\b.*\brefused?\b|\brefused?\b.*\battacks?\b/iu;

export function citationsIn(files: readonly { name: string; text: string }[]): Citation[] {
  const found = new Map<string, Citation>();
  for (const { name, text } of files) {
    let heading = '';
    let fenced = false;
    for (const line of text.split('\n')) {
      if (line.startsWith('```')) fenced = !fenced;
      else if (!fenced && line.startsWith('#')) heading = line;
      const row = line.startsWith('|') ? (line.split('|')[1] ?? '') : '';
      const refused = REFUSED.test(heading) || REFUSED.test(row);
      for (const [, host = '', written = ''] of line.matchAll(LINK)) {
        const network = HOSTS.get(host);
        if (network === undefined) continue;
        const hash = written.toLowerCase();
        const key = `${network} ${hash}`;
        const citation: Citation = found.get(key) ?? { network, hash, refused: false, files: [] };
        citation.refused ||= refused;
        if (!citation.files.includes(name)) citation.files.push(name);
        found.set(key, citation);
      }
    }
  }
  return [...found.values()];
}
