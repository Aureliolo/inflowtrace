import { icon } from './icons.ts';
import { byId } from './shared.ts';

const TOAST_MS = 12_000;

export function mountWalletToast(): (message: string) => void {
  let timer: number | undefined;
  function expire(): void {
    const toast = byId('wallet-status');
    if (toast.contains(document.activeElement)) timer = window.setTimeout(expire, TOAST_MS);
    else toast.replaceChildren();
  }
  return (message) => {
    window.clearTimeout(timer);
    byId('wallet-status').innerHTML = message
      ? `<span>${message}</span><button class="btn icb" type="button" data-toast-close aria-label="Dismiss">${icon('x')}</button>`
      : '';
    if (message) timer = window.setTimeout(expire, TOAST_MS);
  };
}
