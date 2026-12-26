import type { NetworkId } from './pay-model.ts';

const SPRITE =
  '<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>' +
  '<symbol id="i-home" viewBox="0 0 16 16"><path d="M2 7.5 8 2.5l6 5M3.5 6.5V13.5h9V6.5"/></symbol>' +
  '<symbol id="i-alert" viewBox="0 0 16 16"><path d="M8 2 14.5 13h-13zM8 6.5v3M8 11.3v.1"/></symbol>' +
  '<symbol id="i-check" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/><path d="m5.3 8.2 1.9 1.9 3.5-3.8"/>' +
  '</symbol><symbol id="i-x" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6"/>' +
  '<path d="m5.8 5.8 4.4 4.4M10.2 5.8l-4.4 4.4"/></symbol><symbol id="i-cross" viewBox="0 0 16 16">' +
  '<path d="m4 4 8 8M12 4l-8 8"/></symbol><symbol id="i-down" viewBox="0 0 16 16">' +
  '<path d="M8 2.5v10M3.5 8.5 8 13l4.5-4.5"/></symbol><symbol id="i-wallet" viewBox="0 0 16 16">' +
  '<path d="M2.5 4.5h10a1 1 0 0 1 1 1v7a1 1 0 0 1-1 1h-9a1 1 0 0 1-1-1zM2.5 4.5l9-2v2M10.5 9h1.5"/></symbol>' +
  '<symbol id="i-memo" viewBox="0 0 16 16"><path d="M3.5 2h9v12h-9zM6 5.5h4M6 8h4M6 10.5h2"/></symbol>' +
  '<symbol id="i-flask" viewBox="0 0 16 16">' +
  '<path d="M6 2h4M7 2v4.5L3 13a1 1 0 0 0 .9 1.5h8.2A1 1 0 0 0 13 13L9 6.5V2M4.8 10.5h6.4"/></symbol>' +
  '<symbol id="i-link" viewBox="0 0 16 16">' +
  '<path d="m6.5 9.5 3-3M7 4.5l1.2-1.2a3.2 3.2 0 0 1 4.5 4.5L11.5 9M9 11.5l-1.2 1.2a3.2 3.2 0 0 1-4.5-4.5L4.5 7"/></symbol>' +
  '<symbol id="i-ext" viewBox="0 0 16 16"><path d="M9 2.5h4.5V7M13.5 2.5 7 9M11.5 9v4h-9v-9h4"/></symbol>' +
  '<symbol id="i-up" viewBox="0 0 16 16"><path d="M8 11V2.5M4.5 6 8 2.5 11.5 6M2.5 13.5h11"/></symbol>' +
  '<symbol id="i-refresh" viewBox="0 0 16 16"><path d="M13.5 8A5.5 5.5 0 1 1 11.8 4M13.5 2.5V5H11"/></symbol>' +
  '<symbol id="i-card" viewBox="0 0 16 16"><rect x="1.5" y="3.5" width="13" height="9" rx="1.5"/>' +
  '<path d="M1.5 6.5h13"/></symbol><symbol id="i-lock" viewBox="0 0 16 16">' +
  '<rect x="3" y="7" width="10" height="7" rx="1.5"/><path d="M5.2 7V5a2.8 2.8 0 0 1 5.6 0v2"/></symbol>' +
  '<symbol id="i-chev" viewBox="0 0 16 16"><path d="m6 3.5 4.5 4.5L6 12.5"/></symbol>' +
  '<symbol id="i-gear" viewBox="0 0 16 16"><circle cx="8" cy="8" r="2.2"/>' +
  '<path d="M8 1.8v1.7M8 12.5v1.7M1.8 8h1.7M12.5 8h1.7M3.6 3.6l1.2 1.2M11.2 11.2l1.2 1.2M3.6 12.4l1.2-1.2M11.2 4.8l1.2-1.2"/>' +
  '</symbol><symbol id="i-search" viewBox="0 0 16 16"><circle cx="7" cy="7" r="4.5"/>' +
  '<path d="m10.5 10.5 3 3"/></symbol><symbol id="i-menu" viewBox="0 0 16 16">' +
  '<path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11"/></symbol><symbol id="i-return" viewBox="0 0 16 16">' +
  '<path d="M6 3.5 2.5 7 6 10.5M2.5 7h7a4 4 0 0 1 0 6H8"/></symbol><symbol id="i-back" viewBox="0 0 16 16">' +
  '<path d="M13 8H3M7 3.5 2.5 8 7 12.5"/></symbol><symbol id="i-copy" viewBox="0 0 16 16">' +
  '<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/>' +
  '<path d="M10.5 5.5v-2a1 1 0 0 0-1-1h-6a1 1 0 0 0-1 1v6a1 1 0 0 0 1 1h2"/></symbol>' +
  '<symbol id="i-qr" viewBox="0 0 16 16"><rect x="2.5" y="2.5" width="4" height="4" rx=".6"/>' +
  '<rect x="9.5" y="2.5" width="4" height="4" rx=".6"/><rect x="2.5" y="9.5" width="4" height="4" rx=".6"/>' +
  '<path d="M9.5 9.5h2v2M14 9.5v.1M9.5 14h.1M12 14h2v-2.5"/></symbol><symbol id="i-info" viewBox="0 0 16 16">' +
  '<circle cx="8" cy="8" r="6"/><path d="M8 7.2v3.6M8 5v.1"/></symbol><symbol id="i-clock" viewBox="0 0 16 16">' +
  '<circle cx="8" cy="8" r="6"/><path d="M8 4.5V8l2.2 1.5"/></symbol><symbol id="i-plus" viewBox="0 0 16 16">' +
  '<path d="M8 3.5v9M3.5 8h9"/></symbol><symbol id="i-vault" viewBox="0 0 16 16">' +
  '<rect x="2" y="2.5" width="12" height="10" rx="1.5"/><circle cx="8" cy="7.5" r="2.2"/>' +
  '<path d="M8 5.3v1.4M5 12.5v1.5M11 12.5v1.5"/></symbol><symbol id="i-user" viewBox="0 0 16 16"><circle cx="8" cy="5" r="2.8"/><path d="M2.8 14a5.2 5.2 0 0 1 10.4 0"/></symbol>' +
  '<symbol id="i-out" viewBox="0 0 16 16">' +
  '<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M2.5 13.5h11"/></symbol></defs></svg>';

export type IconName =
  | 'home'
  | 'alert'
  | 'check'
  | 'x'
  | 'cross'
  | 'down'
  | 'wallet'
  | 'flask'
  | 'ext'
  | 'link'
  | 'up'
  | 'refresh'
  | 'card'
  | 'lock'
  | 'chev'
  | 'gear'
  | 'menu'
  | 'memo'
  | 'search'
  | 'return'
  | 'back'
  | 'copy'
  | 'qr'
  | 'info'
  | 'clock'
  | 'plus'
  | 'out'
  | 'vault'
  | 'user';

export const icon = (name: IconName): string => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;

export const spinIcon = icon('refresh').replace('class="ic"', 'class="ic spin"');

export const ICONS = SPRITE;

export const LOGO = '<img class="logo" src="./favicon.svg" alt="" width="28" height="28">';

export const MERCHANT_LOGO = '<img class="logo" src="./merchant.svg" alt="" width="28" height="28">';

const disc = (cls: string, fill: string, glyph: string): string =>
  `<svg class="mark ${cls}" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12" fill="${fill}"/>${glyph}</svg>`;
export const MARKS: Record<NetworkId, string> = {
  'ethereum-sepolia':
    '<svg class="mark eth" viewBox="0 0 1920 1920" aria-hidden="true"><circle cx="960" cy="960" r="912" class="disc"/>' +
    '<path class="c1" d="m959.8 80.7-539.7 895.6 539.7-245.3z"/>' +
    '<path class="c2" d="m959.8 731-539.7 245.3 539.7 319.1z"/>' +
    '<path class="c2" d="m1499.6 976.3-539.8-895.6v650.3z"/>' +
    '<path class="c3" d="m959.8 1295.4 539.8-319.1-539.8-245.3z"/>' +
    '<path class="c1" d="m420.1 1078.7 539.7 760.6v-441.7z"/>' +
    '<path class="c2" d="m959.8 1397.6v441.7l540.1-760.6z"/>' +
    '</svg>',
  'base-sepolia': disc('base', '#0000ff', '<rect x="5" y="5" width="14" height="14" rx="1.3" fill="#fff"/>'),
  'arbitrum-sepolia': disc(
    'arb',
    '#213147',
    '<path fill="#12aaff" d="m13.2 13.22-.78 2.12a.3.3 0 0 0 0 .18l1.35 3.66 1.56-.89-1.87-5.07c-.05-.12-.21-.12-.26 0Zm1.58-3.58c-.04-.11-.21-.11-.25 0l-.79 2.13a.3.3 0 0 0 0 .18l2.22 5.99 1.56-.9z"/>' +
      '<path fill="#9dcced" d="M12 4.99q.06 0 .11.03l5.97 3.39q.1.07.11.19v6.79q-.01.13-.11.19l-5.97 3.39a.2.2 0 0 1-.22 0l-5.97-3.39a.2.2 0 0 1-.11-.19V8.61q.01-.13.11-.19l5.97-3.4A.2.2 0 0 1 12 4.99ZM12 4a1 1 0 0 0-.62.16L5.42 7.56a1.2 1.2 0 0 0-.62 1.05v6.78c0 .44.23.84.62 1.05l5.96 3.4q.3.16.62.16t.62-.16l5.96-3.4c.39-.21.62-.62.62-1.05V8.61c0-.44-.23-.84-.62-1.05l-5.97-3.4A1.3 1.3 0 0 0 12 4Z"/>' +
      '<path fill="#fff" d="m8.05 17.94.55-1.48 1.11.91-1.04.93zm3.45-9.82H9.98a.3.3 0 0 0-.25.17l-3.24 8.76 1.56.89 3.57-9.64c.04-.09-.03-.18-.12-.18Zm2.64 0h-1.51a.3.3 0 0 0-.25.17l-3.71 10 1.57.89 4.03-10.88c.03-.09-.04-.18-.13-.18Z"/>',
  ),
  'op-sepolia':
    '<svg class="mark op" viewBox="841 529 817 817" aria-hidden="true">' +
    '<rect width="817" height="817" x="841" y="529" class="bg" rx="408.5"/>' +
    '<path class="fg" d="M1249.77 576.871c156.99 0 284.3 127.309 284.3 284.304 0 156.995-127.31 284.305-284.3 284.305v152.63c-157 0-284.304-127.31-284.304-284.31 0-156.994 127.304-284.301 284.304-284.301V576.871Zm-1.32 219.963c-30.88 62.008-77.33 108.452-139.34 139.337v2.635c62.01 30.884 108.46 77.334 139.34 139.334h2.64c30.88-62 77.33-108.45 139.33-139.334v-2.635c-62-30.885-108.45-77.329-139.33-139.337h-2.64Z"/>' +
    '</svg>',
  'avalanche-fuji': disc(
    'avax',
    '#e84142',
    '<path fill="#fff" d="M8.01 18.72H5.33c-.57 0-.85 0-1.02-.1a.6.6 0 0 1-.31-.51c-.01-.19.13-.42.41-.89l6.64-11.08c.28-.47.43-.7.61-.79a.7.7 0 0 1 .62 0c.18.09.32.32.6.79l1.37 2.26c.23.32.41.67.54 1.04q.11.44 0 .89a4 4 0 0 1-.53 1.04l-3.49 5.84-.01.02q-.26.52-.68.96a2 2 0 0 1-.83.46c-.28.07-.6.07-1.24.07Zm6.8 0h3.85c.58 0 .86 0 1.03-.11a.6.6 0 0 0 .31-.51c.01-.19-.12-.41-.39-.85l-.03-.05-1.93-3.12-.02-.04c-.27-.43-.41-.65-.59-.74a.7.7 0 0 0-.62 0c-.18.09-.32.32-.6.78l-1.93 3.12v.01c-.28.46-.42.69-.41.88a.6.6 0 0 0 .31.51c.17.12.45.12 1.02.12Z"/>',
  ),
  stellar:
    '<svg class="mark xlm" viewBox="-46.73 -59.43 280 280" aria-hidden="true"><circle cx="93.27" cy="80.57" r="140" class="disc"/>' +
    '<path d="M93.29,0C103.93,0,114.23,2.1,123.97,6.22c5.17,2.19,10.13,4.98,14.74,8.24l-.98.52-12.65,6.48c-9.66-5.41-20.64-8.24-31.79-8.24h-.51c-8.59.09-16.97,1.8-24.87,5.11-7.91,3.35-15,8.11-21.07,14.21-12.39,12.49-19.23,29.06-19.23,46.65,0,2.88.17,5.75.56,8.63l.13.9.81-.43,109.19-55.92,22.61-11.59,25.6-13.13v14.85l-26.37,13.52-12.95,6.61-115.09,59.02-.51.3-5.9,3.01-5.98,3.05v-.04l-.56.26L0,118.03v-14.85l6.5-3.3c5.43-2.79,8.68-8.54,8.21-14.68-.13-2.02-.21-4.03-.21-6.05,0-10.69,2.09-21.07,6.2-30.86,3.97-9.44,9.66-17.9,16.88-25.19,7.22-7.25,15.64-13,25.04-17C72.31,2.1,82.65,0,93.29,0Z"/>' +
    '<path d="M186.54,42.36v14.85l-6.5,3.3c-5.43,2.79-8.68,8.54-8.21,14.68.17,2.02.21,4.08.21,6.09,0,10.69-2.09,21.07-6.2,30.86-3.97,9.44-9.66,17.9-16.88,25.19-7.22,7.3-15.68,13.01-25.04,17-9.7,4.12-20.04,6.22-30.68,6.22s-20.94-2.1-30.68-6.22c-5.21-2.23-10.17-5.02-14.79-8.28l13.08-6.7.51-.26c9.66,5.41,20.68,8.28,31.88,8.28h.47c8.59-.04,16.97-1.76,24.87-5.11,7.91-3.35,15-8.11,21.07-14.21,12.39-12.45,19.23-29.06,19.23-46.65,0-2.88-.17-5.79-.56-8.67l-.13-.9-.81.43-109.27,55.84-22.61,11.59L0,152.75v-14.85l26.28-13.48,12.95-6.61L186.54,42.36Z"/>' +
    '</svg>',
};
