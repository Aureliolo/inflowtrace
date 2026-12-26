# Webhooks

For your own pair, first follow [Your own pair](reference.md#your-own-pair), so that `data/deployments.json` names it. The Worker then needs four secrets: `EVM_PRIVATE_KEY`, `STELLAR_SECRET_KEY`, `WEBHOOK_SECRET` and `WEBHOOK_URLS`. The commands are in [deployment.md](deployment.md#webhooks).

The Worker can tell your own system about these events. It sends a signed `POST` with a JSON body to each endpoint its operator sets. The events are `deposit.credited`, `unmatched_deposit.received`, `unmatched_deposit.refunded`, `unmatched_deposit.credited`, `deposit.released`, which is sent when the admin pays out a payment, and `deposit.approval_recorded`, which is sent while a second approver is still needed. Each has an `id` that is the same on every retry, so drop an id you have seen. The fields of each are in [reference.md](reference.md#webhook-events).

A Worker with a Test mode pair sends its events to your endpoints too, under the same secret. Ignore every event whose `data.treasury` is not your treasury.

```json
{ "id": "deposit.credited:<source domain>:<nonce>", "type": "deposit.credited", "created": 1797333998, "data": { "treasury": "<contract id>", "network": "testnet", "txHash": "<tx hash>", "amount": "1.20", "customerId": "7" } }
```

Every value in `data` is a string. `amount` is decimal USDC. `secondApprovalNeeded` is always `"true"`. `created` is unix seconds. Treat the `id` as opaque.

- Events can arrive in any order. Never let `received` or `credited` overwrite a later state. Compare `created`. Still book a credit that arrives late, once.
- A payout of funds the receiver never recorded, such as a plain transfer, sends no event when it is paid. That deposit looks open.
- A payment to the main treasury named only by its memo is sent as `unmatched_deposit.received`, although the desk matches it.

The header is `Inflowtrace-Signature: t=<unix seconds>,v1=<hex>`. The hex is HMAC-SHA256 of `<t>.<raw body>` under your secret. Verify the raw body before you parse it, and refuse a timestamp more than five minutes old:

```js
import { createHmac, timingSafeEqual } from 'node:crypto';

export function verify(secret, rawBody, header, toleranceSeconds = 300) {
  const parts = Object.fromEntries((header ?? '').split(',').map((part) => part.split('=')));
  if (!/^\d+$/.test(parts.t ?? '') || Math.abs(Date.now() / 1000 - Number(parts.t)) > toleranceSeconds) return false;
  const expected = createHmac('sha256', secret).update(`${parts.t}.${rawBody}`).digest();
  const given = Buffer.from(parts.v1 ?? '', 'hex');
  return given.length === expected.length && timingSafeEqual(given, expected);
}
```

A node server reads the header by its lowercase name, `req.headers['inflowtrace-signature']`.

For TypeScript and Workers, copy `src/webhook/sign.ts`. Its `verifySignature` is async and takes the time now as its fourth argument:

```ts
const valid = await verifySignature(secret, rawBody, header ?? '', Math.floor(Date.now() / 1000));
```

Answer with any 2xx within 5 seconds, before slow work. Any other answer, a redirect or 410 included, is tried again each minute. A Test mode event can be delivered for about 7 days after its payment arrived, and a main treasury event for 6 to 7 hours. Then it is dropped.

After a long pause, such as with no endpoint set, the Worker reads the main treasury on from where it stopped, up to the about 7 days the RPC keeps. What it missed can then be delivered for about 6 more hours. After an outage of over 6 hours, run `npx inflowtrace scan --out scan.json` in your clone and match it to your records by `txHash`. `npx inflowtrace recover scan.json data/customers.json --html scan.html` shows the customers.

To rotate the secret, let your receiver accept the old and the new one first. Then change the Worker's.
To see it with no key, open the Test mode page and its "Webhook deliveries" section. The Worker sends the Test mode treasury's events to its own `/webhook-receiver` route, which verifies the signature and keeps the last ten. The page shows each one and whether its signature was valid.
