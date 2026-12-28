// Entry (validated).
// Deterministic hourly Solana paper-trading bot (agent-fun/bars-replay/v1).
//
// Strategy (fixed parameters, no randomness, no clock/env reads):
//   - Signal, per symbol, on every hourly bar: 24h momentum = close / close 24 bars ago - 1.
//   - Volatility filter: the stdev of the last 24 hourly log returns must be below
//     1.5x the median of the rolling 24h volatilities over the available history
//     (up to 720 bars = 30 days; with the short replay windows the median uses
//     whatever history the harness has shown, warm-up bars included).
//   - Long only: symbols with positive momentum passing the filter are held
//     equal-weight, fully invested across qualifiers, each capped at 25% of
//     equity (also the harness max_weight cap). Momentum turning non-positive
//     (or the vol filter failing) exits the position to cash.
//   - Stop: if equity falls 6% or more below the UTC day's starting equity,
//     flatten everything and do not trade again that UTC day.
//   - Signals are re-evaluated every 6 bars (the day stop is checked every
//     bar), with a 5%-of-equity no-trade band around each target weight:
//     hourly rebalancing churned ~3x the fees in the dev replay for no gain.
//     Entries/exits always trade. Sells go first and buys wait for the
//     next signal bar so sale proceeds fund them (harness rule).
//
// Orders decided on bar k fill at bar k+1's open (latency_bars = 1).

import { runBars, type BarsState, type OrderInput } from './vendor/makefun-bars.ts';

const MOMENTUM_BARS = 24;
const VOL_BARS = 24;
const VOL_MEDIAN_MAX_BARS = 720; // 30 days of hourly bars
const VOL_FILTER_MULT = 1.5;
const MAX_WEIGHT = 0.25; // single-asset cap, fraction of equity
const DAY_STOP = 0.06; // -6% on the UTC day: flatten and halt for the day
const BAND = 0.05; // no-trade band, fraction of equity
const ACT_EVERY_BARS = 6; // signal re-evaluation cadence (day stop: every bar)
const MAX_SLIPPAGE_BPS = 1000;

/** Close history per symbol as plain numbers (ratios only; scale cancels). */
const closes = new Map<string, number[]>();
let dayKey = -1;
let dayStartEquity = 0;
let haltedDay = -1;

function stdev(xs: number[]): number {
  if (xs.length < 2) return 0;
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const varSum = xs.reduce((a, b) => a + (b - mean) * (b - mean), 0);
  return Math.sqrt(varSum / (xs.length - 1));
}

/** Rolling 24h volatility ending at index `end` (inclusive) of the close series. */
function volAt(series: number[], end: number): number {
  const rets: number[] = [];
  for (let i = end - VOL_BARS + 1; i <= end; i++) {
    rets.push(Math.log(series[i] / series[i - 1]));
  }
  return stdev(rets);
}

function median(xs: number[]): number {
  const sorted = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 24h momentum if the symbol qualifies (positive momentum, calm vol), else null. */
function qualifyingMomentum(symbol: string): number | null {
  const series = closes.get(symbol);
  if (!series || series.length < MOMENTUM_BARS + 1) return null;
  const last = series.length - 1;
  const momentum = series[last] / series[last - MOMENTUM_BARS] - 1;
  if (!(momentum > 0)) return null;
  const volNow = volAt(series, last);
  const vols: number[] = [];
  const firstEnd = Math.max(VOL_BARS, last - VOL_MEDIAN_MAX_BARS + 1);
  for (let end = firstEnd; end <= last; end++) vols.push(volAt(series, end));
  if (vols.length >= 2 && !(volNow < VOL_FILTER_MULT * median(vols))) return null;
  return momentum;
}

function decide(state: BarsState, t: number): OrderInput[] {
  const equity = Number(state.equity);
  const cash = Number(state.cash);
  const minNotional = Number(BigInt(state.hello.fees.min_notional_quote_units));
  if (!(equity > 0)) return [];

  const today = Math.floor(t / 86_400_000);
  if (today !== dayKey) {
    dayKey = today;
    dayStartEquity = equity;
  }

  // Day stop: -6% from the day's starting equity flattens and halts for the day.
  if (haltedDay !== today && dayStartEquity > 0 && equity <= dayStartEquity * (1 - DAY_STOP)) {
    haltedDay = today;
  }
  if (haltedDay === today) {
    return [...state.positions].map(([symbol, p]) => ({
      side: 'sell' as const,
      symbol,
      qty: p.qty,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    }));
  }

  // Target weights: equal across qualifiers, capped at 25% each.
  const ranked = state.hello.symbols
    .map((s) => ({ symbol: s.symbol, momentum: qualifyingMomentum(s.symbol) }))
    .filter((x): x is { symbol: string; momentum: number } => x.momentum !== null)
    .sort((a, b) => b.momentum - a.momentum || (a.symbol < b.symbol ? -1 : 1));
  const targetWeight = ranked.length === 0 ? 0 : Math.min(MAX_WEIGHT, 1 / ranked.length);
  const targets = new Map(ranked.map((x) => [x.symbol, targetWeight * equity]));

  // Sells first: exits (target 0) and trims beyond the band. Buys wait a signal bar.
  const sells: OrderInput[] = [];
  for (const [symbol, p] of state.positions) {
    const value = Number(state.value(symbol, p.qty));
    const target = targets.get(symbol) ?? 0;
    if (value <= 0) continue;
    if (target === 0) {
      sells.push({ side: 'sell', symbol, qty: p.qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
    } else if (value - target > BAND * equity) {
      const excessFrac = (value - target) / value;
      const qty = (p.qty * BigInt(Math.floor(excessFrac * 1_000_000))) / 1_000_000n;
      if (qty > 0n && value - target >= minNotional) {
        sells.push({ side: 'sell', symbol, qty, max_slippage_bps: MAX_SLIPPAGE_BPS });
      }
    }
  }
  if (sells.length > 0) {
    return sells;
  }

  // Buys: top up qualifiers below target by more than the band (entries always),
  // scaled to the cash actually available.
  const wants: { symbol: string; amount: number }[] = [];
  for (const [symbol, target] of targets) {
    if (state.close(symbol) === null) continue;
    const held = state.positions.get(symbol);
    const value = held ? Number(state.value(symbol, held.qty)) : 0;
    const deficit = target - value;
    if (deficit >= minNotional && (value === 0 || deficit > BAND * equity)) {
      wants.push({ symbol, amount: deficit });
    }
  }
  if (wants.length === 0) return [];
  const totalWant = wants.reduce((a, w) => a + w.amount, 0);
  const budget = cash * 0.995; // leave room for fees/rounding
  const scale = totalWant > budget ? budget / totalWant : 1;
  const orders: OrderInput[] = [];
  for (const w of wants) {
    const amount = Math.floor(w.amount * scale);
    if (amount >= minNotional) {
      orders.push({
        side: 'buy',
        symbol: w.symbol,
        notional_quote_units: BigInt(amount),
        max_slippage_bps: MAX_SLIPPAGE_BPS,
      });
    }
  }
  return orders;
}

/** Between signal bars only the day stop is policed. */
function stopOnly(state: BarsState, t: number): OrderInput[] {
  const equity = Number(state.equity);
  const today = Math.floor(t / 86_400_000);
  if (today !== dayKey) {
    dayKey = today;
    dayStartEquity = equity;
  }
  if (dayStartEquity > 0 && equity <= dayStartEquity * (1 - DAY_STOP)) haltedDay = today;
  if (haltedDay !== today) return [];
  return [...state.positions].map(([symbol, p]) => ({
    side: 'sell' as const,
    symbol,
    qty: p.qty,
    max_slippage_bps: MAX_SLIPPAGE_BPS,
  }));
}

await runBars({
  onBatch(state, batch) {
    for (const { symbol } of state.hello.symbols) {
      const series = closes.get(symbol) ?? [];
      const close = state.close(symbol);
      // Carry the last known close across a missing bar so indexes stay hourly.
      series.push(close !== null ? Number(close) : (series[series.length - 1] ?? 0));
      closes.set(symbol, series);
    }
    if (state.warmingUp) return [];
    if (batch.seq % ACT_EVERY_BARS !== 0) return stopOnly(state, batch.t);
    return decide(state, batch.t);
  },
});
