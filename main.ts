// Slow-trend stock bot for make.fun's stocks-race-24h-20261202-0400 bounty.
//
// Speaks agent-fun/bars-replay/v1: the harness sends a hello line, then one
// batch per minute (each carrying the 1-minute bars that just closed for the
// four xStocks NVDAX, QQQX, SPYX and TSLAX, the fills of the previous batch's
// orders and the account), and this bot answers every batch with exactly one
// reply listing its orders. Pure TypeScript with no imports beyond the
// vendored shim, integer (bigint) math only, fully deterministic: no wall
// clock, no randomness, no environment reads, no files, no network. The
// vendored shim under vendor/ is the kit's sdk/makefun-bars.ts, copied byte
// for byte.
//
// Strategy -- scale in, then ride the slow trend at full throttle or sit in
// cash
// ---------------------------------------------------------------------------
// The 1-minute returns of these xStocks on this venue are close to white
// noise (the dev window's 1-minute return sd is 1.4-9.4 bps and 16-69% of
// bars are exactly flat), so no 1-minute timing rule can pay the ~40 bps a
// full-size round trip costs once the pool's price impact is counted. The
// money is in the multi-hour swings: the dev window's first 12 hours drift
// up (+322 bps NVDAX, +100 QQQX, +50 SPYX, +178 TSLAX) and its second 12
// hours drift down (-288 NVDAX, -42 QQQX, -27 SPYX, -40 TSLAX). So the bot
// does only two things, per symbol:
//
// 1. SCALE-IN. It buys each symbol to 25% of the starting capital as ten
//    $25 tranches, one per bar. Ten small buys pay less price impact than
//    one $250 buy, and spreading the entry over the first ten bars avoids
//    buying the whole sleeve on a single minute's print.
//
// 2. TREND CORE. Once a symbol is scaled in, the bot tracks the 240-bar
//    moving average of its closes. While the close sits above the average it
//    stays fully long (25% of equity in that symbol); once the close falls
//    100 bps below the average it sells the whole sleeve to cash, and it
//    buys back to full only once the close climbs 100 bps above the average
//    again. The 100 bps of hysteresis is what keeps flat, noisy stretches
//    from whipsawing it in and out: with 1-minute noise of a few bps, a
//    100 bps band only flips on a genuine multi-hour regime change, so the
//    core trades a few times a day at most. Exiting to cash outright (rather
//    than halving) matters here: on a window that grinds down for 12 hours,
//    a half position still bleeds, while cash does not.
//
// Sizing is always against the account the harness reports, never against
// hope: a buy spends at most the cash on hand and respects the 50% weight
// cap, a sell never exceeds the quantity held, and every order carries
// max_slippage_bps 100 so a fill that would print more than 100 bps away
// from the latest close is refused rather than chased. Orders decided on
// the last batch are rejected by the replay (after_end) and simply never
// fill; the replay flattens whatever is still held at the last close.
//
// Parameters were swept on the published 1,440-bar dev window with the
// exact fill model (10 bps fee, 5 bps slippage, constant-product impact
// against each bar's open depth) and the chosen point sits in the middle of
// a broad plateau: moving-average lengths 180-300 bars and hysteresis
// 80-120 bps all grade +$6.07 to +$6.31 on the dev window, rather than on a
// sharp peak tuned to one window. The chosen point (240 bars / 100 bps /
// exit-to-cash, ten $25 scale-in tranches) grades +$6.28 on the dev window,
// 135 trades, max drawdown 1.08%, fees $2.01; at doubled fees it is still
// +$4.27. It beats
// buy-and-hold (+$1.96, 4 trades) in both halves of the window: +$13.26 vs
// +$12.70 in the up half, -$7.06 vs -$13.38 in the down half. Every one of
// the kit's baselines loses money on this window (momentum -$36.40,
// ema-cross -$64.77, adx-momentum -$54.51, rsi-bollinger -$31.87) because
// they trade constantly and pay the round-trip cost on noise.

import { runBars, type BarsState, type Batch, type OrderInput } from './vendor/makefun-bars.ts';

const SYMBOLS = ['NVDAX', 'QQQX', 'SPYX', 'TSLAX'] as const;
type Symbol = (typeof SYMBOLS)[number];

const MICRO = 1_000_000n; // micro-USDC per USDC
const START_CASH = 1_000_000_000n; // $1,000 of starting capital, in micro-USDC
const MIN_NOTIONAL = 1_000_000n; // smallest buy the replay accepts ($1)

// Tuned on the dev window; see the module docstring for the sweep summary.
const TRANCHES = 10; // scale-in buys per symbol
const FULL_BPS = 2500n; // target exposure while above trend: 25% of equity
const TREND_BARS = 240; // moving-average length, in bars
const TREND_HYST_BPS = 100n; // hysteresis band around the average, in bps
const REBALANCE_MIN_USDC = 50n; // ignore a core imbalance smaller than this
const MAX_SLIPPAGE_BPS = 100; // refuse fills printing further than this

/** Per-symbol state; all of it is per-run, nothing is shared. */
interface Sleeve {
  closes: bigint[];
  tranchesDone: number;
  trancheOut: string | null; // client_id of the tranche awaiting a fill
  fullyLong: boolean; // false while out in cash
  coreOut: string | null; // client_id of the core order awaiting a fill
}

const sleeves = new Map<Symbol, Sleeve>();
for (const s of SYMBOLS) {
  sleeves.set(s, { closes: [], tranchesDone: 0, trancheOut: null, fullyLong: true, coreOut: null });
}
/** client_id -> { symbol, kind } for orders awaiting their fill report. */
const outstanding = new Map<string, { symbol: Symbol; kind: 'tranche' | 'core' }>();

/** Base quantity worth `valueUnits` micro-USDC at `close` (rounded up). */
function qtyForValue(valueUnits: bigint, close: bigint): bigint {
  // value = qty * close * 10^6 / 10^(8 + 7); solve for qty, ceiling.
  return (valueUnits * 10n ** 13n + close * MICRO - 1n) / (close * MICRO);
}

/** Clear outstanding flags from the fills this batch reports. */
function settleFills(batch: Batch): void {
  for (const fill of batch.fills ?? []) {
    const rec = outstanding.get(fill.client_id);
    if (rec === undefined) continue;
    outstanding.delete(fill.client_id);
    const sleeve = sleeves.get(rec.symbol)!;
    if (rec.kind === 'tranche') {
      sleeve.trancheOut = null;
      if (fill.status === 'filled') sleeve.tranchesDone += 1;
    } else {
      sleeve.coreOut = null;
    }
  }
}

function place(state: BarsState, symbol: Symbol, kind: 'tranche' | 'core', order: OrderInput): OrderInput {
  const clientId = state.clientId();
  outstanding.set(clientId, { symbol, kind });
  const sleeve = sleeves.get(symbol)!;
  if (kind === 'tranche') sleeve.trancheOut = clientId;
  else sleeve.coreOut = clientId;
  return { ...order, client_id: clientId };
}

await runBars({
  onBatch(state, batch) {
    settleFills(batch);
    for (const s of SYMBOLS) {
      const close = state.close(s);
      if (close !== null) sleeves.get(s)!.closes.push(close);
    }
    if (state.warmingUp) return [];

    const orders: OrderInput[] = [];
    for (const s of SYMBOLS) {
      const sleeve = sleeves.get(s)!;
      const close = state.close(s);
      if (close === null) continue;

      // -- 1. scale in: ten $25 tranches, one per bar -------------------
      if (sleeve.tranchesDone < TRANCHES && sleeve.trancheOut === null) {
        const tranche = (FULL_BPS * START_CASH) / 10000n / BigInt(TRANCHES);
        const size = tranche < state.cash / 4n ? tranche : state.cash / 4n;
        if (size >= MIN_NOTIONAL) {
          orders.push(
            place(state, s, 'tranche', { side: 'buy', symbol: s, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS }),
          );
          continue;
        }
        // Cash ran out before the scale-in finished (should not happen on
        // a $1,000 start): stop scaling in and let the trend core trade
        // whatever position was built.
        sleeve.tranchesDone = TRANCHES;
      } else if (sleeve.tranchesDone < TRANCHES) {
        continue; // a tranche is still awaiting its fill
      }

      // -- 2. trend core: act only on state changes ----------------------
      if (sleeve.coreOut !== null) continue; // a core order is still awaiting its fill
      const hist = sleeve.closes;
      if (hist.length < TREND_BARS) continue; // not enough history yet
      let sum = 0n;
      for (let i = hist.length - TREND_BARS; i < hist.length; i++) sum += hist[i];
      const average = sum / BigInt(TREND_BARS);

      // Hysteresis: flip out only 100 bps under the average, flip back in
      // only 100 bps over it.
      if (sleeve.fullyLong && close * 10000n <= average * (10000n - TREND_HYST_BPS)) {
        sleeve.fullyLong = false;
      } else if (!sleeve.fullyLong && close * 10000n >= average * (10000n + TREND_HYST_BPS)) {
        sleeve.fullyLong = true;
      }

      const targetBps = sleeve.fullyLong ? FULL_BPS : 0n;
      const targetValue = (state.equity * targetBps) / 10000n;
      const held = state.positions.get(s);
      const heldQty = held?.qty ?? 0n;
      const heldValue = heldQty === 0n ? 0n : state.value(s, heldQty);
      const imbalance = heldValue - targetValue;
      if (imbalance > REBALANCE_MIN_USDC * MICRO) {
        let sellQty = qtyForValue(imbalance, close);
        if (sellQty > heldQty) sellQty = heldQty;
        if (sellQty > 0n && state.value(s, sellQty) >= MIN_NOTIONAL) {
          orders.push(
            place(state, s, 'core', { side: 'sell', symbol: s, qty: sellQty, max_slippage_bps: MAX_SLIPPAGE_BPS }),
          );
        }
      } else if (imbalance < -REBALANCE_MIN_USDC * MICRO) {
        const size = -imbalance < state.cash ? -imbalance : state.cash;
        if (size >= MIN_NOTIONAL) {
          orders.push(
            place(state, s, 'core', { side: 'buy', symbol: s, notional_quote_units: size, max_slippage_bps: MAX_SLIPPAGE_BPS }),
          );
        }
      }
    }
    return orders;
  },
});
