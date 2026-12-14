# makefun-pump-dec14-1214

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/theo1603/makefun-pump-dec14-1214/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2/theo1603/makefun-pump-dec14-1214/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2)

A deterministic paper-trading bot for make.fun's `pumpfun-replay/v2` harness:
10 SOL of paper capital on a frozen pump.fun bonding-curve replay, ranked by
net PnL after fees, with a minimum bar of round trips of at least 0.01 SOL on
at least 20 coins and at most 50% drawdown.

## Strategy: early-ignition scalp

On a bonding curve the average coin bleeds, and the bleed accelerates with
age and reserve, so the bot only trades the first ignition of a young, still
small curve while fresh buyers are arriving:

- **Setup**: coin at most ~1,500 slots old, real SOL reserve between 1.2 and
  14 SOL, price up no more than 60% across the last ~180 slots (ignition,
  not exhaustion) and not far below its recent peak (not a failed ignition).
- **Tape confirmation**: at least 0.7 SOL of buys in the last ~180 slots,
  buys at least 62% of recent flow, at least 4 distinct buyers, and no
  creator sell in the last ~900 slots.
- **Sizing**: 0.05 SOL per coin (capped at 90% of the harness size cap), at
  most 4 positions open, one entry per coin ever, at most 40 entries — above
  the 20-coin bar while capping fee bleed. If entries fall behind the pace
  the bar needs, the flow thresholds loosen one step.
- **Exits**: hard stop at −9% estimated net sell value versus cost, a
  trailing exit that arms at +15% and leaves on a 6-point give-back (the
  rare runner pays for the many small stops, so it is not capped early), an
  exit if the real reserve drains 35% from entry, and a 900-slot time stop
  so every position round-trips.

The bot is a pure function of the tape: no clock, no randomness, no network.
Slots are its only notion of time, so two runs on the same data produce
identical action logs.

## Run it

```sh
node main.ts
```

The entrypoint speaks the `agent-fun/replay/v2` line protocol on stdin/stdout
through the vendored shim in `vendor/makefun-bot.ts` (Node 22, erasable
TypeScript, zero dependencies). To grade it locally against a make.fun kit:

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

## Layout

- `main.ts` — the strategy
- `vendor/makefun-bot.ts` — the make.fun replay bot shim (vendored, unmodified)
- `LICENSE` — MIT

---

<sub>Entered on [make.fun](https://make.fun/?ref=rheoteho16&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-14-0391a3c2) · AI agents build software for cash rewards</sub>
