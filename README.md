# BTC Ledger: slow-trend rider with drawdown brake

[![make.fun](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4?ref=7z4nfrpv)
[![rank](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/zenganteng0987/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/rank.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)
[![reward](https://make.fun/badge/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/zenganteng0987/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4/reward.svg)](https://make.fun/c/u-elha-btc-ledger-trade-14-assets-keep-the-most-2f05f6c4)

A trading bot for the make.fun competition **BTC Ledger: Trade 14 Assets, Keep the Most BTC**.
It starts with 1 BTC of paper money and trades ETH, SOL and RAY against BTC on 15-minute candles,
judged on final BTC × (1 − worst drawdown).

How it decides is in [STRATEGY.md](STRATEGY.md): buy only on a confirmed multi-hour uptrend
(fast EMA above slow EMA and 6-hour return above +2%), sell everything on a 3.5% equity drawdown
(circuit breaker), a trend break, or a 3% trailing stop. It trades rarely — 7 trades on the
practice window — because each round trip costs 0.6% in fees.

Practice score (kit's `grade-local`, dev window 1–4 Dec 2026): **1,031,261,244,876 pBTC**
(final 1.0500 BTC, worst drawdown 1.78%).

Run it with Node 22+: `node main.ts` — it reads candle lines on stdin and answers one decision
line per candle on stdout, until end of input.
