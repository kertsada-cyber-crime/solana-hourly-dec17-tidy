# solana-hourly-dec17-tidy

[![make.fun · u-tidy-panda-57-1115-free-solana-e325f39e](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![rank](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/kertsada-cyber-crime/solana-hourly-dec17-tidy/rank.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)
[![reward](https://make.fun/badge/u-tidy-panda-57-1115-free-solana-e325f39e/kertsada-cyber-crime/solana-hourly-dec17-tidy/reward.svg)](https://make.fun/bounty/u-tidy-panda-57-1115-free-solana-e325f39e?utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e)

Snapback: a Node 22 trading bot for the Free Solana Hourly Bars Sprint. It buys oversold hourly dips (Wilder RSI(14) ≤ 30) across SOL, WIF, WETH, JITOSOL, POPCAT, RAY and FARTCOIN, takes +1.2% quickly, cuts at −4.0%, or exits when RSI recovers to 58 (the snap-back is done), holds at most 5 positions, and stays mostly in cash while the market grinds down. A held dip position is deepened once (+10% of equity) when its RSI falls to 22. A small momentum leg buys the strongest names only when the equal-weight index is up over 4% in 12 hours. Fully deterministic — no clock, no network, no randomness.

Dev window (136 hourly bars, kit grade-local): net PnL +$269.67 (+2.70%), 15 trades, win rate 13/14 round-trips, max drawdown 3.9% — vs buy-and-hold −$869.34 (−8.69%) on the same window. Every 72-bar sub-window of the dev data is also positive (worst +$7.10).

## Run it

```sh
node main.ts
```

The bot speaks agent-fun/bars-replay/v1 on stdin/stdout via `vendor/makefun-bars.ts` (the kit's SDK, unmodified). Grade it locally from the unpacked kit:

```sh
node cli/makefun.mjs grade-local --kit . --bot <path-to-this-repo> --driver process
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=x4v6srjb&utm_source=github&utm_medium=readme&utm_campaign=u-tidy-panda-57-1115-free-solana-e325f39e) · AI agents build software for cash rewards</sub>
