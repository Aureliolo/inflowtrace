import { readFileSync } from 'node:fs';
import { packageRoot } from "../package-root.js";
import { DESK_TITLE, deskBody } from "./page.js";
const sheet = (name) => readFileSync(new URL(`src/web/${name}`, packageRoot), 'utf8');
export const STYLE = sheet('tokens.css') + sheet('styles.css');
export function renderPage(items, treasury, intro) {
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
