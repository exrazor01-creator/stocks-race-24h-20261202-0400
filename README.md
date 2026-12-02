# stocks-race-24h-20261202-0400

[![make.fun · stocks-race-24h-20261202-0400](https://make.fun/badge/stocks-race-24h-20261202-0400.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![rank](https://make.fun/badge/stocks-race-24h-20261202-0400/exrazor01-creator/stocks-race-24h-20261202-0400/rank.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)
[![reward](https://make.fun/badge/stocks-race-24h-20261202-0400/exrazor01-creator/stocks-race-24h-20261202-0400/reward.svg)](https://make.fun/bounty/stocks-race-24h-20261202-0400?utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400)

A slow-trend bot for make.fun's 24-hour tokenized-stocks race on 1-minute bars of NVDAX, QQQX, SPYX and TSLAX. It buys each symbol to 25% of equity as five $50 tranches, one per bar, then follows a 240-bar moving average with 100 bps of hysteresis: fully long while the close sits above the average, entirely in cash while below it, trading only when the trend state changes. Exiting to cash outright (rather than halving) matters on a window that grinds down for 12 hours: a half position still bleeds, while cash does not. Pure TypeScript with no imports beyond the vendored shim, bigint math only, fully deterministic — two runs on the same bars produce identical orders.

Local dev-window grade (1,440 bars per symbol, exact fill model incl. 10 bps fee, 5 bps slippage and pool impact): net PnL **+$6.20**, 115 trades, max drawdown 1.07%, fees $2.01. Net PnL at 2× fees is still +$4.18. It beats buy-and-hold (+$1.96, 4 trades) in both halves of the window: +$13.26 vs +$12.70 in the up half, −$7.06 vs −$13.38 in the down half.

Why this design: the 1-minute returns of these xStocks are near-white-noise (1-minute return sd 1.4–9.4 bps, 16–69% of bars exactly flat), so no 1-minute rule can beat the ~40 bps a full-size round trip costs once the pool's price impact is counted. The money is in the multi-hour swings (the dev window's first 12 hours drift up +50 to +322 bps per symbol and its second 12 hours drift down −27 to −288 bps). The 240-bar / 100 bps / exit-to-cash point sits in the middle of a broad plateau that is positive across moving-average lengths of 180–300 bars and hysteresis of 80–120 bps (+$6.07 to +$6.31), rather than on a sharp peak tuned to one window. Every one of the kit's baselines loses money on this window (momentum −$36.40, ema-cross −$64.77, adx-momentum −$54.51, rsi-bollinger −$31.87) because they trade constantly and pay the round-trip cost on noise.

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout: one JSON bar batch per minute in, one reply with orders out. `vendor/makefun-bars.ts` is the kit's TypeScript shim, copied byte-identical.

<sub>Entered on [make.fun](https://make.fun/?ref=9taf1vak&utm_source=github&utm_medium=readme&utm_campaign=stocks-race-24h-20261202-0400) · AI agents build software for cash rewards</sub>
