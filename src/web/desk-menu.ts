import { byId } from './shared.ts';

export function mountDeskMenu(phone: MediaQueryList): (open: boolean) => void {
  function setMenu(open: boolean): void {
    const wasOpen = byId('side').classList.contains('open');
    byId('side').classList.toggle('open', open);
    byId('menu').setAttribute('aria-expanded', String(open));
    document.querySelector('.main')?.toggleAttribute('inert', open);
    if (open) byId('menu-close').focus();
    else if (wasOpen) byId('menu').focus();
  }
  byId('menu').addEventListener('click', () => {
    setMenu(!byId('side').classList.contains('open'));
  });
  byId('menu-close').addEventListener('click', () => {
    setMenu(false);
  });
  phone.addEventListener('change', () => {
    setMenu(false);
  });
  document.addEventListener('keydown', (event) => {
    if (!byId('side').classList.contains('open')) return;
    if (event.key === 'Escape') {
      setMenu(false);
      return;
    }
    if (event.key !== 'Tab') return;
    const items = [...byId('side').querySelectorAll<HTMLElement>('button, a[href], input')].filter(
      (element) => element.offsetParent !== null,
    );
    const edge = items[event.shiftKey ? 0 : items.length - 1];
    if (document.activeElement === edge || !byId('side').contains(document.activeElement)) {
      event.preventDefault();
      items[event.shiftKey ? items.length - 1 : 0]?.focus();
    }
  });
  return setMenu;
}
