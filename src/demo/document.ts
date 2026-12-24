import { readFileSync } from 'node:fs';
import { packageRoot } from '../package-root.ts';
import type { Treasury } from '../recovery/types.ts';
import type { DeskItem } from './demo.ts';
import { DESK_TITLE, deskBody } from './page.ts';

const sheet = (name: string): string => readFileSync(new URL(`src/web/${name}`, packageRoot), 'utf8');

export const STYLE = sheet('tokens.css') + sheet('styles.css');

export function renderPage(items: readonly DeskItem[], treasury: Treasury, intro: readonly string[]): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Inflowtrace desk</title>
<style>${STYLE}</style>
</head>
<body>
<div class="tb">Testnet. Test USDC only.</div>
<main class="page plain">
${DESK_TITLE}
${deskBody(items, treasury, intro)}
</main>
</body>
</html>
`;
}
