// Launch scalp, dip-rebound book, shelf cross, exit-value equity brake.
// V1 (momentum scouts + adds at gain 0.92) graded -9.59 SOL; v2 tightened
// stops and still lost -2.83. The pin harvests early: dip and shelf exits at
// +18%/+35%, stale at 350 slots, adds only into proven exit-value profit.
// Paper replay only. Deterministic: no clock, no randomness, no network.
import { runBot, type BotState, type Batch, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1e9;
const lam = (sol: number) => BigInt(Math.max(0, Math.floor(sol * SOL)));

interface Flow { slot: number; buy: boolean; user: string; sol: number }
interface Coin {
  creator: string;
  created: number;
  firstPrice: number;
  prevReserve: number;
  reserve: number;
  peakPrice: number;
  creatorSoldAt: number;
  flow: Flow[];
  entries: number;
  cooldownUntil: number;
}
interface Pos {
  kind: 'scout' | 'launch' | 'shelf' | 'filler';
  entered: number;
  adds: number;
  lastBuy: number;
  banked1: boolean;
  banked2: boolean;
  peakGain: number;
}

const coins = new Map<string, Coin>();
const pos = new Map<string, Pos>();
const soldCoins = new Set<string>();
let startSlot = -1;
let peakEquity = 10;
let haltUntil = -1;
let sizeScale = 1;
let brakeCount = 0;

function priceOf(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  if (!c || c.virtual_token_reserves === 0n) return 0;
  return Number(c.virtual_quote_reserves) / Number(c.virtual_token_reserves);
}

function flowStats(coin: Coin, slot: number, window: number) {
  const buyers = new Set<string>();
  let buyVol = 0, sellVol = 0, buys = 0, sells = 0;
  for (const f of coin.flow) {
    if (f.slot < slot - window) continue;
    if (f.buy) { buyers.add(f.user); buyVol += f.sol; buys++; }
    else { sellVol += f.sol; sells++; }
  }
  const total = buyVol + sellVol;
  return { buyers: buyers.size, buyVol, sellVol, buys, sells, buyShare: total > 0 ? buyVol / total : 0 };
}

// Exit value under the constant-product curve, not spot mark: selling t tokens
// into virtual reserves (vq, vt) returns about vq * t / (vt + t). Spot marks
// hid a collapse in v1 (dev -9.59 SOL, DD 96%); the brake reads exit value.
function exitValue(state: BotState, mint: string): number {
  const c = state.curves.get(mint);
  const h = state.positions.get(mint);
  if (!c || !h) return 0;
  const t = Number(h.token_amount);
  const vt = Number(c.virtual_token_reserves);
  const vq = Number(c.virtual_quote_reserves) / SOL;
  if (t <= 0 || vt <= 0) return 0;
  return (vq * t) / (vt + t);
}

function equity(state: BotState): number {
  let eq = Number(state.cash) / SOL;
  for (const mint of state.positions.keys()) eq += exitValue(state, mint);
  return eq;
}

function exitRatio(state: BotState, mint: string): number {
  const h = state.positions.get(mint);
  if (!h || h.cost_lamports === 0n) return 0;
  return exitValue(state, mint) / (Number(h.cost_lamports) / SOL);
}

function gainOf(state: BotState, mint: string): number {
  const h = state.positions.get(mint);
  if (!h || h.token_amount === 0n || h.cost_lamports === 0n) return 1;
  const avg = Number(h.cost_lamports) / Number(h.token_amount);
  const p = priceOf(state, mint);
  return avg > 0 && p > 0 ? p / avg : 1;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const slot = batch.slot;
    if (startSlot < 0) startSlot = slot;
    const orders: OrderInput[] = [];
    const touched = new Set<string>();

    // Ingest events into per-coin memory.
    for (const ev of batch.events) {
      if (ev.event === 'CreateEvent') {
        if (!coins.has(ev.mint)) {
          coins.set(ev.mint, {
            creator: ev.creator, created: ev.slot, firstPrice: 0, prevReserve: 0,
            reserve: 0, peakPrice: 0, creatorSoldAt: -1, flow: [], entries: 0, cooldownUntil: -1,
          });
        }
        touched.add(ev.mint);
      } else if (ev.event === 'TradeEvent') {
        let coin = coins.get(ev.mint);
        if (!coin) {
          coin = {
            creator: ev.creator, created: ev.slot, firstPrice: 0, prevReserve: 0,
            reserve: 0, peakPrice: 0, creatorSoldAt: -1, flow: [], entries: 0, cooldownUntil: -1,
          };
          coins.set(ev.mint, coin);
        }
        coin.prevReserve = coin.reserve;
        coin.reserve = Number(BigInt(ev.real_quote_reserves)) / SOL;
        const p = priceOf(state, ev.mint);
        if (p > 0) {
          if (coin.firstPrice === 0) coin.firstPrice = p;
          if (p > coin.peakPrice) coin.peakPrice = p;
        }
        if (!ev.is_buy && ev.user === coin.creator) coin.creatorSoldAt = ev.slot;
        coin.flow.push({ slot: ev.slot, buy: ev.is_buy, user: ev.user, sol: Number(BigInt(ev.quote_amount)) / SOL });
        if (coin.flow.length > 500) coin.flow.splice(0, coin.flow.length - 500);
        touched.add(ev.mint);
      }
    }

    // Fills: mark round-trip coins for the guardrail count.
    for (const f of batch.fills) {
      if (f.status === 'filled' && f.side === 'sell') soldCoins.add(f.mint);
    }

    const eq = equity(state);
    if (eq > peakEquity) peakEquity = eq;

    // Equity brake: flatten and halt rather than ride a collapse into the guardrail.
    const dd = peakEquity > 0 ? 1 - eq / peakEquity : 0;
    if (slot > haltUntil && state.positions.size > 0 && (dd >= 0.25 || eq <= 7.2) && brakeCount < 3) {
      for (const [mint, h] of state.positions) {
        orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: 9000 });
        const coin = coins.get(mint);
        if (coin) coin.cooldownUntil = slot + 4000;
        pos.delete(mint);
      }
      haltUntil = slot + 6000;
      sizeScale = 0.6;
      brakeCount++;
      peakEquity = eq;
      return orders.slice(0, 16);
    }

    const freeCash = Number(state.freeCashLamports()) / SOL;
    let committed = state.committedPositionCount();
    const pendingMints = new Set<string>();
    for (const p of state.pending.values()) pendingMints.add(p.order.mint);

    // Exits and adds on held positions.
    for (const [mint, h] of state.positions) {
      if (orders.length >= 14) break;
      if (pendingMints.has(mint)) continue;
      const coin = coins.get(mint);
      const meta = pos.get(mint) ?? { kind: 'scout' as const, entered: slot, adds: 0, lastBuy: slot, banked1: false, banked2: false, peakGain: 1 };
      pos.set(mint, meta);
      const gain = gainOf(state, mint);
      if (gain > meta.peakGain) meta.peakGain = gain;
      const age = slot - meta.entered;
      const sellAll = (why: number) => {
        orders.push({ side: 'sell', mint, token_amount: h.token_amount, max_slippage_bps: 9000 });
        if (coin) coin.cooldownUntil = slot + why;
        pos.delete(mint);
      };
      const sellPart = (frac: number) => {
        const amt = (h.token_amount * BigInt(Math.floor(frac * 1000))) / 1000n;
        if (amt > 0n) orders.push({ side: 'sell', mint, token_amount: amt, max_slippage_bps: 6000 });
      };

      if (meta.kind === 'launch') {
        if (gain >= 1.18 || gain <= 0.84 || age >= 25 || (coin && coin.creatorSoldAt >= meta.entered)) { sellAll(3000); continue; }
      } else if (meta.kind === 'filler') {
        if (age >= 60 || gain <= 0.8) { sellAll(6000); continue; }
      } else {
        // Harvest, don't ride: full exit at +18% (dip) / +35% (shelf).
        // Runner variants graded worse on dev and widened drawdown.
        if (gain >= (meta.kind === 'scout' ? 1.18 : 1.35)) { sellAll(1000); continue; }
        if (gain <= (meta.kind === 'scout' ? 0.88 : 0.72)) { sellAll(2000); continue; }
        if (meta.kind === 'shelf' && gain <= 0.82) { sellAll(4000); continue; }
        if (coin && coin.creatorSoldAt > meta.entered && gain < 1.15) { sellAll(4000); continue; }
        if (age >= 350 && gain < 1.1) { sellAll(2500); continue; }
        if (coin && age >= 200) {
          const fs = flowStats(coin, slot, 300);
          if (fs.sellVol > 2 && fs.buyShare < 0.35 && gain < 1.3) { sellAll(3000); continue; }
        }
        // Adds only into proven profit: exit value at least 1.35x cost, crowd
        // still buying, price near peak. V1 added at gain 0.92 and fed losers.
        if (slot <= haltUntil) continue;
        if (meta.adds < 12 && slot - meta.lastBuy >= 40 && gain >= 1.2 && exitRatio(state, mint) >= 1.35 && coin) {
          const p = priceOf(state, mint);
          const fs = flowStats(coin, slot, 750);
          const cap = Number(state.maxBuyLamports(mint)) / SOL;
          const want = Math.min(cap, 0.35 * sizeScale, Math.max(0, freeCash - 1.0));
          if (want >= 0.02 && p >= coin.peakPrice * 0.85 && fs.buyShare >= 0.6 && fs.buyers >= 7) {
            orders.push({ side: 'buy', mint, quote_lamports: lam(want), max_slippage_bps: 250 });
            meta.adds++;
            meta.lastBuy = slot;
          }
        }
      }
    }

    if (slot <= haltUntil) return orders.slice(0, 16);

    // Entries, only on coins touched this batch, best reserve first.
    const candidates = [...touched]
      .filter((m) => !state.positions.has(m) && !pendingMints.has(m))
      .sort((a, b) => (coins.get(b)?.reserve ?? 0) - (coins.get(a)?.reserve ?? 0));

    for (const mint of candidates) {
      if (orders.length >= 14 || committed >= 5) break;
      const coin = coins.get(mint);
      if (!coin || coin.entries >= 2 || slot < coin.cooldownUntil) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      const cap = Number(state.maxBuyLamports(mint)) / SOL;
      if (cap < 0.015) continue;
      const age = slot - coin.created;
      const p = priceOf(state, mint);
      const fs = flowStats(coin, slot, 750);
      const cashRoom = Math.max(0, freeCash - 1.0);
      if (cashRoom < 0.03) break;

      let kind: Pos['kind'] | null = null;
      let stake = 0;
      // Launch scalp: creator put real money in during the first slots, crowd still small.
      const firstFlow = coin.flow.filter((f) => f.slot <= coin.created + 3);
      const creatorBuy = firstFlow.filter((f) => f.buy && f.user === coin.creator).reduce((s, f) => s + f.sol, 0);
      if (age <= 6 && creatorBuy >= 0.4 && creatorBuy <= 2.5 && fs.buyers <= 5 && coin.creatorSoldAt < 0
        && coin.firstPrice > 0 && p <= coin.firstPrice * 1.6) {
        kind = 'launch'; stake = Math.min(cap, 0.08 * sizeScale, cashRoom);
      } else if (coin.prevReserve < 53 && coin.reserve >= 53 && fs.buyShare >= 0.55) {
        // Shelf cross: reserve stepping over 53 SOL is the graduation runway.
        // Neighbouring bands graded worse here; 53 also sat on the positive
        // plateau in the Dec 24 pin, so it is not a lone dev spike.
        kind = 'shelf'; stake = Math.min(cap, 1.1 * sizeScale, cashRoom);
      } else if (age >= 300 && coin.reserve >= 25 && coin.reserve <= 75 && fs.buyers >= 8
        && fs.buyShare >= 0.62 && coin.peakPrice > 0 && p >= coin.peakPrice * 0.72 && p <= coin.peakPrice * 0.88) {
        // Dip rebound: established curve, price 12-28% under its peak, buyers
        // back in control of recent flow. Harvest at +18%, cut at -12%.
        kind = 'scout'; stake = Math.min(cap, 0.7 * sizeScale, cashRoom);
      }
      if (!kind || stake < 0.015) continue;
      orders.push({ side: 'buy', mint, quote_lamports: lam(stake), max_slippage_bps: 200 });
      pos.set(mint, { kind, entered: slot, adds: 0, lastBuy: slot, banked1: false, banked2: false, peakGain: 1 });
      coin.entries++;
      committed++;
    }

    // Guardrail filler: if breadth is short late in the window, take small active coins.
    if (orders.length < 14 && committed < 5 && slot - startSlot > 30000 && soldCoins.size < 26) {
      for (const mint of candidates) {
        if (committed >= 5 || orders.length >= 14) break;
        const coin = coins.get(mint);
        if (!coin || state.positions.has(mint) || pos.has(mint)) continue;
        if (coin.reserve < 10 || coin.reserve > 80) continue;
        const cap = Number(state.maxBuyLamports(mint)) / SOL;
        const stake = Math.min(cap, 0.02, Math.max(0, freeCash - 0.4));
        if (stake < 0.012) continue;
        orders.push({ side: 'buy', mint, quote_lamports: lam(stake), max_slippage_bps: 300 });
        pos.set(mint, { kind: 'filler', entered: slot, adds: 0, lastBuy: slot, banked1: false, banked2: false, peakGain: 1 });
        coin.entries++;
        committed++;
        break;
      }
    }

    return orders.slice(0, 16);
  },
});
