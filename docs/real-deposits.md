# Whose was it: tested on real deposits

A pooled account names its customers by memo. When a deposit arrives with no memo, `inflowtrace memos` reads what the same sender paid that account before, from the public ledger.

| Answer | When |
| --- | --- |
| Likely owner | Four or more earlier deposit transactions, all with one memo, and the sender's history read in full |
| Possible owner | All with one memo, but only one to three of them, or the sender's history was cut off. A person confirms |
| Shared sender | Earlier deposits used more than one memo. No owner is named |
| Unknown sender | No earlier deposit with a memo seen |
| No owner named | All with one memo, on an account that gives every order a new memo. See below |

One exception: some accounts give every order a new memo. When the account has at least 30 deposit transactions with a memo and under 10% of them reuse one, no possible owner is named on fewer than four earlier deposit transactions. The list counts the whole period it read for this. The check with the memo hidden counts earlier deposits only.

The desk's Missing memos page answers the same way for the last 7 days, with one difference. It reads the account's week, at most its newest 4,000 payments, so a later deposit from the same sender with another memo turns a likely or possible owner into a shared sender. A later deposit never names an owner. Two memos from one sender anywhere in that week also make it a shared sender. One read stops asking about new senders after about 200 requests, and at once when Horizon says it is busy. The deposits left over show as not checked.

## What was tested

Real deposits with a memo show whether the answer is right, because the memo is known. The command hides it, asks for the owner and compares.

- 76 exchange, wallet and custodian accounts on Stellar mainnet, the ones in [the market count](market.md#how-often-it-happens-on-mainnet).
- Every deposit of at least 1 XLM or 1 USDC with a text or id memo from 20 to 22 December 2026 (UTC): 10,148 in total.
- The history is the same sender's earlier deposits from 16 December on, never later ones and never from the deposit's own transaction.
- The check reads only the week, never the sender's full history. In it, likely owner means four or more earlier deposits in the week, all with one memo.
- An account's payments to itself are left out.
- We saw the whole week when we set the bar of four, and we added the new-memo exception after seeing these results. So this is not a blind test. Without the exception, a possible owner was right 422 times out of 570.
- Payments between listed accounts are in the test, although the market count leaves them out.

## Repeat it

From a fresh clone, run `npm ci`, then the command below. Name all 76 accounts on the one line to get the total:

```sh
npx inflowtrace memos <address> --from 2026-12-16 --to 2026-12-23 --check-from 2026-12-20
```

The command needs no key and only reads. It asks Horizon about one request a second. Each run takes at least about half a minute, since it first finds the ledger at `--to`. The largest Binance account took about 3 minutes.

## Results

A likely owner was right 657 times out of 665. These answers came from 100 distinct senders. A possible owner was right 422 times out of 518.

115 of the 665 likely answers are for payments from one listed account to another: 113 right and 2 wrong. Without all payments between listed accounts, 9,762 deposits remain. There a likely owner was right 544 times out of 550, and a possible owner 402 times out of 496.

| Exchange | Account | Checked | Likely right | Likely wrong | Possible right | Possible wrong | Shared sender | Unknown sender | No owner named |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Binance | `GABFQIK63R2NETJM7T673EAMZN4RJLLGP3OFUEJU5SZVTGWUKULZJNL6` | 7,627 | 187 | 2 | 188 | 25 | 6,870 | 355 | 0 |
| Kraken | `GA5XIGA5C7QTPTWXQHY6MCJRMTRZDOSHR6EFIBNDQTCQHG262N4GGKTM` | 618 | 158 | 1 | 32 | 5 | 362 | 60 | 0 |
| Changelly | `GBQYTZQHIHEP4GAACBCDM4X7OGMHULRUMX5B7L5WANGVXISDWJTUPM25` | 289 | 0 | 1 | 0 | 0 | 73 | 168 | 47 |
| MEXC | `GCDBX7GTQWJFTAJCJUGV4KXJZE6Q527YRLW75GYDJ2ODSVBOXCS4W7VS` | 274 | 39 | 0 | 28 | 6 | 151 | 50 | 0 |
| GateIO | `GBC6NRTTQLRCABQHIR5J4R4YDJWFWRAO4ZRQIM2SVI5GSIZ2HZ42RINW` | 249 | 79 | 1 | 30 | 9 | 94 | 36 | 0 |
| ChangeHero | `GCMUIH5THNEHBN6D26HVBCDWGYSX3D42D2CCTERNJLMRFFR2YI7H3IXJ` | 212 | 22 | 0 | 2 | 29 | 37 | 122 | 0 |
| Coinbase | `GDQP2KPQGKIHYJGXNUIYOMHARUARCA7DJT5FO2FFOOKY3B2WSQHG4W37` | 157 | 3 | 1 | 30 | 5 | 69 | 49 | 0 |
| Bitstamp | `GDBK3AHPQ7AO2U7JYEBFGJ2PBDVVFANHH4NQANDX6Q4GZ266WZ3IOIXN` | 80 | 29 | 0 | 12 | 1 | 34 | 4 | 0 |
| IndoDax | `GC4KAS6W2YCGJGLP633A6F6AKTCV4WSLMTMIQRSEQE5QRRVKSX7THV6S` | 79 | 1 | 1 | 34 | 1 | 15 | 27 | 0 |
| Kraken | `GAQZU7Y7GB3E4XOA3ZXEZDOTIEIWQRYOAIVJ6STY2YTUQAGZL3GYJCXG` | 65 | 61 | 0 | 3 | 0 | 0 | 1 | 0 |
| Bitpanda | `GABRNO3RCFT5VS3JZ5K6A5PBVI47BKKNO6SH3XFQQHIPCW5AWIU3F4SL` | 60 | 0 | 0 | 8 | 2 | 26 | 24 | 0 |
| Coinbase | `GBOYDKMW7MKSXV3UAPTEWVF3IX2EIJ4YOCEH6MOO5XTYOJKIH73YESVB` | 41 | 9 | 0 | 6 | 1 | 16 | 9 | 0 |
| Coinbase | `GB5CLRWUCBQ6DFK2LR5ZMWJ7QCVEB3XKMPTQUYCDIYB4DRZJBEW6M26D` | 40 | 0 | 0 | 7 | 3 | 13 | 17 | 0 |
| Coinbase | `GCFN6RGQLZXK4XTIL524EXXAFHTAQMNEEI5P5VBWDME5JEXPNSVTIH3V` | 37 | 0 | 0 | 6 | 1 | 16 | 14 | 0 |
| Coinbase | `GDS2WFLIJID6BDM64FGUD7MNOVZUEWHJ5VJPO2GQ32KOZCYIYIRIQTG6` | 37 | 2 | 0 | 5 | 1 | 10 | 19 | 0 |
| Coinbase | `GCVLELPP5ZIDS6B4VFVZDNUEIGAYSRH3QHFJUO75XSCK3RSBY5FEXJ5N` | 36 | 1 | 0 | 8 | 0 | 12 | 15 | 0 |
| Bitfinex | `GAWPTHY6233GRWZZ7JXDMVXDUDCVQVVQ2SXCSTG3R3CNP5LQPDAHNBKL` | 35 | 28 | 0 | 0 | 1 | 2 | 4 | 0 |
| Coinbase | `GC23BCI644P66PPNRGRMKFFVQZZXE3CSCGMFIYFV5OW4WCPM2XICKWQZ` | 30 | 5 | 0 | 6 | 1 | 8 | 10 | 0 |
| Coinbase | `GCVEON7LARMBNCCJCYLXO4FNFENL6R74NWCC2V6YZN5Z6L5W4GUZDMWC` | 29 | 0 | 0 | 3 | 0 | 9 | 17 | 0 |
| Coinbase | `GCR5X5Z7ETS4DLGPMBD6BGCBO5QZIL2O3CLKLGE6NEH5L55FDZFFLXFD` | 27 | 0 | 0 | 5 | 3 | 10 | 9 | 0 |
| Coinbase | `GC5PFAXPL3BYIRHLMUFD3E353DINA6A52DXJIXLKQEVO2GA7WFWGWCFS` | 25 | 4 | 0 | 3 | 0 | 11 | 7 | 0 |
| Coinbase | `GCIL6JNOVODHIZGZBYKWSRDRYUVXWF5ZEVMISJQQJBQRMF5FAH6YOD7U` | 25 | 1 | 1 | 2 | 0 | 4 | 17 | 0 |
| SideShift | `GAL2IMMFZQD2MDT4GOMTPFIB6HQSVNY7PZRWELUMJYJTH7JLLZWG2QBH` | 23 | 0 | 0 | 0 | 0 | 2 | 16 | 5 |
| NDAX | `GALKEUDKJYXIAWPB2W4L6CP44ZRZR5KD2IQOUIXIO6U2FFTUL4MNTDVK` | 17 | 15 | 0 | 0 | 0 | 0 | 2 | 0 |
| RippleFox | `GCLDH6L6FBLTD3H3B23D6TIFVVTFBLZMNBC3ZOI6FGI5GPQROL4FOXIN` | 14 | 12 | 0 | 1 | 0 | 0 | 1 | 0 |
| Bitstamp | `GA3NTBDIKQVDDM6ZDKJLGXJFESWJ636AGRIW34RH5WL24LUMX3YASKX2` | 4 | 1 | 0 | 2 | 0 | 0 | 1 | 0 |
| KuCoin | `GAJ4BSGJE6UQHZAZ5U5IUOABPDCYPKPS3RFS2NVNGFGFXGVQDLBQJW2P` | 2 | 0 | 0 | 1 | 0 | 0 | 1 | 0 |
| CEX.IO | `GB3RMPTL47E4ULVANHBNCXSXM2ZA5JFY5ISDRERPCXNJUDEO73QFZUNK` | 2 | 0 | 0 | 0 | 1 | 1 | 0 | 0 |
| Upbit | `GCZLCMUM4Q4H324CTT3753P6656CYR4KPLHYFPGYPGE6JVHONGLNRDI5` | 2 | 0 | 0 | 0 | 1 | 0 | 1 | 0 |
| 47 accounts that named no owner | | 12 | 0 | 0 | 0 | 0 | 7 | 5 | 0 |
| **Total** | | **10,148** | **657** | **8** | **422** | **96** | **7,852** | **1,061** | **52** |

Two simple rules on the same 10,148 deposits:

| Rule | Right | Wrong | No answer |
| --- | ---: | ---: | ---: |
| The sender's last memo | 1,671 | 7,416 | 1,061 |
| Refund everything | 0 | 10,148 | 0 |

Refunding is never right here, because every one of these deposits had an owner.

The 47 accounts in one row of the table, for repeating the total:

```text
GA6SXIZIKLJHCZI2KEOBEUUOFMM4JUPPM2UTWX6STAWT25JWIEUFIMFF GACIQZ6GM22K2TH7BABPTLSTA7E2DG42OP676HBYJDWVGSOF6NZE4MQY GAF4V5RJCSEKLNVPXZHF2ARSRYETAI7R72CLFVDU4DQBRVDQTE35ISXE GAHK7EEG2WWHVKDNT4CEQFZGKF2LGDSW2IVM4S5DP42RBW3K6BTODB4A GAN5X2FUP2PCQITFAZE2CB5PBTGVZKVJLUDVTRRRV7PTZYQWYD4CRP65 GARAR5QR7WRL24MQMSO4INWV7C5SE4EE2YVXTLD6ORONYFHSUAGZYSLN GAZPKFKAB77OLKE7EGEQK6I4ZGBJXSYCWMG654KLOWRX3KEK7MLZPYED GB2ES2N326MZK4EGJBKN3ZARCQ5RTFQSAWIJAAKFVIIIJSCC35TXIMLB GB67TJFJO3GUA432EJ4JTODHFYSBTM44P4XQCDOFTXJNNPV2UKUJYVBF GB6YPGW5JFMMP2QB2USQ33EUWTXVL4ZT5ITUNCY3YKVWOJPP57CANOF3 GBBALM76B5OUPOZCMFCNT5PVIFV3WTUYX3VVGC7FMN4ZPQLGCG2C4X3D GBCAZ6C5UP5G5DVIMYJCFL3OCSM5KJPN6GQJCB45EBWCNPMQX2CZL5YC GBF6SZEZ4AJY7BCBUV3ZYJ3Q27YMO4NJU6IZQP7ODY47MPVFWCO24SNW GBGII2C7M4TOEC2MVAZYG3TRFM3ATCCEWANSN4Q3AHEX3NRKXJCVZDEV GBGVRE5DH6HGNYNLWQITKRQYGR4PWQEH6MOE5ELPY3I4XJPTZ7CVT4YW GBI7IEDTM6EDNURWNLBCU27MVP45OVJE7LRD4PFS67NHTTRKDZQGFLKN GBJNV2MQA7M5GNBRDFW46JLXIN7ZLYVVM4UW4CWDZO4KZKXIXCRYHMH2 GBOFQCVZF2DSFLJPJMKH7CIECCN7TYVAT2CSD73IVEBJJQU2VW6JNFHT GBPJ35BBTUOXNSGUTB6TQQZWUA7EFZS55KY7Y5Z75TVTN7SPNJKXMPYI GBS2RTBGEWBT7DJOH7CTA4PDVLIPONCPCIILJPPESWSHDIV4NFZJHRP3 GBUTD5DNV43JBJP7AA657H2CYPUCAAFBXCKX7QE4XXGYIYFZZX2EKKVF GBVOL67TMUQBGL4TZYNMY3ZQ5WGQYFPFD5VJRWXR72VA33VFNL225PL5 GBW64JT24G4M2FTXVDKJOEQDSBLULXALEYY6VPEJIEN4NTFGMW35BPP5 GBXIR6NGU5ZTE6V4WQO3GRNGVDR65Y5BMRUT3KVLJINGQ4TUFV3E3SPA GBZLHGDYMSVF4X6DYAGKLIQX3F64W3MXNDVGHKQPR226TCJ5QJ2ZQKVA GC2IIDXF2DSZCF4A5Y2QIMK6P3S5QOMLHBIKDPY3WQCP25P7QI7ATIC5 GC7YNBWTTLCMAODL2KRBGVN6PIHH25GVUYTSIOSC744TZOG53VFNQ247 GCF7F72LNF3ODSJIIWPJWEVWX33VT2SVZSUQ5NMDKDLK3N2NFCUAUHPT GCFFCV3WBRVRFJM7EEIZRK2IQHLIMBIAADYUZ62J264FGETCUJKCL3RK GCGMJ63NTBSQKW7OEQ3J2RZH6PYXSTEUK4TVE35IPXLB7XWNI2PUDCY6 GCO2IP3MJNUOKS4PUDI4C7LGGMQDJGXG3COYX3WSB4HHNAHKYV5YL3VC GCVYSILA2SAIXHKO5L4UH742PUZGRHC2QU6NCLHNHCFRXIFEO24LWUZK GCXDR4QZ4OTVX6433DPTXELCSEWQ4E5BIPVRRJMUR6M3NT4JCVIDALZO GD33QBHRPHI5APFSUVMHJN7SVZK5DCMS4EOXO3TC2NBZ3HA7JXCT75Z3 GD4J347D3NT267QWCMJDZKJPEQFO2VENLZV6NUHFJQIDVMHGPWYRZ2BC GD5NP74FP22VVRVPUFWONJVXTMK64R4Y6EEJZYW6JNKDTPK4TR6HR6OT GDBIXGZ3EKI3M4DBM65ADLHVNYIOG7JXGOHW5DHUZQAXPORY3QNO2PNY GDCDYZ42EOC4UBLKLOA6ZR5OSXL5WHLWAJLXJ7O646FQ5EMUG6IIAECE GDCFG6RLFDYP2GGJ3DYWIFYC4I4ODX4LDW3VMAI3BOEDL5AV2KFZHFZK GDFI6NFZR6QXPEX7RRVSIWBQHROGR4JYFT4ZJISKAFUPQQF33DRDR7C5 GDJF3HLA53SLZ47BV6M2RHO5EBWT44RAYDPAOI6ENIDI4F44LODJSGX5 GDLE7PMXCPKNALUQP6VLZTDUD2O5SJJ4GKKYXUME6KWHCPEAVGIWY6G6 GDLJS5SWQQOCB2B2HFCZIMRSAHLPJS427AG2UBOSUMG6TOCBOE5ZTMA5 GDODU4ADATBOFTOK2BMAZI6UCW5EFU3IZTHLRNHYO7KX52XELROM3G4F GDP34WXZRCSHVUDQLGKJKOBMS5LOQPHCIADZU5POEF3IICZ7XNQJ65Y6 GDQQ56KG2RSSL6H4CNSZM4BCUDOWS2PM5DWROR6K7RGPHVUQDILUXD6T GDSKFYNMZWTB3V5AN26CEAQ27643Q3KB4X6MY4UTO2LIIDFND4SPQZYU
```

## With more history

The same deposits, with each sender's history from 25 November:

```sh
npx inflowtrace memos <address> --from 2026-11-25 --to 2026-12-23 --check-from 2026-12-20
```

A likely owner was right 807 times out of 809. These answers came from 201 distinct senders. A possible owner was right 363 times out of 437. The other 8,902 had no owner named: 8,119 from a shared sender, 735 from an unknown sender and 48 on an account that gives every order a new memo.

This is not a blind test either. The deposits are the same ones we had seen when we set the bar of four. Only the history before 16 December was new.

## The deposits that had no memo

[missing-memo-week.csv](missing-memo-week.csv) lists 114 deposits from 16 to 22 December that arrived with no memo. The same command, without `--check-from`, answers for them:

| Likely owner | Possible owner | Shared sender | Unknown sender |
| ---: | ---: | ---: | ---: |
| 4 | 10 | 66 | 34 |

```sh
npx inflowtrace memos <address> --from 2026-12-16 --to 2026-12-23
```

The command reads the account's own deposits from `--from` on and up to 1,000 earlier payments of each sender. Horizon keeps about 13 months, so an older sender's history counts as cut off. For 77 of the 114 the read did not reach the sender's first payment, and the answer says so.

For these exchanges the command also lists 8 more deposits that the file leaves out. Seven carry an empty text memo, which names nobody, and one was sent by one listed account to another. For all of these deposits nobody outside the exchange knows the owner, so the answers cannot be checked.

## What this does not show

- An owner is named for only a small share of deposits. A likely owner covers 665 of 10,148.
- Most deposits come from senders that pay for many accounts, such as another exchange. The command names nobody when it has seen more than one memo. When a history was cut off it may have seen only one, so it answers possible owner at most.
- The same senders repeat, so the likely answers are not 665 independent trials.
- The memo is what the sender wrote. It is not proof of who owns the money.
- A deposit that lost its memo may differ from one that has it, so the rates above may not carry over.
- The table looks back at most seven days, and the longer run 28. The list also reads the sender's own history, as far back as Horizon keeps it, and that was not measured.
- It is one week in December 2026.
