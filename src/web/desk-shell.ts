import { payLinkButton } from './customers.ts';
import { connectButton } from './freighter.ts';
import { MERCHANT_NAME } from './config.ts';
import { homeLoadingHtml, introHtml } from './home.ts';
import { ICONS, LOGO, icon, type IconName } from './icons.ts';
import { THEME_SWITCH, listLoadingHtml } from './shared.ts';

export type DeskViews = readonly (readonly [string, string, IconName])[];

const counted = (id: string): string =>
  id === 'unmatched' ? `<span class="cnt" id="count-${id}" title="Does not count Test mode deposits."></span>` : '';

export function deskShell(views: DeskViews, sandboxed: boolean): string {
  return (
    `${ICONS}
<a class="skip" href="#main">Skip to content</a>
<div class="tb" id="net" role="region" aria-label="Network"></div>
<div class="app">
<aside class="side" id="side" aria-label="Sidebar"><div class="side-in">
<button class="btn icb sclose" type="button" id="menu-close" aria-label="Close menu">${icon('x')}</button>
<div class="acct">${LOGO}<span>Inflowtrace<small>${MERCHANT_NAME} <span class="badge">Demo</span></small></span>` +
    `</div>
<nav class="menu" aria-label="Main">
` +
    views
      .map(
        ([id, label, glyph]) => `<button type="button" data-go="${id}">${icon(glyph)}${label}${counted(id)}</button>`,
      )
      .join('\n') +
    `
<p>Public</p>
<a href="pay.html?id=43&amp;amount=2">${icon('link')}Pay page</a>
<a href="deposit.html">${icon('search')}Find a deposit</a>
</nav>
${THEME_SWITCH}
</div>` +
    `</aside>
<div class="main">
<header class="top">
<button class="btn icb mbtn" type="button" id="menu" aria-expanded="false" aria-controls="side" ` +
    `aria-label="Menu">${icon('menu')}</button>
<a class="brand" href="#home" data-go="home" aria-label="Inflowtrace">${LOGO}<span class="bn">Inflowtrace</span></a>
<button class="btn icb sbtn" type="button" id="search-open" aria-label="Search" aria-expanded="false">` +
    `${icon('search')}</button>
<label class="search"><span class="sr">Search customers, invoices, transactions</span>${icon('search')}` +
    `<input id="top-search" type="search" placeholder="Search customers, invoices, transactions" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="top-suggest"><kbd aria-hidden="true">/</kbd></label>` +
    `<div class="sugg" id="top-suggest" role="listbox" aria-label="Search results" hidden></div>
<span class="sp"></span>
` +
    `<button type="button" class="btn dc-back" id="dc-back">${icon('back')}Unmatched</button>
` +
    (sandboxed
      ? `<button class="btn tsend" type="button" aria-label="Send test payment">${icon('flask')}<span class="tl">Send test<span class="tx"> payment</span></span></button>`
      : '') +
    `
<span class="wal" id="wal">${connectButton(undefined, undefined)}</span>
</header>
<main class="page" id="main">

<div data-view="home">
<div class="titlerow"><h1>Home</h1><span class="upd" id="updated" data-upd></span>` +
    `</div>
${introHtml(sandboxed)}
<div class="res warn offline" data-offline role="status"></div>
<div id="home-body">${homeLoadingHtml()}</div>
</div>

<div data-view="unmatched" class="unm">
<div class="titlerow"><h1>Unmatched</h1><div class="acts">` +
    `<span class="upd" id="status" role="status">Reading the testnet.</span><span id="page-more"></span></div></div>
<p class="hint">Test mode deposits are not listed or counted here.</p>
<p class="res info" id="link-note" role="status"></p>
<p class="res" id="approvals-status" role="status"></p>
<div class="res warn offline" data-offline role="status"></div>
<div class="tabs" role="tablist" aria-label="Unmatched">
<button type="button" role="tab" aria-selected="true" data-t="open">Open<span class="n" id="count-open"></span>` +
    `</button>
<button type="button" role="tab" aria-selected="false" data-t="done">Resolved<span class="n" id="count-done">` +
    `</span></button>
</div>
<div id="desk">
<div data-tab="open" id="strays-open">${listLoadingHtml()}</div>
<div data-tab="done" id="strays-done" hidden></div>
</div>
</div>

<div data-view="payments">
<div class="titlerow"><h1>Payments</h1><div class="acts"><span class="upd" data-upd></span>` +
    `${payLinkButton()}<button class="btn" type="button" id="export">` +
    `${icon('out')}Export</button></div></div>
<div class="res warn offline" data-offline role="status"></div>
<div id="payments-body">${listLoadingHtml()}</div>
</div>

<div data-view="memos"></div>

<div data-view="customers">
<div class="titlerow"><h1>Customers</h1><div class="acts"><span class="upd" data-upd></span>` +
    `${payLinkButton()}</div></div>
<div class="res warn offline" data-offline role="status"></div>
<div data-search-chip></div>
<div id="customers-body">${listLoadingHtml()}</div>
</div>

` +
    (sandboxed
      ? `<div data-view="sandbox"><div class="titlerow"><h1>Test mode</h1></div><div id="sandbox-body"></div></div>`
      : '') +
    `

<div data-view="treasury">
<div class="titlerow"><h1>Treasury</h1><span class="upd" data-upd></span></div>
<div class="res warn offline" data-offline role="status"></div>
<div id="treasury-body">${listLoadingHtml()}</div>
</div>

</main></div>
<div class="toast" id="wallet-status" role="status"></div>
<div class="sr" role="status" id="delayed-said"></div><div class="sr" role="status" id="filtered"></div></div>`
  );
}
