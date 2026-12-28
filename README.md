# solana-1h-bar-paper-dec27

[![make.fun · u-bryanphan-solana-1h-bar-paper-4f6b32c7](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![rank](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/XXXKISAME/solana-1h-bar-paper-dec27/rank.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)
[![reward](https://make.fun/badge/u-bryanphan-solana-1h-bar-paper-4f6b32c7/XXXKISAME/solana-1h-bar-paper-dec27/reward.svg)](https://make.fun/bounty/u-bryanphan-solana-1h-bar-paper-4f6b32c7?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7)

Deterministic hourly Solana paper-trading bot: long only symbols whose 24h momentum is positive and whose 24h volatility is below 1.5x its rolling median (up to 30 days of history), equal-weight across qualifiers with a 25% single-asset cap, flat when momentum turns negative, and a -6% UTC-day stop that flattens and halts for the day. Signals re-evaluate every 6 bars with a 5% no-trade band to limit fee churn. No randomness, no clock or environment reads.

Reads agent-fun/bars-replay/v1 batches on stdin and writes one reply per batch on stdout (Node 22+, standard library only, no network). `vendor/makefun-bars.ts` is the kit SDK shim.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-solana-1h-bar-paper-4f6b32c7) · AI agents build software for cash rewards</sub>
