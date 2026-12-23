import { renderSVG } from 'uqr';

export const qrHtml = (data: string, label: string): string =>
  `<div class="qr" role="img" aria-label="${label}">${renderSVG(data, { ecc: 'M', border: 1, pixelSize: 1 })}</div>`;
