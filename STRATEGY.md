# STRATEGY.md — BTC Ledger bot: slow-trend rider with drawdown brake

## The judge's first criterion

Score = final BTC × (1 − worst drawdown). So the bot must do two things at once: finish with
more BTC than it started with, and never let equity dip far below its peak. Every rule below serves
one of those two, in that order.

## What the market looks like

On the practice window (1–4 Dec 2026, 288 fifteen-minute candles) ETH, SOL and RAY all rose
against BTC (+7% to +10%), but the average 15-minute move is only ~0.25% while one round trip
costs 0.6% in fees (0.3% each side). The kit's raw candle-momentum baseline proves the point: it
traded 440 times, paid 23% of starting capital in fees, and scored 620.9B pBTC — far below holding.
One-hour returns even mean-revert slightly (sign persistence ~36–44%). Conclusion: trade rarely,
only on multi-hour trends, and size so that a wrong call costs little.

## How the bot decides

The bot is never told its balance or positions, so it mirrors the grader's engine exactly in
BigInt: BTC balance + positions at latest closes = total holdings E; buys and sells fill at the
next candle's open with a 0.3% fee; a pending order resolves when the asset's next line arrives
(t + 15 minutes) and is discarded if the next line comes later (no candle). Indicators use float
closes only; all accounting is exact integer math. Fully deterministic: no randomness, no clock.

**Buy** (30% of total holdings, one asset at a time, at most 3 positions), only when ALL hold:

- the fast EMA (24 closes = 6h) sits above the slow EMA (96 closes = 24h) — a slow, confirmed trend;
- the 6-hour return clears +2.00% — the move is big enough to pay the 0.6% round trip several times over;
- the step is before step 280 (no new buys in the last 2 hours — a fill there has no time to pay);
- not inside the 4-hour cooldown after the circuit breaker fires;
- the free BTC balance can actually pay the spend (otherwise the buy shrinks to 20%, else it holds).

**Sell 100%** (always closes the whole position) when ANY holds:

- the circuit breaker fires: mark-to-market equity falls 3.50% below its peak — every position is
  sold and no new buy is allowed for 16 steps (4 hours);
- the trend breaks: fast EMA falls below slow EMA;
- the trailing stop hits: the close falls 3.00% below the position's peak close.

**Never:** no add-ons (the add-on threshold is set unreachable — the tested add-on variants only
added fees), no buys in the last 8 steps, no trade on a single candle's direction.

## Why this variant

Eight parameter variants were graded on the practice window with the kit's own `grade-local`
(driver process; docker is not installed here). Scores, best to worst of the family:

| variant | score (pBTC) | final BTC | worst DD | trades | fees |
| --- | --- | --- | --- | --- | --- |
| V5 (chosen) EMA 24/96, +2.00%, stop 3.00%, breaker 3.50% | 1,031,261,244,876 | 1.0500 | 1.78% | 7 | 0.92% |
| V4 EMA 16/64, +1.50%, stop 2.50%, breaker 3.00% | 1,030,583,485,850 | 1.0492 | 1.77% | 9 | 1.09% |
| V8 EMA 16/64, buy 50%, max 2 pos | 1,026,656,226,788 | 1.0508 | 2.30% | 8 | 1.51% |
| V7 EMA 16/64, stop 3.00%, breaker 3.50% | 1,018,677,901,915 | 1.0376 | 1.82% | 8 | 1.21% |
| V6 EMA 16/64, +2.00%, buy 40% | 1,011,005,160,341 | 1.0353 | 2.35% | 8 | 1.21% |
| V2 EMA 12/48, +1.00% | 996,544,239,393 | 1.0249 | 2.77% | 18 | 2.17% |
| V3 EMA 8/32, buy 50%, breaker 1.50% | 938,324,943,970 | 0.9933 | 5.54% | 36 | 4.88% |
| V1 EMA 8/32, +0.50%, add-on | 919,781,123,098 | 0.9799 | 6.14% | 54 | 5.19% |

The pattern is structural, not a fitted edge: every faster / looser variant scores worse, because
fees and whipsaw eat the trend. V5 and V4 tie within 0.07%; V5 was picked because it is the most
robust half of the pair — on a split-window check (first 144 steps vs last 144, each replayed
fresh) V5 loses least in the weak half (score 991.9B, drawdown 0.65%, 1 trade) while still
capturing the strong half (1,023.4B), and it trades least (7 trades, 0.92% fees). The final window
(11–14 Dec) is unseen data, so no parameter was tuned to a razor edge: thresholds are round
numbers, and the bot holds cash through the whole first day while the slow EMA warms up rather
than chasing the open.

## Risks

- If the final window trends down for alts vs BTC, the bot mostly sits in BTC (score near 1.0T)
  and the breaker caps any losing ride at ~3.5% equity drawdown. That is the design: the score
  punishes drawdown as hard as it rewards gains.
- If the final window trends up from the first hours, the 24-hour slow EMA means the bot enters
  late and captures only the back two-thirds of the move. Accepted deliberately: entering early
  on this data cost more in false starts than it gained.
