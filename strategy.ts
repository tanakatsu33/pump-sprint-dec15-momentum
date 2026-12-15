// Two-door momentum bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Door 1, the scalp: a young, still-small curve whose last `window` slots show real demand (price up
// by a margin, several distinct wallets buying, net SOL flowing in, price near its window high, no
// single wallet doing most of the buying). It takes a small bite and leaves mechanically.
//
// Door 2, the graduation approach: a curve already deep into its bonding range (real SOL reserve
// between gradMinRq and gradMaxRq; it completes at about 85) whose flow is still clearly positive.
// If it graduates, the harness closes the position at the completing trade's reserves, the top of
// the curve. If the flow fades, the tight stop gets out.
//
// Exits are purely mechanical: take-profit, stop-loss (both measured on what selling now would
// actually pay, curve fees and tx fees deducted, against the SOL spent) and a holding-time limit.
//
// Guardrails: never more than caps.max_open_positions positions or caps.max_orders_per_batch orders,
// buys never above the per-reply 1%-of-real-reserve cap, a drawdown brake on new entries, and a
// pacing rule that opens small probe trades when too few coins have been traded for the elapsed
// block time (the minimum bar is 20 coins with a round trip of at least 0.01 SOL).
//
// Deterministic: no clock, no randomness, no environment; all iteration is over insertion-ordered
// maps filled from the batch stream, and ties are broken by that order.

import { BPS, type Batch, type Bot, type BotState, type Done, type Mark, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';
import type { Params } from './params.ts';

const LAMPORTS = 1_000_000_000;
const sol = (lamports: bigint): number => Number(lamports) / LAMPORTS;
const lamports = (s: number): bigint => BigInt(Math.floor(s * LAMPORTS));

type Kind = 'scalp' | 'grad' | 'probe';

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  /** Virtual quote / virtual token after the trade. */
  price: number;
}

interface Tape {
  ticks: Tick[];
  /** Price of the last trade that fell out of the window (or the create price). */
  basePrice: number;
  /** Curve fee bps (protocol + creator) the latest trade reported. */
  feeBps: number;
}

interface Holding {
  kind: Kind;
  /** Slot the first buy was decided on. */
  openSlot: number;
  /** Decision-time price of the latest buy. */
  lastBuyPrice: number;
  /** Lamports of buys sent so far (filled or pending). */
  committed: bigint;
  sellPending: boolean;
  /** Largest single buy that filled: decides whether the coin counts toward the guardrail. */
  biggestFill: bigint;
  /** Ledger for the stderr report: lamports out (buys + every tx fee) and in (sells). */
  spent: bigint;
  got: bigint;
  exitWhy: string;
}

interface Closed {
  kind: Kind;
  mint: Pubkey;
  open: number;
  close: number;
  pnl: number;
  why: string;
}

interface Signal {
  rq: number;
  rise: number;
  net: number;
  buyers: number;
  nearHigh: number;
  whale: number;
  price: number;
  age: number;
}

export function createBot(p: Params): Bot {
  const tapes = new Map<Pubkey, Tape>();
  const holds = new Map<Pubkey, Holding>();
  const entries = new Map<Pubkey, number>();
  const cooldownUntil = new Map<Pubkey, number>();
  /** Mints that finished a round trip with a buy of at least minBuy. */
  const qualified = new Set<Pubkey>();
  let firstBlockTime: number | null = null;
  let lastBlockTime: number | null = null;
  let peakEquity = 0;
  const minBuyLamports = lamports(p.minBuy);
  /** Our own client ids, so a buy that comes back rejected or failed can hand back its amount. */
  const sentBuys = new Map<string, bigint>();
  let nextId = 1;
  const closed: Closed[] = [];
  const buy = (mint: Pubkey, amount: bigint): OrderInput => {
    const client_id = `b${nextId++}`;
    sentBuys.set(client_id, amount);
    return { side: 'buy', client_id, mint, quote_lamports: amount, max_slippage_bps: p.buySlippageBps };
  };
  const sell = (mint: Pubkey, tokens: bigint): OrderInput => ({
    side: 'sell',
    client_id: `s${nextId++}`,
    mint,
    token_amount: tokens,
    max_slippage_bps: 10_000,
  });

  function ingest(batch: Batch, state: BotState): Set<Pubkey> {
    const touched = new Set<Pubkey>();
    for (const e of batch.events) {
      if (e.block_time !== null) {
        if (firstBlockTime === null) firstBlockTime = e.block_time;
        lastBlockTime = e.block_time;
      }
      if (e.event === 'CreateEvent') {
        tapes.set(e.mint, { ticks: [], basePrice: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves), feeBps: 0 });
      } else if (e.event === 'TradeEvent') {
        const tape = tapes.get(e.mint);
        if (tape === undefined) continue; // never saw its CreateEvent: not tradable for us
        tape.ticks.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.quote_amount !== '0' ? e.quote_amount : e.sol_amount) / LAMPORTS,
          user: e.user,
          price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        });
        const fee = Number(e.fee_basis_points) + Number(e.creator_fee_basis_points);
        if (fee > 0) tape.feeBps = fee;
        touched.add(e.mint);
      } else {
        tapes.delete(e.mint);
      }
    }
    // Trim every touched tape to the window.
    for (const mint of touched) {
      const tape = tapes.get(mint);
      if (tape === undefined) {
        touched.delete(mint); // completed in this same batch
        continue;
      }
      const from = state.slot - p.window;
      let cut = 0;
      while (cut < tape.ticks.length && tape.ticks[cut]!.slot <= from) cut++;
      if (cut > 0) {
        tape.basePrice = tape.ticks[cut - 1]!.price;
        tape.ticks.splice(0, cut);
      }
    }
    return touched;
  }

  function signal(state: BotState, mint: Pubkey): Signal | null {
    const tape = tapes.get(mint);
    const curve = state.curves.get(mint);
    if (tape === undefined || curve === undefined || curve.complete || curve.created_slot === null) return null;
    const from = state.slot - p.window;
    let net = 0;
    let buySol = 0;
    let high = tape.basePrice;
    const perUser = new Map<string, number>();
    let base = tape.basePrice;
    for (const t of tape.ticks) {
      if (t.slot <= from) {
        base = t.price;
        continue;
      }
      if (t.buy) {
        net += t.sol;
        buySol += t.sol;
        perUser.set(t.user, (perUser.get(t.user) ?? 0) + t.sol);
      } else {
        net -= t.sol;
      }
      if (t.price > high) high = t.price;
    }
    let whale = 0;
    for (const v of perUser.values()) if (v > whale) whale = v;
    const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
    return {
      rq: sol(curve.real_quote_reserves),
      rise: price / base - 1,
      net,
      buyers: perUser.size,
      nearHigh: high > 0 ? price / high : 0,
      whale: buySol > 0 ? whale / buySol : 1,
      price,
      age: state.slot - curve.created_slot,
    };
  }

  function scalpOk(s: Signal): boolean {
    return (
      s.rq >= p.scalpMinRq &&
      s.rq < p.scalpMaxRq &&
      s.rise >= p.scalpMinRise &&
      s.rise <= p.scalpMaxRise &&
      s.net >= p.scalpMinNet &&
      s.buyers >= p.scalpMinBuyers &&
      s.nearHigh >= p.scalpNearHigh &&
      s.whale <= p.scalpMaxWhale &&
      s.age >= p.scalpMinAge &&
      s.age <= p.scalpMaxAge
    );
  }

  function gradOk(s: Signal): boolean {
    return (
      s.rq >= p.gradMinRq &&
      s.rq < p.gradMaxRq &&
      s.net >= p.gradMinNet &&
      s.rise >= p.gradMinRise &&
      s.buyers >= p.gradMinBuyers &&
      s.nearHigh >= p.gradNearHigh
    );
  }

  function probeOk(s: Signal): boolean {
    return s.rq >= 1.2 && s.rq < 30 && s.rise > 0.03 && s.net > 0 && s.buyers >= p.probeMinBuyers && s.nearHigh >= 0.9;
  }

  /** What selling `tokens` now would pay, curve fee and tx fee deducted. */
  function liquidation(state: BotState, mint: Pubkey, tokens: bigint, marks: Map<Pubkey, Mark>): bigint {
    const m = marks.get(mint);
    const curve = state.curves.get(mint);
    let vq: bigint;
    let vt: bigint;
    let rq: bigint;
    if (m !== undefined) {
      vq = BigInt(m.virtual_quote_reserves);
      vt = BigInt(m.virtual_token_reserves);
      rq = BigInt(m.real_quote_reserves);
    } else if (curve !== undefined) {
      vq = curve.virtual_quote_reserves;
      vt = curve.virtual_token_reserves;
      rq = curve.real_quote_reserves;
    } else {
      return 0n;
    }
    if (vt + tokens === 0n) return 0n;
    let out = (vq * tokens) / (vt + tokens);
    if (out > rq) out = rq;
    const feeBps = BigInt(tapes.get(mint)?.feeBps || state.hello.fees.protocol_bps_fallback + state.hello.fees.creator_bps_fallback);
    out -= (out * feeBps) / BPS;
    return out - state.txFeeLamports();
  }

  function onFills(state: BotState, batch: Batch): void {
    for (const f of batch.fills) {
      const h = holds.get(f.mint);
      const held = state.positions.has(f.mint);
      if (h !== undefined) {
        h.spent += BigInt(f.tx_fee_lamports);
        if (f.status === 'filled') {
          if (f.side === 'buy') h.spent += BigInt(f.quote_lamports);
          else h.got += BigInt(f.quote_lamports);
        }
        if (f.client_id.startsWith('_')) h.exitWhy = f.client_id.replace(/_[0-9]+$/, '');
      }
      if (f.side === 'buy') {
        const sent = sentBuys.get(f.client_id) ?? 0n;
        sentBuys.delete(f.client_id);
        if (h === undefined) continue;
        if (f.status === 'filled') {
          const q = BigInt(f.quote_lamports);
          if (q > h.biggestFill) h.biggestFill = q;
        } else {
          h.committed -= sent; // nothing went into the curve
          const stillPending = [...state.pending.values()].some((o) => o.order.mint === f.mint && o.order.side === 'buy');
          if (!held && !stillPending) holds.delete(f.mint);
        }
      } else {
        if (h !== undefined) h.sellPending = false;
        if (!held) {
          if (h !== undefined && h.biggestFill >= minBuyLamports && f.status === 'filled') qualified.add(f.mint);
          if (h !== undefined) {
            closed.push({ kind: h.kind, mint: f.mint, open: h.openSlot, close: f.slot, pnl: sol(h.got - h.spent), why: h.exitWhy });
            holds.delete(f.mint);
            cooldownUntil.set(f.mint, state.slot + p.cooldown);
          }
        }
      }
    }
  }

  return {
    onDone(state: BotState, done: Done): void {
      // Diagnostics only (stderr never reaches the harness): per-door totals and every round trip.
      const by = new Map<string, { n: number; win: number; pnl: number }>();
      for (const c of closed) {
        const k = `${c.kind}/${c.why}`;
        const a = by.get(k) ?? { n: 0, win: 0, pnl: 0 };
        a.n++;
        if (c.pnl > 0) a.win++;
        a.pnl += c.pnl;
        by.set(k, a);
      }
      for (const [k, a] of by) console.error(`SUM ${k} n=${a.n} win=${a.win} pnl=${a.pnl.toFixed(4)}`);
      for (const c of closed) console.error(`TRADE ${c.kind} ${c.mint} ${c.open} ${c.close - c.open} ${c.pnl.toFixed(5)} ${c.why}`);
      console.error(`END cash ${sol(BigInt(done.account.cash_lamports)).toFixed(4)} open ${holds.size} seq ${state.seq}`);
    },
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      onFills(state, batch);
      const touched = ingest(batch, state);
      const marks = new Map<Pubkey, Mark>();
      for (const m of batch.marks) marks.set(m.mint, m);

      const orders: OrderInput[] = [];
      const maxOrders = state.hello.caps.max_orders_per_batch;

      // ---- equity and drawdown brake
      let equity = state.cash;
      for (const [mint, pos] of state.positions) {
        const v = liquidation(state, mint, pos.token_amount, marks);
        if (v > 0n) equity += v;
      }
      const eq = sol(equity);
      if (eq > peakEquity) peakEquity = eq;
      const braked = peakEquity > 0 && eq < peakEquity * (1 - p.ddBrake);

      // ---- exits
      for (const [mint, pos] of state.positions) {
        if (orders.length >= maxOrders) break;
        const h = holds.get(mint);
        if (h !== undefined && h.sellPending) continue;
        const value = liquidation(state, mint, pos.token_amount, marks);
        const pnl = pos.cost_lamports > 0n ? Number(value - pos.cost_lamports) / Number(pos.cost_lamports) : 0;
        const kind: Kind = h?.kind ?? 'scalp';
        const tp = kind === 'grad' ? p.gradTp : p.scalpTp;
        const sl = kind === 'grad' ? p.gradSl : p.scalpSl;
        const maxHold = kind === 'grad' ? p.gradMaxHold : p.scalpMaxHold;
        const age = h === undefined ? maxHold + 1 : state.slot - h.openSlot;
        if (pnl >= tp || pnl <= -sl || age >= maxHold) {
          orders.push(sell(mint, pos.token_amount));
          if (h !== undefined) {
            h.sellPending = true;
            h.exitWhy = pnl >= tp ? 'tp' : pnl <= -sl ? 'sl' : 'time';
          }
        }
      }

      // The brake only closes the graduation door (the large-stake one): scalps and probes keep the
      // coin count up for the guardrail at small size.

      // ---- entries and adds
      let free = state.freeCashLamports() - state.txFeeLamports() * BigInt(orders.length);
      let open = state.committedPositionCount();
      const cap = state.hello.caps.max_open_positions;
      let scalps = 0;
      let grads = 0;
      for (const h of holds.values()) {
        if (h.kind === 'grad') grads++;
        else scalps++;
      }
      const tx = state.txFeeLamports();

      // Adds to graduation positions still running hot.
      for (const [mint, h] of holds) {
        if (orders.length >= maxOrders) break;
        if (braked || h.kind !== 'grad' || h.sellPending || !touched.has(mint)) continue;
        if (h.committed >= lamports(p.gradSize)) continue;
        const s = signal(state, mint);
        if (s === null || !gradOk(s) || s.price < h.lastBuyPrice) continue;
        let amount = lamports(p.gradSize) - h.committed;
        const c = state.maxBuyLamports(mint);
        if (amount > c) amount = c;
        if (amount < minBuyLamports || free < amount + tx) continue;
        orders.push(buy(mint, amount));
        h.committed += amount;
        h.lastBuyPrice = s.price;
        free -= amount + tx;
      }

      // New entries: rank today's candidates by net inflow, strongest first.
      const cands: { mint: Pubkey; kind: Kind; s: Signal }[] = [];
      const behind = needProbe();
      for (const mint of touched) {
        if (holds.has(mint) || state.positions.has(mint)) continue;
        if ((cooldownUntil.get(mint) ?? -1) > state.slot) continue;
        if ((entries.get(mint) ?? 0) >= p.maxEntriesPerCoin) continue;
        const s = signal(state, mint);
        if (s === null) continue;
        if (gradOk(s)) cands.push({ mint, kind: 'grad', s });
        else if (scalpOk(s)) cands.push({ mint, kind: 'scalp', s });
        else if (behind && !qualified.has(mint) && probeOk(s)) cands.push({ mint, kind: 'probe', s });
      }
      const rank = (k: Kind): number => (k === 'grad' ? 0 : k === 'scalp' ? 1 : 2);
      cands.sort((a, b) => rank(a.kind) - rank(b.kind) || b.s.net - a.s.net);
      let probes = 0;
      for (const c of cands) {
        if (orders.length >= maxOrders || open >= cap) break;
        if (c.kind === 'grad' && (braked || grads >= p.maxGrads)) continue;
        if (c.kind !== 'grad' && scalps >= p.maxScalps) continue;
        if (c.kind === 'probe' && probes >= 1) continue;
        const want = c.kind === 'grad' ? p.gradSize : c.kind === 'scalp' ? p.scalpSize : p.probeSize;
        let amount = lamports(want);
        const lim = state.maxBuyLamports(c.mint);
        if (amount > lim) amount = lim;
        if (amount < minBuyLamports || free < amount + tx) continue;
        orders.push(buy(c.mint, amount));
        holds.set(c.mint, {
          kind: c.kind,
          openSlot: state.slot,
          lastBuyPrice: c.s.price,
          committed: amount,
          sellPending: false,
          biggestFill: 0n,
          spent: 0n,
          got: 0n,
          exitWhy: '',
        });
        entries.set(c.mint, (entries.get(c.mint) ?? 0) + 1);
        free -= amount + tx;
        open++;
        if (c.kind === 'grad') grads++;
        else scalps++;
        if (c.kind === 'probe') probes++;
      }
      return orders;
    },
  };

  /** True while the coins traded (finished or open with a qualifying buy) lag the pace. */
  function needProbe(): boolean {
    if (firstBlockTime === null || lastBlockTime === null) return false;
    let have = qualified.size;
    for (const [mint, h] of holds) if (!qualified.has(mint) && (h.biggestFill >= minBuyLamports || h.committed >= minBuyLamports)) have++;
    const elapsed = lastBlockTime - firstBlockTime;
    const target = Math.min(p.paceCoins, (p.paceCoins * elapsed) / p.paceSecs);
    return have < target;
  }
}
