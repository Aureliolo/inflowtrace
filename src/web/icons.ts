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
