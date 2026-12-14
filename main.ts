// Early-ignition scalp bot for the pumpfun-replay/v2 hello/batch/orders/slot protocol.
//
// Idea: on a bonding curve the average coin bleeds, and the bleed accelerates with age and
// reserve, so the only window with a positive mean is the first ignition of a young, still
// small curve while fresh buyers are arriving. This bot buys that ignition once, small, cuts
// losers at -9%, and lets the rare runner run behind a trailing exit instead of capping it:
// with a low win rate, the right tail has to pay for the many small stops and the ~1.25%
// per-side curve fees. A 900-slot time stop keeps every position a round trip.
//
// Deterministic: slots are the only clock, no randomness, no network, no environment reads.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const STAKE = 50_000_000n; // 0.05 SOL per coin: above the 0.01 SOL round-trip bar, small vs 10 SOL
const MAX_POSITIONS = 4;
const MAX_ENTRIES = 40;
const MIN_RESERVE = 12n * SOL / 10n;
const MAX_RESERVE = 14n * SOL;
const RECENT_SLOTS = 180;
const PEAK_LOOKBACK = 3500;
const MAX_AGE_SLOTS = 1500;
const TIME_STOP_SLOTS = 900;
const TAKE_PROFIT = 2.00;
const STOP_LOSS = 0.91;
const TRAIL_ARM = 1.15;
const TRAIL_GIVEBACK = 0.06;

interface Print {
  slot: number;
  buy: boolean;
  quote: number; // SOL
  user: string;
  price: number;
  creatorSell: boolean;
}

interface Held {
  entrySlot: number;
  entryReserve: bigint;
  peakRatio: number;
  exiting: boolean;
}

const tape = new Map<string, Print[]>();
const entered = new Set<string>();
const held = new Map<string, Held>();
let firstSlot = -1;
let entries = 0;

function priceOf(vq: bigint, vt: bigint): number {
  return vt === 0n ? 0 : Number(vq) / Number(vt);
}

// Estimated net proceeds of selling `tokens` into the curve now, after curve + tx fees.
function sellValue(vq: bigint, vt: bigint, tokens: bigint, txFee: bigint): number {
  if (tokens === 0n || vt === 0n) return 0;
  const gross = (Number(vq) * Number(tokens)) / (Number(vt) + Number(tokens));
  return gross * 0.9875 - Number(txFee);
}

await runBot({
  onBatch(state, batch) {
    if (firstSlot < 0) firstSlot = batch.slot;
    const tx = state.txFeeLamports();
    const orders: OrderInput[] = [];

    // Fold this batch's prints into per-mint tapes.
    for (const e of batch.events) {
      if (e.event !== 'TradeEvent') continue;
      let prints = tape.get(e.mint);
      if (!prints) {
        prints = [];
        tape.set(e.mint, prints);
      }
      prints.push({
        slot: e.slot,
        buy: e.is_buy,
        quote: Number(BigInt(e.quote_amount)) / 1e9,
        user: e.user,
        price: priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves)),
        creatorSell: !e.is_buy && e.user === e.creator,
      });
      if (prints.length > 400 && prints[0].slot < batch.slot - PEAK_LOOKBACK - 500) {
        tape.set(e.mint, prints.filter((p) => p.slot >= batch.slot - PEAK_LOOKBACK - 500));
      }
    }

    // --- Exits first: free the slot before considering new risk. ---
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      let h = held.get(mint);
      if (!h) {
        h = { entrySlot: batch.slot, entryReserve: curve?.real_quote_reserves ?? 0n, peakRatio: 1, exiting: false };
        held.set(mint, h);
      }
      if (h.exiting || !curve || curve.complete) continue;
      const value = sellValue(curve.virtual_quote_reserves, curve.virtual_token_reserves, pos.token_amount, tx);
      const ratio = pos.cost_lamports === 0n ? 1 : value / Number(pos.cost_lamports);
      if (ratio > h.peakRatio) h.peakRatio = ratio;
      const drained = h.entryReserve > 0n && curve.real_quote_reserves * 100n < h.entryReserve * 65n;
      const leave =
        ratio >= TAKE_PROFIT ||
        ratio <= STOP_LOSS ||
        (h.peakRatio >= TRAIL_ARM && ratio <= h.peakRatio - TRAIL_GIVEBACK) ||
        drained ||
        batch.slot - h.entrySlot >= TIME_STOP_SLOTS;
      if (leave && orders.length < state.hello.caps.max_orders_per_batch) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 1500 });
        h.exiting = true;
      }
    }
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint)) held.delete(mint);
    }

    // --- Entries: the reload setup. ---
    // Pace guard: the bar needs 20 round trips. If entries lag the elapsed slots, loosen the
    // flow thresholds a step rather than finish under the bar.
    const elapsed = batch.slot - firstSlot;
    const behind = entries < Math.min(20, Math.floor(elapsed / 6000));
    const minBuyVol = behind ? 0.4 : 0.7;
    const minBuyShare = behind ? 0.55 : 0.62;
    const minBuyers = behind ? 3 : 4;

    let slotsFree = Math.min(MAX_POSITIONS, state.hello.caps.max_open_positions) - state.committedPositionCount();
    let free = state.freeCashLamports();
    // Cash reserved by sells already queued this batch is not spendable yet; ignore it.
    for (const p of state.pending.values()) if (p.order.side === 'sell') free -= tx;

    if (slotsFree > 0 && entries < MAX_ENTRIES) {
      const seen = new Set<string>();
      for (const e of batch.events) {
        if (slotsFree <= 0 || entries >= MAX_ENTRIES) break;
        if (e.event !== 'TradeEvent' || seen.has(e.mint) || entered.has(e.mint)) continue;
        seen.add(e.mint);
        const curve = state.curves.get(e.mint);
        if (!curve || curve.complete) continue;
        if (curve.created_slot !== null && batch.slot - curve.created_slot > MAX_AGE_SLOTS && !behind) continue;
        if (curve.real_quote_reserves < MIN_RESERVE || curve.real_quote_reserves > MAX_RESERVE) continue;
        const cap = state.maxBuyLamports(e.mint);
        const amount = STAKE < (cap * 90n) / 100n ? STAKE : (cap * 90n) / 100n;
        if (amount < SOL / 90n) continue; // keep the buy above the 0.01 SOL round-trip bar
        if (free < amount + tx) continue;

        const prints = tape.get(e.mint) ?? [];
        const now = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (now <= 0) continue;
        let peak = 0;
        let trough = Infinity;
        let buyVol = 0;
        let sellVol = 0;
        const buyers = new Set<string>();
        let creatorSold = false;
        let windowStart = 0;
        for (const p of prints) {
          if (p.slot >= batch.slot - PEAK_LOOKBACK && p.slot <= batch.slot - 120 && p.price > peak) peak = p.price;
          if (p.slot >= batch.slot - 700 && p.price < trough) trough = p.price;
          if (p.slot >= batch.slot - 900 && p.creatorSell) creatorSold = true;
          if (p.slot >= batch.slot - RECENT_SLOTS) {
            if (windowStart === 0) windowStart = p.price;
            if (p.buy) {
              buyVol += p.quote;
              buyers.add(p.user);
            } else {
              sellVol += p.quote;
            }
          }
        }
        if (creatorSold || peak <= 0 || trough === Infinity || windowStart <= 0) continue;
        // Ignition, not exhaustion: price moved in the recent window but has not already
        // multiplied, and it is not far below the window peak (a failed ignition).
        const chg = now / windowStart - 1;
        if (chg < -0.10 || chg > 0.60) continue;
        if (now < peak * 0.82) continue;
        const flow = buyVol + sellVol;
        if (buyVol < minBuyVol || flow <= 0 || buyVol / flow < minBuyShare) continue;
        if (buyers.size < minBuyers) continue;
        if (orders.length >= state.hello.caps.max_orders_per_batch) break;

        orders.push({ side: 'buy', mint: e.mint, quote_lamports: amount, max_slippage_bps: 800 });
        entered.add(e.mint);
        held.set(e.mint, {
          entrySlot: batch.slot,
          entryReserve: curve.real_quote_reserves,
          peakRatio: 1,
          exiting: false,
        });
        entries += 1;
        slotsFree -= 1;
        free -= amount + tx;
      }
    }
    return orders;
  },
});
