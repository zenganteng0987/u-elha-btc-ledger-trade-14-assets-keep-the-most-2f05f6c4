// BTC Ledger bot: slow-trend rider with drawdown brake.
//
// Idea, from the judge's first criterion (score = final BTC x (1 - worst drawdown)):
//   - Ride multi-hour trends in ETH/SOL/RAY quoted in BTC: buy only when the fast EMA sits above the slow EMA
//     AND the 6-hour return clears a threshold, so one-candle noise (mean |15m move| ~0.25%, below the 0.3% fee)
//     never triggers a trade. A round trip costs 0.6% in fees, so a trade must chase a move worth several times that.
//   - Keep the drawdown shallow: a per-position trailing stop, and a portfolio circuit breaker that sells
//     everything when mark-to-market equity falls a fixed percent below its peak, then cools off before re-entering.
//   - Trade rarely and size modestly: each buy is a fixed percent of total holdings, capped by the BTC actually
//     free, so a rejected order (insufficient BTC) never happens on the bot's own books.
//
// Ledger: the bot is never told its balance or positions, so it mirrors the grader's engine exactly (BigInt, no
// float anywhere in the accounting): buys fill at the next candle's open with a 0.3% fee, sells the same, total
// holdings E = BTC balance + positions at latest closes. Pending orders resolve when the asset's next line arrives
// (t == pending.t + 15 minutes); a later line means the order was rejected (no candle) and nothing changed.
//
// Protocol (agent-fun/btc-ledger/v1): one JSON candle line in on stdin, exactly one decision line out on stdout,
// read until end of input, then exit. Fully deterministic: no randomness, no clock, no network.
const STEP_MS = 15 * 60_000;
const PBTC_PER_BTC = 1_000_000_000_000n;
const START_PBTC = PBTC_PER_BTC;
const QTY_PER_UNIT = 1_000_000_000_000n;
const FEE_NUM = 9970n;
const FEE_DEN = 10_000n;
const HOLD = { action: 'hold' } as const;

// --- Strategy parameters (chosen variant; see STRATEGY.md) ---
const P_EMA_FAST = 24; // fast EMA length, in closes (6 hours)
const P_EMA_SLOW = 96; // slow EMA length, in closes (24 hours)
const P_BUY_RET_BP = 200; // 6h return must clear +2.00% to buy
const P_ADD_RET_BP = 999999; // add-on disabled: threshold no 6h return can clear
const P_BUY_PCT = 30; // first buy, percent of total holdings
const P_ADD_PCT = 20; // add-on buy, percent of total holdings (unused while disabled)
const P_MAX_POSITIONS = 3; // most assets held at once
const P_STOP_BP = 300; // trailing stop: 3.00% below the position's peak close
const P_BREAKER_BP = 350; // circuit breaker: 3.50% equity drawdown sells everything
const P_COOLDOWN_STEPS = 16; // no new buys for 16 steps (4 hours) after the breaker fires
const P_BUY_STOP_STEP = 280; // no new buys in the last 8 steps (fills would have no time to pay)

const afterFee = (x: bigint): bigint => (x * FEE_NUM) / FEE_DEN;
const valueOf = (qty: bigint, price: bigint): bigint => (qty * price) / QTY_PER_UNIT;

interface Pending {
  side: 'buy' | 'sell';
  amount: bigint; // buy: spend in pBTC; sell: quantity in 1e-12 units
  t: number;
}

interface AssetState {
  closes: number[]; // closes in BTC per unit (float, indicators only)
  emaFast: number;
  emaSlow: number;
  qty: bigint;
  latestClose: bigint;
  pending: Pending | null;
  peak: number; // highest close seen while holding
  adds: number;
}

const assets = new Map<string, AssetState>();
let btc = START_PBTC;
let pendingBuySpend = 0n; // spend of buys waiting to fill, across all assets
let step = -1;
let lastT = -1;
let equityPeak = START_PBTC;
let cooldownUntil = -1;

function stateFor(asset: string): AssetState {
  let st = assets.get(asset);
  if (st === undefined) {
    st = { closes: [], emaFast: 0, emaSlow: 0, qty: 0n, latestClose: 0n, pending: null, peak: 0, adds: 0 };
    assets.set(asset, st);
  }
  return st;
}

/** Total holdings E: BTC balance plus every position at its latest close, no fee (the engine's equity). */
function equity(): bigint {
  let e = btc;
  for (const st of assets.values()) if (st.qty > 0n) e += valueOf(st.qty, st.latestClose);
  return e;
}

function positionsHeld(): number {
  let n = 0;
  for (const st of assets.values()) if (st.qty > 0n || (st.pending !== null && st.pending.side === 'buy')) n++;
  return n;
}

async function* stdinLines(): AsyncGenerator<string> {
  let rest: Buffer = Buffer.alloc(0);
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    rest = rest.length === 0 ? chunk : Buffer.concat([rest, chunk]);
    for (let nl = rest.indexOf(0x0a); nl !== -1; nl = rest.indexOf(0x0a)) {
      yield rest.subarray(0, nl).toString('utf8');
      rest = rest.subarray(nl + 1);
    }
  }
  if (rest.length > 0) yield rest.toString('utf8');
}

function decide(line: string): object {
  let c: { asset?: unknown; t?: unknown; open?: unknown; close?: unknown };
  try {
    c = JSON.parse(line);
  } catch {
    return HOLD;
  }
  if (c === null || typeof c !== 'object') return HOLD;
  const { asset, t, open, close } = c;
  if (
    typeof asset !== 'string' ||
    !Number.isSafeInteger(t) ||
    typeof open !== 'string' ||
    typeof close !== 'string' ||
    !/^[0-9]{1,20}$/.test(open) ||
    !/^[0-9]{1,20}$/.test(close)
  ) {
    return HOLD;
  }
  const st = stateFor(asset as string);
  const tt = t as number;
  if (tt !== lastT) {
    lastT = tt;
    step++;
  }
  const o = BigInt(open);
  const k = BigInt(close);
  const closeFloat = Number(k) / 1e12;

  // Resolve the order decided on this asset's previous line: it filled at this candle's open when this is the
  // very next step; a later line means it was rejected and nothing changed.
  if (st.pending !== null) {
    const p = st.pending;
    st.pending = null;
    if (tt === p.t + STEP_MS) {
      if (p.side === 'buy') {
        pendingBuySpend -= p.amount;
        const q = (afterFee(p.amount) * QTY_PER_UNIT) / o;
        if (q > 0n) {
          btc -= p.amount;
          st.qty += q;
          // The position's peak starts at the fill price (this candle's open), not its close.
          st.peak = Math.max(Number(o) / 1e12, closeFloat);
          st.adds = 0;
        }
      } else {
        const gross = valueOf(p.amount, o);
        btc += afterFee(gross);
        st.qty -= p.amount;
        if (st.qty === 0n) st.peak = 0;
      }
    } else if (tt > p.t + STEP_MS) {
      if (p.side === 'buy') pendingBuySpend -= p.amount;
    }
  }

  st.latestClose = k;
  st.closes.push(closeFloat);
  if (st.closes.length === 1) {
    st.emaFast = closeFloat;
    st.emaSlow = closeFloat;
  } else {
    st.emaFast += (closeFloat - st.emaFast) * (2 / (P_EMA_FAST + 1));
    st.emaSlow += (closeFloat - st.emaSlow) * (2 / (P_EMA_SLOW + 1));
  }
  if (st.qty > 0n && closeFloat > st.peak) st.peak = closeFloat;

  const e = equity();
  if (e > equityPeak) equityPeak = e;

  const n = st.closes.length;
  const ret24 = n >= 25 ? st.closes[n - 1] / st.closes[n - 25] - 1 : 0;
  const trendUp = n >= P_EMA_SLOW && st.emaFast > st.emaSlow;
  const trendDown = n >= P_EMA_SLOW && st.emaFast < st.emaSlow;
  const freeBtc = btc - pendingBuySpend;

  // Circuit breaker: equity below peak by P_BREAKER_BP sells every position and cools off.
  let breaker = false;
  if (e * 10_000n < equityPeak * BigInt(10_000 - P_BREAKER_BP * 100)) {
    let invested = false;
    for (const s of assets.values()) if (s.qty > 0n) invested = true;
    if (invested) {
      breaker = true;
      if (step >= cooldownUntil) cooldownUntil = step + P_COOLDOWN_STEPS;
    }
  }

  // Sells: breaker first, then trend break, then trailing stop. A sell of 100% always closes the position.
  if (st.qty > 0n && st.pending === null) {
    if (breaker || trendDown || (st.peak > 0 && closeFloat < st.peak * (1 - P_STOP_BP / 10_000))) {
      st.pending = { side: 'sell', amount: st.qty, t: tt };
      return { action: 'sell', pct: 100 };
    }
  }

  // Buys: only in an uptrend, only before the late window, never during cooldown, never beyond the position cap,
  // and only what the free BTC balance can actually pay for.
  if (st.qty === 0n && st.pending === null && trendUp && step < P_BUY_STOP_STEP && step >= cooldownUntil) {
    if (ret24 * 10_000 > P_BUY_RET_BP && positionsHeld() < P_MAX_POSITIONS) {
      let pct = P_BUY_PCT;
      let spend = (e * BigInt(pct)) / 100n;
      if (spend > freeBtc) {
        pct = 20;
        spend = (e * 20n) / 100n;
      }
      if (spend <= freeBtc && spend > 0n) {
        pendingBuySpend += spend;
        st.pending = { side: 'buy', amount: spend, t: tt };
        return { action: 'buy', pct };
      }
    }
  }

  // One add-on while the trend strengthens.
  if (st.qty > 0n && st.pending === null && st.adds === 0 && trendUp && step < P_BUY_STOP_STEP && step >= cooldownUntil) {
    if (ret24 * 10_000 > P_ADD_RET_BP) {
      const spend = (e * BigInt(P_ADD_PCT)) / 100n;
      if (spend <= freeBtc && spend > 0n) {
        pendingBuySpend += spend;
        st.pending = { side: 'buy', amount: spend, t: tt };
        st.adds = 1;
        return { action: 'buy', pct: P_ADD_PCT };
      }
    }
  }

  return HOLD;
}

for await (const line of stdinLines()) {
  if (!process.stdout.write(`${JSON.stringify(decide(line))}\n`)) {
    await new Promise<void>((resolve) => process.stdout.once('drain', resolve));
  }
}
