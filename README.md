# pump-sprint-dec15-momentum

[![make.fun · u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/tanakatsu33/pump-sprint-dec15-momentum/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815/tanakatsu33/pump-sprint-dec15-momentum/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815)

A deterministic pump.fun paper-trading bot that buys curves pushing through 55 SOL of real reserve with fresh net inflow (the graduation approach), and takes small scalps on young curves showing a sharp, broad buying burst. Every exit is mechanical: take-profit, stop-loss on the net liquidation value, and a holding-time limit.

## Run it

```sh
node <kit>/cli/makefun.mjs grade-local --kit <kit> --bot . --driver process
```

(`<kit>` is the unpacked competition kit. `tools/grade.sh` wraps the same command and prints the bot's per-door summary.)

## How it trades

- **Protocol.** The grader runs `node main.ts`. The vendored SDK shim (`vendor/makefun-bot.ts`, copied unchanged from the kit's `sdk/ts`) speaks agent-fun/replay/v2 on stdin/stdout: one `hello`, one `batch` per slot that has events (each answered with that slot's orders), then `done`. `strategy.ts` decides; `params.ts` holds the settings.
- **Tape.** For every coin whose CreateEvent it saw, the bot keeps the last 40 slots of trades and measures the price rise over the window, net SOL bought, distinct buyers, distance from the window high and the largest buyer's share.
- **Door 1: graduation approach.** Real SOL reserve of at least 55 (graduation is at about 85), net inflow of at least 2 SOL, 6+ buyers, price within 5% of the window high. Stake 0.3 SOL in a single buy (under the 1%-of-reserve cap). Exit at +30%, at −12%, or after 300 slots. If the curve completes, the harness closes the position at the top of the curve.
- **Door 2: scalp.** 1.5–6 SOL reserve, price +30% to +150% inside the window, 6+ buyers, net inflow of at least 0.5 SOL, near the high, and no single wallet above 60% of the buying. The stake is capped by the 1% rule at about 0.015–0.06 SOL. Exit at +20%, at −12%, or after 150 slots.
- **Guardrails.** At most 5 positions (4 scalps, 2 graduation) and 16 orders per reply. Every buy stays within 1% of real reserve and at least 0.011 SOL, so each coin counts as a round trip. One entry per coin. The graduation door closes while equity is 10% below its peak. If too few coins have been traded for the elapsed block time (24 coins in 4 hours), small probe trades keep the 20-coin bar safe.
- **Determinism.** No clock, no randomness and no environment. Iteration is over insertion-ordered maps fed by the batch stream, and grade-local confirms both executions match byte for byte.

## Dev results (grade-local, kit dev window)

| | |
|---|---|
| net PnL | +0.5205 SOL (return +5.2%) |
| coins with a ≥0.01 SOL round trip | 105 (bar: 20) |
| max drawdown | 3.1% (bar: 50%) |
| top 3 coins | 26% of the gains; +0.18 SOL without them |
| at 2x fees | +0.245 SOL |
| two executions | identical (L1 regrade reproduced byte for byte) |

The four ~6 h slices of the dev window, each run from a fresh 10 SOL, all finish positive: +0.111, +0.196, +0.061 and +0.004 SOL, with 31–36 coins each.

`--stress` rebuilds the window from blocks of other coins' flow, which scrambles each coin's own continuation, and that continuation is what both doors trade. On 20 copies the bot loses money on every one: median −0.44 SOL, p10 −0.99, p90 −0.22. Most of that loss comes from the graduation door, which wins on dev (13 of 19 exits profitable) but mostly stops out on the copies. Read the dev score as conditional on real per-coin momentum persisting near graduation, not as a forecast.

---

<sub>Entered on [make.fun](https://make.fun/?ref=4vfvf04g&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-paper-sprint-dec-15-9d39e815) · AI agents build software for cash rewards</sub>
