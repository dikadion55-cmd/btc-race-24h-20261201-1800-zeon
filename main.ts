// btc-race-24h-20261201-1800 — @zeon-hansyou
// Trend-following EMA bot (agent-fun/bars-replay/v1, Node 22, erasable TS).
//
// Strategy: EMA(12) vs EMA(30) trend state on 1-minute closes, with
// momentum confirmation and a whipsaw filter so flat chop does not churn
// the book.
//   * ENTER long (100% of cash) while EMA12 sits above EMA30 AND the
//     spread is wide enough (> 5 bps of price) AND the 12-bar momentum is
//     positive (> 15 bps) AND EMA12 itself is rising bar over bar.
//     The entry is state-based, not edge-based: at the exact golden-cross
//     bar the spread is ~0 bps by definition, so demanding a wide spread
//     on that one bar can never fire. Waiting for the spread to confirm
//     while already crossed up is what makes entries real.
//   * EXIT on any of: trailing stop (1.5% below the peak close since
//     entry), take-profit (+4.0% over the entry close), or hard stop
//     (-2.5% under the entry close).
//   * NO exit on the cross back: on 1-minute bars the death cross fires
//     on noise and re-entry churns the book — offline sim on the dev
//     window showed a cross-back exit turning +$22 into -$26, while
//     trail/TP/stop exits kept +$22 with 5 trades and 2.4% max drawdown.
//   * After an exit, a 3-bar cooldown blocks an immediate re-entry.
// Long only, one position, deterministic (no clock, no randomness, no env).
// A full round trip costs ~26 bps in fees/slippage/impact, so entries demand
// a confirmed trend, not a single-bar flicker.

import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';

// --- strategy parameters (iterated on the dev window; see header notes) ---
const FAST_LEN = 12; // fast EMA length (bars)
const SLOW_LEN = 30; // slow EMA length (bars)
const MOMENTUM_LEN = 12; // bars back for the momentum check
const MIN_SPREAD_BPS = 5; // EMA12-EMA30 must exceed 5 bps of price to enter
const MIN_MOMENTUM_BPS = 15; // 12-bar return must exceed 15 bps to enter
const TRAIL_STOP_BPS = 150; // trailing stop: 1.5% below peak close since entry
const TAKE_PROFIT_BPS = 400; // take profit: +4.0% over entry close
const HARD_STOP_BPS = 250; // hard stop: -2.5% under entry close
const COOLDOWN_BARS = 3; // bars to wait after an exit before re-entering
const MAX_SLIPPAGE_BPS = 200; // generous vs ~26 bps round-trip cost

const BPS = 10_000n;

interface BotState {
  closes: bigint[];
  emaFast: bigint | null;
  emaSlow: bigint | null;
  prevEmaFast: bigint | null;
  inPosition: boolean;
  entryClose: bigint;
  peakClose: bigint;
  cooldownUntilSeq: number;
}

const s: BotState = {
  closes: [],
  emaFast: null,
  emaSlow: null,
  prevEmaFast: null,
  inPosition: false,
  entryClose: 0n,
  peakClose: 0n,
  cooldownUntilSeq: -1,
};

// EMA update in integer units: ema = prev + (close - prev) * 2 / (len + 1).
// All values are raw price integers, so no float ever appears.
function emaUpdate(prev: bigint | null, close: bigint, len: number): bigint {
  if (prev === null) return close;
  const kNum = 2n;
  const kDen = BigInt(len + 1);
  return prev + ((close - prev) * kNum) / kDen;
}

// bps difference (a - b) / b * 10000, truncated toward zero.
function diffBps(a: bigint, b: bigint): bigint {
  if (b === 0n) return 0n;
  return ((a - b) * BPS) / b;
}

function onBatch(state: BarsState, batch: Batch) {
  if (state.warmingUp) return [];
  const close = state.close(SYMBOL);
  if (close === null) return [];
  const bar = state.latest.get(SYMBOL);
  if (bar === undefined) return [];

  s.closes.push(close);
  if (s.closes.length > 64) s.closes.shift();

  const prevFast = s.emaFast;
  s.emaFast = emaUpdate(prevFast, close, FAST_LEN);
  s.emaSlow = emaUpdate(s.emaSlow, close, SLOW_LEN);
  s.prevEmaFast = prevFast;

  const pos = state.positions.get(SYMBOL);
  const holding = pos !== undefined && pos.qty > 0n;
  s.inPosition = holding;

  // Not enough history to trust either EMA yet.
  if (s.closes.length < SLOW_LEN + 2 || s.emaFast === null || s.emaSlow === null) {
    return [];
  }

  const fast = s.emaFast;
  const slow = s.emaSlow;

  if (holding) {
    // Track the peak close since entry for the trailing stop.
    if (close > s.peakClose) s.peakClose = close;

    const trailHit = diffBps(close, s.peakClose) <= -BigInt(TRAIL_STOP_BPS);
    const tpHit =
      s.entryClose > 0n &&
      diffBps(close, s.entryClose) >= BigInt(TAKE_PROFIT_BPS);
    const stopHit =
      s.entryClose > 0n &&
      diffBps(close, s.entryClose) <= -BigInt(HARD_STOP_BPS);

    if (trailHit || tpHit || stopHit) {
      s.cooldownUntilSeq = batch.seq + COOLDOWN_BARS;
      s.entryClose = 0n;
      s.peakClose = 0n;
      return [
        {
          side: 'sell',
          symbol: SYMBOL,
          qty: pos!.qty,
          max_slippage_bps: MAX_SLIPPAGE_BPS,
        },
      ];
    }
    return [];
  }

  // Flat / not in a position: look for a confirmed uptrend state.
  if (batch.seq <= s.cooldownUntilSeq) return [];

  // Trend state: fast EMA above slow EMA (already crossed up).
  if (fast <= slow) return [];
  // Whipsaw filter 1: the spread must be meaningful, not a 1-unit flicker.
  if (diffBps(fast, slow) < BigInt(MIN_SPREAD_BPS)) return [];
  // Whipsaw filter 2: the fast EMA itself must be rising.
  if (prevFast !== null && fast <= prevFast) return [];
  // Whipsaw filter 3: 12-bar momentum must be positive.
  const back = s.closes[s.closes.length - 1 - MOMENTUM_LEN];
  if (back === undefined) return [];
  if (diffBps(close, back) < BigInt(MIN_MOMENTUM_BPS)) return [];

  // Full-size entry: spend all cash (single position, max 100% of equity).
  const cash = state.cash;
  if (cash < 1_000_000n) return []; // below the 1 USDC minimum notional
  s.entryClose = close;
  s.peakClose = close;
  return [
    {
      side: 'buy',
      symbol: SYMBOL,
      notional_quote_units: cash,
      max_slippage_bps: MAX_SLIPPAGE_BPS,
    },
  ];
}

await runBars({ onBatch });
