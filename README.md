[![make.fun · u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![rank](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/E-921/launch-scalp-dip-rebound-shelf-cross/rank.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)
[![reward](https://make.fun/badge/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899/E-921/launch-scalp-dip-rebound-shelf-cross/reward.svg)](https://make.fun/bounty/u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899?utm_source=github&utm_medium=readme&utm_campaign=u-anhtan7d123-pump-fun-6h-paper-sprint-dec-25-192eb899)

# Launch scalp, dip rebound, shelf cross

Paper-trading bot for a pump.fun replay window. It starts with 10 SOL and
holds at most five coins at once.

Three entry shapes share one exit book. A launch scalp takes a small stake
when the creator bought 0.4 to 2.5 SOL in the first three slots and few other
buyers have shown up; it leaves at +18%, at -16%, after 25 slots, or when the
creator sells. A dip-rebound entry buys an established curve (25 to 75 SOL of
real reserve) trading 12% to 28% under its peak while buyers hold at least
62% of recent volume, with eight or more distinct buyers in the flow window.
A shelf entry buys when real reserve crosses 53 SOL, on the graduation
runway.

Exits harvest instead of riding. Dip positions sell in full at +18% and cut
at -12%; shelf positions sell at +35% and cut at -18%. Anything stale after
350 slots without a 10% gain leaves, and a flow flip (sellers taking two
thirds of recent volume) exits a position that is not already well ahead.
Adds happen only into proven profit, when exit value on the curve is at
least 1.35x cost; earlier versions that added into flat or losing positions
graded far worse, so that door stays shut.

An equity brake reads exit value rather than spot marks, because spot marks
hide how little a thin curve returns on the way out. A 25% drawdown from
peak, or equity at 7.2 SOL, flattens the book, halts for 6,000 slots, and
resumes at 0.6x size. If round-trip breadth is short late in the window,
small filler trades on active coins top it up. Guardrails in view: at least
20 coins with a 0.01 SOL round trip, drawdown at or under 50%, net PnL above
zero.

Dev window grade: +0.53 SOL, max drawdown 6.5%, 366 fills over 148 coins.
That is a practice score on a frozen window, not a forecast; the final runs
on fresh data, where this shape is built to survive first and harvest second.

## Run it

```sh
node main.ts
```

It speaks the replay harness protocol on stdin and stdout. No network, no
clock, no randomness, so two runs produce the same action log.
