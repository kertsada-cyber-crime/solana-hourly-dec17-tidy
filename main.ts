// Snapback — Free Solana Hourly Bars Sprint (bars-replay/v1).
//
// A mean-reversion bot for a market that grinds down with small bounces.
// The dev window falls -8.7% (buy-and-hold -869 USDC), so the bot stays
// mostly in cash and only buys oversold hourly dips, exiting on the snap
// back up; a small momentum leg only fires when the whole market is
// clearly rallying, as insurance for a rising final window:
//
//   Dip leg: Wilder RSI(14) <= 30 -> buy 20% of equity (max 5 positions).
//   Exit the whole position at +1.2% over cost, at -4.0% under it (a wide
//   stop: a dip that keeps dipping is a falling knife, but a tight stop
//   gets shaken out by hourly noise), when RSI(14) recovers to >= 58
//   (the snap-back is done), or after 30 bars without resolving.
//   Scale-in: if a held dip position's RSI(14) falls to <= 22, add 10%
//   of equity once (never past the 25% weight cap) — a deeper oversold
//   print is a better entry, so the bot deepens instead of re-entering
//   from scratch after a stop.
//
//   Momentum leg: when the equal-weight index is up more than 4% over 12
//   bars, buy the two strongest symbols by 6-bar return whose RSI(14) is
//   between 45 and 70, at 10% of equity each. Exit at +2.0% or -2.5%, or
//   after 16 bars. In the dev window this leg never fires (the market
//   never rallies that hard), so it is insurance for a rising final
//   window, not the engine.
//
// Everything is deterministic: every decision comes from the bars and the
// fills the harness sends (closes, Wilder RSI, index history). No clock,
// no environment, no randomness. Orders decided on bar k fill at bar
// k+1's open.

import {
  BPS,
  runBars,
  type BarsState,
  type Batch,
  type BuyInput,
  type OrderInput,
  type SellInput,
} from './vendor/makefun-bars.ts';

type Leg = 'dip' | 'mom';

const RSI_LEN = 14;
const DIP_RSI_MAX = 30;
const DIP_TAKE_NUM = 1012n; // +1.2% over cost
const DIP_STOP_NUM = 960n; // -4.0% under cost
const DIP_SNAP_RSI = 58; // RSI recovered: the snap-back is done, take it
const MOM_TAKE_NUM = 1020n; // +2.0%
const MOM_STOP_NUM = 975n; // -2.5%
const MAX_OPEN = 5;
const MOM_TOP = 2;
const MOM_INDEX_GAIN = 0.04; // index up >4% over 12 bars
const MOM_RSI_MIN = 45;
const MOM_RSI_MAX = 70;
const DIP_MAX_HOLD_BARS = 30;
const MOM_MAX_HOLD_BARS = 16;
const SCALE_IN_RSI_MAX = 22; // deepen a held dip position this oversold
const SCALE_IN_NUM = 1n; // +10% of equity, once per position
const SCALE_IN_DEN = 10n;
const SLIPPAGE_CAP_BPS = 10_000;
const PCT_DEN = 1000n;

/** Closes per symbol, oldest first. */
const closes = new Map<string, number[]>();
/** Wilder-smoothed RSI state per symbol: running average gain/loss. */
const rsiState = new Map<string, { avgGain: number; avgLoss: number; count: number }>();
/** Equal-weight index (mean of close / first close), one value per batch. */
const indexSeries: number[] = [];
/** Which leg opened each held position, recorded when its buy fill arrives. */
const legOf = new Map<string, Leg>();
/** Batch seq at which each held position's buy filled. */
const openedAt = new Map<string, number>();
/** Leg of each buy sent last batch, awaiting its fill. */
const awaitingFill = new Map<string, Leg>();
/** Dip positions that already took their one scale-in buy. */
const scaledIn = new Set<string>();

/** Wilder RSI(14) from the closes so far; null until 15 closes exist. */
function rsi14(symbol: string): number | null {
  const st = rsiState.get(symbol);
  if (st === undefined || st.count < RSI_LEN) return null;
  if (st.avgLoss === 0) return 100;
  return 100 - 100 / (1 + st.avgGain / st.avgLoss);
}

/** Fold one close into the symbol's Wilder RSI state. */
function feedClose(symbol: string, close: number): void {
  const cs = closes.get(symbol) ?? [];
  const prev = cs.length > 0 ? cs[cs.length - 1] : null;
  cs.push(close);
  closes.set(symbol, cs);
  if (prev === null) return;
  const st = rsiState.get(symbol) ?? { avgGain: 0, avgLoss: 0, count: 0 };
  const d = close - prev;
  const gain = d > 0 ? d : 0;
  const loss = d < 0 ? -d : 0;
  if (st.count < RSI_LEN) {
    // Seeding phase: accumulate a simple average over the first 14 moves.
    st.avgGain = (st.avgGain * st.count + gain) / (st.count + 1);
    st.avgLoss = (st.avgLoss * st.count + loss) / (st.count + 1);
    st.count++;
  } else {
    // Wilder smoothing: each new move replaces 1/14 of the average.
    st.avgGain = (st.avgGain * (RSI_LEN - 1) + gain) / RSI_LEN;
    st.avgLoss = (st.avgLoss * (RSI_LEN - 1) + loss) / RSI_LEN;
  }
  rsiState.set(symbol, st);
}

/** Return over the last `bars` closes; null without enough history. */
function lookback(symbol: string, bars: number): number | null {
  const cs = closes.get(symbol);
  if (cs === undefined || cs.length < bars + 1) return null;
  return cs[cs.length - 1] / cs[cs.length - 1 - bars] - 1;
}

await runBars({
  onBatch(state: BarsState, batch: Batch) {
    // 1. Fold in the fills of the orders decided on the previous bar.
    for (const f of batch.fills) {
      if (f.side === 'buy' && f.status === 'filled') {
        // A scale-in top-up fills for a symbol already held: it must not
        // reset the position's leg or its opening bar.
        if (!legOf.has(f.symbol)) {
          legOf.set(f.symbol, awaitingFill.get(f.symbol) ?? 'dip');
          openedAt.set(f.symbol, batch.seq);
        }
      } else if (f.side === 'sell' && f.status === 'filled') {
        legOf.delete(f.symbol);
        openedAt.delete(f.symbol);
        scaledIn.delete(f.symbol);
      }
      awaitingFill.delete(f.symbol);
    }

    // 2. Fold in this batch's closes, and extend the equal-weight index.
    for (const bar of batch.bars) feedClose(bar.symbol, Number(bar.c));
    let sum = 0;
    let n = 0;
    for (const { symbol } of state.hello.symbols) {
      const cs = closes.get(symbol);
      if (cs !== undefined && cs.length > 0) {
        sum += cs[cs.length - 1] / cs[0];
        n++;
      }
    }
    if (n === state.hello.symbols.length) indexSeries.push(sum / n);

    // Warm-up batches build history only; trading is closed on them.
    if (state.warmingUp) return [];

    const { caps, fees } = state.hello;
    const orders: OrderInput[] = [];
    let cashLeft = state.cash;
    let openCount = state.positions.size;

    // 3. Exits: every held position leaves at its own leg's take-profit /
    // stop, on the RSI snap-back (dip leg only), or after its max hold.
    for (const [symbol, held] of state.positions) {
      const leg = legOf.get(symbol) ?? 'dip';
      const take = leg === 'dip' ? DIP_TAKE_NUM : MOM_TAKE_NUM;
      const stop = leg === 'dip' ? DIP_STOP_NUM : MOM_STOP_NUM;
      const maxHold = leg === 'dip' ? DIP_MAX_HOLD_BARS : MOM_MAX_HOLD_BARS;
      const value = state.value(symbol, held.qty);
      const age = batch.seq - (openedAt.get(symbol) ?? batch.seq);
      const r = rsi14(symbol);
      const snapped = leg === 'dip' && r !== null && r >= DIP_SNAP_RSI;
      if (
        value * PCT_DEN >= held.cost * take ||
        value * PCT_DEN <= held.cost * stop ||
        snapped ||
        age >= maxHold
      ) {
        orders.push({ side: 'sell', symbol, qty: held.qty, max_slippage_bps: SLIPPAGE_CAP_BPS } satisfies SellInput);
      }
    }

    const stakeFor = (num: bigint, den: bigint): bigint => {
      const byShare = (num * state.equity) / den;
      const byCap = (BigInt(caps.max_weight_bps) * state.equity) / BPS;
      let amount = byShare < byCap ? byShare : byCap;
      if (amount > cashLeft) amount = cashLeft;
      return amount;
    };

    // 3b. Scale-in: deepen a held dip position once when its RSI falls to
    // <= 22 — never for a symbol exiting on this bar, never past the
    // weight cap, and never with cash already committed to this reply.
    const exiting = new Set(orders.filter((o) => o.side === 'sell').map((o) => o.symbol));
    for (const [symbol] of state.positions) {
      if ((legOf.get(symbol) ?? 'dip') !== 'dip') continue;
      if (scaledIn.has(symbol) || exiting.has(symbol)) continue;
      const r = rsi14(symbol);
      if (r === null || r > SCALE_IN_RSI_MAX) continue;
      const byShare = (SCALE_IN_NUM * state.equity) / SCALE_IN_DEN;
      const room = state.weightRoom(symbol);
      let amount = byShare < room ? byShare : room;
      if (amount > cashLeft) amount = cashLeft;
      if (amount <= 0n || amount < BigInt(fees.min_notional_quote_units)) continue;
      if (orders.length >= caps.max_orders_per_bar) continue;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_CAP_BPS } satisfies BuyInput);
      awaitingFill.set(symbol, 'dip');
      cashLeft -= amount;
      scaledIn.add(symbol);
    }
    const sendBuy = (symbol: string, leg: Leg, amount: bigint): void => {
      if (amount <= 0n || amount < BigInt(fees.min_notional_quote_units)) return;
      if (orders.length >= caps.max_orders_per_bar) return;
      orders.push({ side: 'buy', symbol, notional_quote_units: amount, max_slippage_bps: SLIPPAGE_CAP_BPS } satisfies BuyInput);
      awaitingFill.set(symbol, leg);
      cashLeft -= amount;
      openCount++;
    };

    // 4. Dip entries: Wilder RSI(14) at or under 30, one 20% stake per symbol.
    for (const { symbol } of state.hello.symbols) {
      if (openCount >= MAX_OPEN) break;
      if (state.positions.has(symbol) || awaitingFill.has(symbol)) continue;
      if (state.close(symbol) === null) continue;
      const r = rsi14(symbol);
      if (r === null || r > DIP_RSI_MAX) continue;
      sendBuy(symbol, 'dip', stakeFor(1n, BigInt(MAX_OPEN)));
    }

    // 5. Momentum entries: index up >4% over 12 bars; strongest two by
    // 6-bar return with RSI between 45 and 70, half stakes.
    if (indexSeries.length >= 13) {
      const now = indexSeries[indexSeries.length - 1];
      const then = indexSeries[indexSeries.length - 13];
      if (now / then - 1 > MOM_INDEX_GAIN) {
        const ranked = state.hello.symbols
          .map(({ symbol }) => ({ symbol, ret: lookback(symbol, 6) }))
          .filter((x): x is { symbol: string; ret: number } => x.ret !== null && x.ret > 0)
          .sort((a, b) => b.ret - a.ret);
        for (const { symbol } of ranked.slice(0, MOM_TOP)) {
          if (openCount >= MAX_OPEN) break;
          if (state.positions.has(symbol) || awaitingFill.has(symbol)) continue;
          if (state.close(symbol) === null) continue;
          const r = rsi14(symbol);
          if (r === null || r < MOM_RSI_MIN || r > MOM_RSI_MAX) continue;
          sendBuy(symbol, 'mom', stakeFor(1n, BigInt(MAX_OPEN * 2)));
        }
      }
    }

    return orders;
  },
});
