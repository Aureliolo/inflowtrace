# Threat model

Testnet only today. Each section says what a key can do, what it cannot, and what a leak costs. The money rules are in `docs/invariants.md`. The names in brackets are the checks that enforce each claim.

## Contract admin and deployer

One Stellar key, recorded as `deployer` in `data/deployments.json`. It is the admin of the main and the Test mode treasury. It is an approver on neither. On earlier treasuries it is the admin and the approver.

- Can: add and remove approvers, issue customer ids and bind the receiver once (`add_approver`, `remove_approver`, `issue_customer`, `bind_receiver`, all behind `require_admin`). Release one paid or credited arrival once to an address it names (`release_paid`). It cannot settle with the admin key itself, but it can list an approver of its own (`add_approver`) and then refund, credit and pay out through that.
- Cannot: upgrade or replace either contract, since neither calls `update_current_contract_wasm`. Change the receiver, the USDC token or the CCTP messenger once set (`ReceiverAlreadyBound`, constructor only). Release an unmatched deposit that was not credited or a refunded arrival (`NotPaid`, `AlreadySettled`). Settle one arrival twice (`AlreadySettled`). Change the receiver contract, which has no admin at all.
- If it leaks: the holder can release every paid and credited arrival not yet released to an address they name (`release_paid`), which is the customers' money and the bulk of the treasury. They can also add themselves as approver (`add_approver`) and pay out all unrecorded funds (`release_unrecorded` up to balance minus the open total). Funds already refunded or released are gone and cannot be touched. Removing an approver does not help, since the admin can list any address again and the admin cannot be changed. Recovery is to deploy a new pair and move customers to it. A new pair needs new deposit factories, so every customer's EVM deposit address changes, and the watcher reads only the current ones. Anyone can still sweep USDC sent to an old address later, but it goes to the old receiver, where someone must deliver it by hand into the old treasury, which the old admin key still controls.
- Mainnet: make the admin a multisig account, keep it out of the approver set (the contract does not require them to be the same) and rotate approvers with `remove_approver`.

## The approver

Any address in the treasury's approver set. On the main treasury that is one key, `approver` in `data/deployments.json`, and it is not the admin. On earlier treasuries it is the deployer. `data/approvers.json` is only the desk's and the CLI's list for showing buttons and checking approvals. The contract checks its own set.

- Can: `settle_refund` and `settle_credit` on an unmatched deposit, and `release_unrecorded` (all behind `require_approver`, which needs the address to authorise the call and be in the set).
- Cannot: settle an arrival that is not stored by the bound receiver (`NoArrival`), a paid arrival (`NotStray`), or the same arrival twice (`AlreadySettled`). Send a refund anywhere but the burner recorded in the attested message, since the burn's `mint_recipient` is the stored burner (`settle_refund`). Credit to a customer id that was never issued (`UnknownCustomer`). Move funds that are inside the open total through a payout (`ExceedsUnrecorded`). Pay out the same 32-byte tag twice (`AlreadyPaidOut`).
- If it leaks: the holder can refund or credit unmatched deposits early or wrongly, and can pay the whole unrecorded balance to any address under new tags, since the tag is not tied to a transaction. Where the approver and the admin differ, as on the main treasury, a credit is not money out, since only the admin releases it, and recovery is `remove_approver`. On earlier treasuries one key is both, so a leak there is a leaked admin.
- Mainnet: two approvers who must agree off chain, small unrecorded balances, and the desk's payout check against the scan file kept on.
- A planted history: somebody can send four small amounts from an exchange's wallet under their own id. If no earlier deposit from that wallet here named or was credited to anyone else, the next deposit from it with no id is suggested as theirs. The desk has that credit preselected, and the amount of the deposit plays no part, so four small deposits can steer a large one. An approver still signs, and the evidence line names only the sender.

## Test mode approver keys

`TEST_MODE_APPROVER_SECRET` and `TEST_MODE_PQ_SECRET`, Worker secrets. Only the public keys are in `data/sandbox-approver.json` and `data/sandbox-pq-approver.json`, which the desk bundles. The Worker signs with them only for a valid call to `POST /settle` (`src/worker/settle.ts`), and for the hourly expiry.

- Can: settle unmatched deposits on the Test mode treasury, which is one of its two approvers (the other is the post-quantum key), so that any visitor can try a real settlement. It can also pay out the Test mode treasury's unrecorded balance, which is normally zero.
- Cannot: touch the main treasury, whose approver set does not list it (`only_a_listed_approver_settles`, S1 in the invariants). Release a credit, issue ids or change the approver set, which need the admin. Take more than Test mode holds, which is a few 1 USDC test burns.
- If it leaks: it holds only testnet rights on the Test mode treasury. Replace it with `inflowtrace deploy --sandbox --rotate-approver --rotate-pq-approver`, then `wrangler secret put` both names. Someone may disable it, and then the desk says so.
- Mainnet: no equivalent. Test mode is testnet only.

## The relayer's EVM key

`EVM_PRIVATE_KEY`, a Worker secret (`src/worker/relayer.ts`).

- Can: pay gas for `sweep` on the deposit factory, which anyone may call and which takes no destination (D3). Burn USDC it holds from Ethereum Sepolia to the Test mode receiver for the Test mode refill (`refillSandbox`, S2), under the rules in "Cost ceiling" below. Also burn 1 USDC, or 1.35 USDC for id 443, fast from Ethereum Sepolia to the Test mode receiver when a visitor posts to the Worker's `/test-payment` route, within the limits below (`handleTestPayment`). It spends that USDC and the gas, and nothing else. When its allowance is too small it approves 50 USDC to Circle's TokenMessenger, which takes USDC only in a burn this key sends.
- Cannot: change where a sweep goes, since the factory's settings are immutable and the deposit contract obeys only its factory (`NotFactory`, D2). Hold any role on a treasury or receiver.
- If it leaks: the holder owns whatever USDC and ETH the address holds, and nothing else. The Worker's own limits do not bind a thief. Keep a small float. Recovery is a new key and `wrangler secret put`.
- Mainnet: the key would hold real gas money. Keep the USDC refill out of it, since Test mode does not exist there.

## The relayer's Stellar account

`STELLAR_SECRET_KEY`, a Worker secret. It signs `receive` and pays its fee. While Stellar's storage fee is too large for a transaction's own fee field, one delivery may cost up to 2,000 XLM.

- Can: submit attested CCTP messages to the receiver. That call is open to anyone (`receive`, I7), so this account has no extra right.
- Cannot: choose the amount, the customer id or the destination. They come from the attested message and the minted balance (I3, I7, I9). Replay a message (I4). Act on either treasury, because it is not an admin or approver. The CLI settles with the same variable name, so the Worker's secret must be its own account, never the deployer or an approver.
- If it leaks: the holder can spend its XLM and nothing else. Recovery is a new funded account.
- Mainnet: same, with a small XLM balance.

## The hosted Worker

`inflowtrace-relayer` is one Cloudflare Worker with a `scheduled` handler and a `fetch` handler. `workers_dev` is on, so its address is public, and `preview_urls` is off. It holds the two relayer secrets above, the two Test mode approver secrets and the RPC URLs in `wrangler.jsonc`, which are public and carry no key.

Public routes. There are six public routes and every other path gets 404.

The site reaches these routes through `/api` on its own address. A Pages Function (`pages/functions/api/[[path]].ts`) takes `/api/*` only, drops the prefix and hands the request to the Worker over a service binding, so the visitor's browser never has to look up a workers.dev name. Cloudflare's DNS often fails to find workers.dev and pages.dev names, which is why the site has its own address. Both `https://inflowtrace.paradisia.ch` and the older `https://inflowtrace.pages.dev` serve the same build and work in full, so old links do not break. The Function refuses any path that is not one of the routes. The Worker counts its limits by `cf-connecting-ip`, which Cloudflare sets itself and the binding passes on, so a visitor cannot choose it on either way in.

The routes:

- `GET /test-payment` says whether a test payment could be sent now and signs nothing. `POST /test-payment` signs one test burn for a visitor. Their limits are under "Public routes and abuse".
- `POST /webhook-receiver` and `GET /webhooks` are the Test mode webhook receiver and its list of the last ten deliveries. They are described under "Public routes and abuse".
- `GET /refund-leg?tx=<64 hex>` is read only. It tells the desk whether the Worker has finished the receive on the source chain for a refund the treasury burned, and gives the receive transaction. It signs nothing and sends nothing. It reads the Worker's own record, answers CORS for the site's two addresses only, and is rate limited by caller address like the other route. The same refund legs are finished by the schedule, not by this route.
- `POST /settle` settles one open unmatched deposit on the Test mode treasury with the Test mode approver keys. Its limits are under "Public routes and abuse".
- `POST /relay?chain=&tx=` relays the desk's own test payment without waiting for the schedule. Its limits are under "Public routes and abuse".

State. The Worker keeps a little state in a SQLite-backed Durable Object class (`SEND_GATE`) and nothing else. A second object of that class holds only the send lock of the Test mode approver account. The first one holds:

- a send lock: an in-flight flag, its holder and the time of the last test burn
- a count of test payments per visitor and UTC day, under `visitor:<key>`, and of settlements, under `visitor:settle:<key>`
- the last ten webhook deliveries and the last 800 sent keys (an event id for each target, room for 200 events across 4 targets), under `hook:recent` and `hook:sent`
- for webhooks, the sender and source transaction of each cross-chain payment the Worker tried to deliver, the Stellar transaction and sender of each main treasury payment it has seen, and the ledger it reads from, under `pending:origin:`, `pending:arrived:` and `pending:watch:` keys. The `origin:` record is written before the receive is sent. The `origin:` and `arrived:` records are never removed
- one record per refund burn, under `refund:<burn hash>`, holding the chain and the receive hash, or a marker that the refund is not one it may finish
- the burns it saw but could not finish, at most 5 per chain, under `pending:<treasury>`, each dropped once delivered or after 24 hours, and under `pending:unmatched:<treasury>`, which of them are the Worker's own that will land unmatched

None of it holds a key. The webhook records hold public testnet data, and a request body of at most 4 KB. Losing it resets the counts and the lock and forgets the unfinished burns. The chain-side limits below do not depend on it.

Keys. The Worker holds four secrets: the two relayer keys and the two Test mode approver keys. The EVM key can spend its own USDC and gas on the five EVM testnets. The Stellar key can submit receives and spend its own XLM. Neither of these holds a role on a treasury. The two Test mode keys are approvers on the Test mode treasury only.

- Can: read recent blocks on the five EVM chains, relay and sweep every minute, finish refund receives on the source chain, run the Test mode refill, refund up to 2 Test mode unmatched deposits older than an hour in the first run of each hour, signed with the Test mode key and never touching the newest open one or the newest deposit waiting for ID 443, so one stays ready to settle (the one exception is that ID 443 deposit once it is five days old, which it refunds before the RPC forgets it, and the refill then sends a new one), and sign the test payment burn with the relayer EVM key. How far back each run reads is in [the README](../README.md#what-is-not-covered).
- Cannot: be made to do anything else by a request. Each run of the schedule takes only the newest burns of at least the 1 USDC minimum, with the cap given in [the README](../README.md#what-is-not-covered), so a flood of dust burns cannot stall it. It finishes at most 2 refund receives and looks at no more than 20 open ones. It runs the refill first. It skips the deposit sweeps while the relayer key holds under 0.005 ETH. Its log lines carry error names only, never an RPC URL or request body. The refill looks only on every fifth minute, and the send lock stops a second send while one is in flight.
- If it leaks: secrets are write-only in Cloudflare, but anyone who can deploy a Worker to the account can read them by deploying code. That is all four keys above. Rotate the two relayer keys, and replace both approvers on the Test mode treasury.

Cost ceiling. The most the Worker can spend in a day is set by its limits and not by traffic:

- test payments: at most 20 a day across all visitors, one every 10 minutes and two a day for each visitor, each 1 or 1.35 testnet USDC plus testnet gas
- the Test mode refill: it burns 1.35 testnet USDC, plus the fast transfer fee, only when no deposit for ID 443 from its own key is waiting, never while an earlier one of its own has not arrived yet or while the list of unfinished burns cannot be read. It counts in the same 20 a day and 10 minute gap as test payments, and stops once 10 burns have left in the last 24 hours
- refund receives: at most 2 per run, and only for refunds the treasury actually burned

So the spend is testnet funds only, and the USDC is about 27 a day at the very most. XLM has no daily limit. Each fee-bump transaction costs at most 2,000 XLM and is refused if it would leave the signing account under 2,000 XLM, so high storage fees stop deliveries and settlements before the account is empty. The floor does not apply to transactions whose fee fits their own fee field. The keys hold a small float. The one cost that traffic can raise is Cloudflare's own billing for requests and Durable Object calls. The rate limit blocks one address, and many addresses can still send requests. Set a Cloudflare billing notification on the account that hosts the Worker, with a low threshold, and check it when the Worker is deployed. This is a setting in Cloudflare and cannot be checked from the repo.

Mainnet: use a separate Cloudflare account, an alert on the schedule failing and a spend cap on the plan.

## The Pages deploy token

A Cloudflare API token on the machine that runs `npm run deploy:web`. It is not in the repo or the bundle.

- Can: publish a new static bundle and a new Pages Function to the Pages project. A hostile bundle could show a wrong treasury or receiver, or make the pay page send to a different address, so it is the way to mislead a user. A hostile Function could call the Worker under a made-up visitor address and so get round every limit counted per visitor. The limits across all visitors, one test payment in 10 minutes and 20 a day, still hold.
- Cannot: change a contract, a Stellar or EVM key, or the Worker, if the token is scoped to Pages edit on this one project. The scope is set in Cloudflare and cannot be checked from the code.
- If it leaks: revoke it and deploy again. The guard in the pay page runs in the browser from the served bundle, so users cannot rely on it alone. The CLI `burn` runs the same guard from a clone.
- Mainnet: scope the token to this project, serve a pinned hash of the bundle and keep the receiver id in the docs as the check.

## Public routes and abuse

The site is static pages. There is no server code of ours besides the Worker and the small Pages Function that hands `/api` requests to it, no database and no login, and no secret in the bundle. A test fails if a secret appears in committed JSON or in a file the desk bundles. The Worker has six public routes, described above: `GET` and `POST /test-payment`, `POST /settle`, `POST /webhook-receiver`, `GET /webhooks`, `GET /refund-leg` and `POST /relay`. Its `/test-payment` limits are below.

A stranger can:

- Load the desk and the pay page. They call Stellar testnet RPC and Circle's Iris sandbox from the browser. The Missing memos page also calls Stellar's public mainnet Horizon server, only to read, and a heavy visitor is limited by those services' own rate limits. Iris answers are cached in localStorage.
- Pick a decision on a Test mode deposit. The desk checks it at once. It is a simulation and sends nothing (`simulate.ts`).
- Press "Try to break it" on the Test mode page. The browser only simulates its four attacks on the main treasury and receiver, with the admin's public key as the source. No key is used and nothing is sent.
- Export the Resolved list, or Payments, as CSV. The browser builds the file from testnet data and any approvals file loaded, so it holds sender addresses and approver names. A cell that a spreadsheet would read as a formula gets a leading apostrophe.
- Settle Test mode unmatched deposits through `POST /settle`, which accepts only the Test mode treasury, an open unmatched deposit and an action the desk offers, and is limited per visitor by `SETTLE_LIMIT` (6 a minute). Each visitor gets at most 8 settlements a UTC day, counted like test payments, and only a settlement that was sent counts. Over it gets 429. Its scan of the deposits reads at most 150 transactions, the asked deposit's first, then the receiver's arrivals, then the newest others, so dust sent to the treasury does not stop it. A transfer it does not read has no memo there. It stops after 200 requests with a 502, and nothing is sent, which takes many thousands of transfers in the RPC's window. It signs with the same account as the hourly expiry, so both take one send lock. While it is held, `/settle` asks the visitor to try again and the expiry waits for its next run. There is no daily limit across all visitors. They spend a few testnet USDC at most, and the refill is capped as set out in "Cost ceiling".
- On chain: call `receive` with a real attested message. It moves the minted USDC to the treasury under the id in the message, and only that (I2, I7). Call the receiver's `sweep`, which pays the treasury (I2). Call the factory's `sweep`, which burns to our receiver, fees capped at 10 basis points, under the minimum refused (D2, D4). Burn USDC to our receiver under an unissued id, no id or under the minimum: that makes an unmatched deposit, which the desk shows and an approver settles. Unmatched deposits are the abuse case. A flood of dust costs the sender USDC and gas, and a dust unmatched deposit leaves only by refund, or by an approver's credit and the admin's release (T1, T6).

- Ask the Worker for a test payment (`src/worker/test-payment.ts`). It signs a fast burn of 1 USDC, or 1.35 USDC for id 443, to the Test mode receiver with the relayer EVM key, under the id the visitor names or an unissued one, and answers with the burn hash and whether it will land paid or as an unmatched deposit. The key stays in the one Worker, so there is no second copy. The route answers CORS for `https://inflowtrace.paradisia.ch` and `https://inflowtrace.pages.dev` only, each with its own name, and refuses any other Origin. A script that sends no Origin is still limited, since every limit is checked on the server:
  - A Workers Rate Limiting binding allows three checks and three sends a minute per `cf-connecting-ip`, counted apart and checked before any chain read. Over either gets 429.
  - `GET /test-payment` says whether a payment could be sent now, and if not why and for how long. It signs and sends nothing. It has its own count of three a minute per address on the same binding, so asking never uses up the sends. A refusal and a clear answer are both remembered in the isolate for a minute, so most calls read no chain. The one exception is the 409 for open unmatched deposits: the check reads them again, and a clear read drops the stored 409 for the `POST` too, so settling a deposit is seen at once. Every limit is still checked on the `POST`.
  - `GET /refund-leg` has its own binding, `REFUND_LEG_LIMIT`, at 60 reads a minute per address, so the desk's reads on load never use up the test-payment allowance. A read costs one Durable Object lookup and no chain call, no signature and no paid call. A finished leg carries a one-hour cache header, but neither workers.dev nor the Pages Function caches them at the edge, so only the visitor's own browser reuses it and every other read reaches the Durable Object.
  - `POST /relay?chain=&tx=` lets the desk relay its own test payment without waiting for the one-minute schedule. It shares the 60-a-minute binding, takes only a burn hash, and relays only a burn whose mint recipient is the Test mode receiver, since that is all the attestation check accepts. A call costs one free Circle read. The one paid step, the Stellar receive, runs once per burn, recorded in the Durable Object, and a repeat by the schedule is refused by the transmitter as already used.
  - A refusal for a limit (429), for a low wallet (503) or for five open unmatched deposits (409, only for an unissued id) is remembered in the isolate for a minute, so repeats cost no RPC reads there. The one repeat that reads again is the check after a 409. A script spread over many isolates can still cost chain reads, which share the public RPC with the relayer.
  - At most 2 test payments per visitor and UTC day. The visitor is the caller address, or the first 64 bits of an IPv6 address. The Durable Object counts them, and a burn that was sent counts even when the request then failed. Over it gets 429.
  - At most one burn per 10 minutes and 20 per rolling 24 hours, across all visitors. One person with many addresses can use up all 20 in a little over three hours and shut everybody else out for the day. That costs at most about 27 testnet USDC a day plus testnet gas. The Worker counts the key's own fast burns (finality threshold 1000) in the last 50 and 7,200 Ethereum Sepolia blocks, read from the token messenger's logs. The refill burns are fast too, so the same count holds them. A restart or a second instance cannot reset the count. The block counts assume 12-second blocks. A faster chain lets a few more through, and a slower one fewer.
  - Refused with 503 when the key holds under 26 USDC, and with 409 while five Test mode unmatched deposits are open in the last 4,320 ledgers (about 6 hours, which keeps the scan inside its request budget) and the payment would land as an unmatched deposit. A payment to an issued id lands paid and is not held back by open unmatched deposits. The refill spends from the same key and goes on while the key holds the amount, so as the balance falls, test payments pause first.
  - The body is empty, `{}` or `{"customerId": n}` with a whole number or decimal string up to 2^64 - 1, at most 200 characters. Anything else gets 400 or 413. Methods other than `GET`, `POST` and `OPTIONS` get 405, other paths 404, other origins 403, and a failure of the chain or the RPC gets a fixed 502 text, which says whether nothing was sent. Nothing from the error goes into a response or a log line, so an RPC URL with a key cannot leak.
  - Sends are serialised through one SQLite-backed Durable Object. It claims an in-flight flag just before signing, after the chain reads, and refuses a claim within a minute of the last send. A send that fails with no burn out frees the flag at once. A burn that may be out keeps the flag until 7 minutes after the claim. No other send starts in that time, from any isolate. If the object cannot be reached the request fails and nothing is signed. The issued ids are the recorded list in `data/deployments.json`, so an id issued later by hand shows as an unmatched deposit until the record is updated.

- Post to `/webhook-receiver` (`src/worker/webhooks.ts`). The route is public, as a receiver on the open internet would be, and the Test mode webhook signing secret is public on purpose. The Worker's own delivery runs the same code inside the Worker, not over the network. A stranger can therefore post a validly signed event of their own, or a bad one, and push real deliveries off the list of ten. The page shows a bad signature as invalid and escapes every field, so the worst case is a noisy list on a testnet demo. The limits: the 60 a minute per address binding, a 4 KB body cap checked on the declared length and again while the body is read, and nothing stored but the last ten entries. The secret is public, so the receiver cannot tell a forged event from the Worker's own. It does not drop a repeated event id either, since that would let a forged copy hide the real delivery. Both show in the list. The receiver sends nothing and signs nothing.
- Read `GET /webhooks`. It is one Durable Object read, with the same 60 a minute limit, and it answers CORS for the site's two addresses only.
- Not make the Worker call a URL of their choosing. The endpoints are the `WEBHOOK_URLS` secret, at most three, https only, with no redirects followed and a 5 second timeout. A visitor never supplies one, so the Worker is not an open proxy. The built-in target is called inside the Worker and not over the network.

Webhook cost. The delivery step runs on each one-minute run and is bounded without traffic. For Test mode it reuses the treasury scan the same run already made for the expiry and the refill. For the main treasury it makes one more RPC call a run, a single `getEvents`, and only while an operator endpoint is set. It sends at most 5 events a run to each of at most 4 targets, so at most 20 outbound calls a run. Payments and settlements go before received transfers under 1 USDC, and within each the main treasury goes before Test mode. More than 4 events of one kind take turns, starting 4 further on each minute. When a send is refused, or the first kind has more than 5 waiting, the fifth send goes to a later kind that still waits, and the later kinds and their events take turns at it. Anyone can still send transfers of 1 USDC or more: enough of them in one window delay real events until they leave it unsent, and past 10,000 chain events in a window the newest are not read. An event is retried on a later run for each target that failed, and not for the others. It leaves the scan window after about 7 days for Test mode and after 6 to 7 hours for the main treasury, so a dead endpoint costs a fixed number of calls and never grows. The operator's receiver is not trusted: a slow one is cut at 5 seconds. Delivery is at least once, so a receiver must drop an event id it has seen.
A stranger cannot move treasury funds, change an approver, issue an id, choose a refund destination or change any setting.

## Find a deposit

The page is static. It reads Circle's Iris sandbox, Stellar testnet and the five source networks from the visitor's browser, and it sends nothing to the Worker. Nothing about a lookup or a claim is stored by us. The hash is in the page address, so the browser history and the host's request logs can hold it. The outside services see the requests.

- A claim link proves that the paying wallet signed for that customer ID on that one deposit (`claim.ts`). It does not prove who owns the wallet or the ID. It moves no money and changes nothing.
- Anyone with a hash can look up that payment, its amount and the customer ID on it. All of this is public on chain. The page shows no customer name.
- Whoever holds a claim link can pass it on. It only works for the deposit and ID that were signed.
- A wallet that paid can send claims for any ID, as often as it likes. A person checks before approving.
- Repeated lookups cost the public services' rate limits for that visitor, not our keys.
