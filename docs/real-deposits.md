# Whose was it: tested on real deposits

A pooled account names its customers by memo. When a deposit arrives with no memo, `inflowtrace memos` reads what the same sender paid that account before, from the public ledger.

| Answer | When |
| --- | --- |
| Likely owner | Four or more earlier deposits, all with one memo |
| Possible owner | One to three earlier deposits, all with one memo. A person confirms |
| Shared sender | Earlier deposits used more than one memo. No owner is named |
| Unknown sender | No earlier deposit seen |

## What was tested

Real deposits with a memo show whether the answer is right, because the memo is known. The command hides it, asks for the owner and compares.

- 76 exchange, wallet and custodian accounts on Stellar mainnet, the ones in [the market count](market.md#how-often-it-happens-on-mainnet).
- Every deposit of at least 1 XLM or 1 USDC with a text or id memo from 20 to 22 December 2026 (UTC): 10,152 in total.
- The history is the same sender's earlier deposits from 16 December on, never later ones.
- The bar of four was chosen on 16 to 19 December and measured on 20 to 22 December.

## Repeat it

From a fresh clone, run `npm ci`, then one line for each account in the table:

```sh
npx inflowtrace memos <address> --from 2026-12-16 --to 2026-12-23 --check-from 2026-12-20
```

The command needs no key and only reads. It asks Horizon about one request a second. Most accounts take seconds, and the largest Binance account takes about 20 minutes.

## Results

A likely owner was right 661 times out of 669. These answers came from 100 distinct senders. A possible owner was right 422 times out of 570.

| Exchange | Account | Checked | Likely right | Likely wrong | Possible right | Possible wrong | Shared sender | Unknown sender |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Binance | `GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6` | 7,627 | 187 | 2 | 188 | 25 | 6,870 | 355 |
| Kraken | `GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM` | 618 | 158 | 1 | 32 | 5 | 362 | 60 |
| Changelly | `GBQYTZQHIHEP4GAACBCDM4X7OGMHULRUMX5B7L5WANGVXISDWJTUPM25` | 289 | 0 | 1 | 0 | 47 | 73 | 168 |
| MEXC | `GCDBX7GTQWJFTAJCJUGV4KXJZE6Q527YRLW75GYDJ2ODSVBOXCS4W7VS` | 274 | 39 | 0 | 28 | 6 | 151 | 50 |
| GateIO | `GBC6NRTTQLRCABQHIR5J4R4YDJWFWRAO4ZRQIM2SVI5GSIZ2HZ42RINW` | 249 | 79 | 1 | 30 | 9 | 94 | 36 |
| ChangeHero | `GCMUIH5THNEHBN6D26HVBCDWGYSX3D42D2CCTERNJLMRFFR2YI7H3IXJ` | 212 | 22 | 0 | 2 | 29 | 37 | 122 |
| Coinbase | `GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37` | 157 | 3 | 1 | 30 | 5 | 69 | 49 |
| Bitstamp | `GDBK3AHPQ7AO2U7JYEBFGJ2PBDVVFANHH4NQANDX6Q4GZ266WZ3IOIXN` | 84 | 33 | 0 | 12 | 1 | 34 | 4 |
| IndoDax | `GC4KAS6W2YCGJGLP633A6F6AKTCV4WSLMTMIQRSEQE5QRRVKSX7THV6S` | 79 | 1 | 1 | 34 | 1 | 15 | 27 |
| Kraken | `GAQZU7Y7GB3E4XOA3ZXEZDOTIEIWQRYOAIVJ6STY2YTUQAGZL3GYJCXG` | 65 | 61 | 0 | 3 | 0 | 0 | 1 |
| Bitpanda | `GABRNO3RCFT5VS3JZ5K6A5PBVI47BKKNO6SH3XFQQHIPCW5AWIU3F4SL` | 60 | 0 | 0 | 8 | 2 | 26 | 24 |
| Coinbase | `GBOYDKMW7MKSXV3UAPTEWVF3IX2EIJ4YOCEH6MOO5XTYOJKIH73YESVB` | 41 | 9 | 0 | 6 | 1 | 16 | 9 |
| Coinbase | `GB5CLRWUCBQ6DFK2LR5ZMWJ7QCVEB3XKMPTQUYCDIYB4DRZJBEW6M26D` | 40 | 0 | 0 | 7 | 3 | 13 | 17 |
| Coinbase | `GCFN6RGQLZXK4XTIL524EXXAFHTAQMNEEI5P5VBWDME5JEXPNSVTIH3V` | 37 | 0 | 0 | 6 | 1 | 16 | 14 |
| Coinbase | `GDS2WFLIJID6BDM64FGUD7MNOVZUEWHJ5VJPO2GQ32KOZCYIYIRIQTG6` | 37 | 2 | 0 | 5 | 1 | 10 | 19 |
| Coinbase | `GCVLELPP5ZIDS6B4VFVZDNUEIGAYSRH3QHFJUO75XSCK3RSBY5FEXJ5N` | 36 | 1 | 0 | 8 | 0 | 12 | 15 |
| Bitfinex | `GAWPTHY6233GRWZZ7JXDMVXDUDCVQVVQ2SXCSTG3R3CNP5LQPDAHNBKL` | 35 | 28 | 0 | 0 | 1 | 2 | 4 |
| Coinbase | `GC23BCI644P66PPNRGRMKFFVQZZXE3CSCGMFIYFV5OW4WCPM2XICKWQZ` | 30 | 5 | 0 | 6 | 1 | 8 | 10 |
| Coinbase | `GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC` | 29 | 0 | 0 | 3 | 0 | 9 | 17 |
| Coinbase | `GCR5X5Z7ETS4DLGPMBD6BGCBO5QZIL2O3CLKLGE6NEH5L55FDZFFLXFD` | 27 | 0 | 0 | 5 | 3 | 10 | 9 |
| Coinbase | `GC5PFAXPL3BYIRHLMUFD3E353DINA6A52DXJIXLKQEVO2GA7WFWGWCFS` | 25 | 4 | 0 | 3 | 0 | 11 | 7 |
| Coinbase | `GCIL6JNOVODHIZGZBYKWSRDRYUVXWF5ZEVMISJQQJBQRMF5FAH6YOD7U` | 25 | 1 | 1 | 2 | 0 | 4 | 17 |
| SideShift | `GAL2IMMFZQD2MDT4GOMTPFIB6HQSVNY7PZRWELUMJYJTH7JLLZWG2QBH` | 23 | 0 | 0 | 0 | 5 | 2 | 16 |
| NDAX | `GALKEUDKJYXIAWPB2W4L6CP44ZRZR5KD2IQOUIXIO6U2FFTUL4MNTDVK` | 17 | 15 | 0 | 0 | 0 | 0 | 2 |
| RippleFox | `GCLDH6L6FBLTD3H3B23D6TIFVVTFBLZMNBC3ZOI6FGI5GPQROL4FOXIN` | 14 | 12 | 0 | 1 | 0 | 0 | 1 |
| Bitstamp | `GA3NTBDIKQVDDM6ZDKJLGXJFESWJ636AGRIW34RH5WL24LUMX3YASKX2` | 4 | 1 | 0 | 2 | 0 | 0 | 1 |
| KuCoin | `GAJ4BSGJE6UQHZAZ5U5IUOABPDCYPKPS3RFS2NVNGFGFXGVQDLBQJW2P` | 2 | 0 | 0 | 1 | 0 | 0 | 1 |
| CEX.IO | `GB3RMPTL47E4ULVANHBNCXSXM2ZA5JFY5ISDRERPCXNJUDEO73QFZUNK` | 2 | 0 | 0 | 0 | 1 | 1 | 0 |
| Upbit | `GCZLCMUM4Q4H324CTT3753P6656CYR4KPLHYFPGYPGE6JVHONGLNRDI5` | 2 | 0 | 0 | 0 | 1 | 0 | 1 |
| 47 accounts that named no owner | | 12 | 0 | 0 | 0 | 0 | 7 | 5 |
| **Total** | | **10,152** | **661** | **8** | **422** | **148** | **7,852** | **1,061** |

Two simple rules on the same 10,152 deposits:

| Rule | Right | Wrong | No answer |
| --- | ---: | ---: | ---: |
| The sender's last memo | 1,675 | 7,416 | 1,061 |
| Refund everything | 0 | 10,152 | 0 |

Refunding is never right here, because every one of these deposits had an owner.

## The deposits that had no memo

[missing-memo-week.csv](missing-memo-week.csv) lists 114 deposits from 16 to 22 December that arrived with no memo. The same command, without `--check-from`, answers for them:

| Likely owner | Possible owner | Shared sender | Unknown sender |
| ---: | ---: | ---: | ---: |
| 6 | 10 | 63 | 35 |

```sh
npx inflowtrace memos <address> --from 2026-12-16 --to 2026-12-23
```

For these exchanges the command also lists 8 more deposits that the file leaves out. Seven carry an empty text memo, which names nobody, and one was sent by one listed account to another. For all of these deposits nobody outside the exchange knows the owner, so the answers cannot be checked.

## What this does not show

- An owner is named for only a small share of deposits. A likely owner covers 669 of 10,152.
- Most deposits come from senders that pay for many accounts, such as another exchange. The command names nobody for them.
- The same senders repeat, so the likely answers are not 669 independent trials.
- The memo is what the sender wrote. It is not proof of who owns the money.
- A deposit that lost its memo may differ from one that has it, so the rates above may not carry over.
- The test looks back at most seven days. The list reads up to 1,000 of the sender's earlier payments, however old, and that longer history was not measured.
- It is one week in December 2026.
