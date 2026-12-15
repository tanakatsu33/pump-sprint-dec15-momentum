// Tunables for the bot. The values in PARAMS were picked by sweeping them through the kit's replay
// engine on the dev window, its four ~6 h slices and rebuilt stress copies, then confirmed with
// grade-local (tools/grade.sh; results in README.md).
//
// Units: slots (about 0.2 s each on this data), SOL as plain numbers, fractions for percentages.

export interface Params {
  // ---- shared tape
  /** Rolling window (slots) the flow signals are measured over. */
  window: number;

  // ---- entry 1: short momentum scalp
  /** Curve real SOL reserve bounds at decision time. */
  scalpMinRq: number;
  scalpMaxRq: number;
  /** Price now over the price just before the window, minus 1. */
  scalpMinRise: number;
  /** Skip coins that already ran this far inside one window (late chase). */
  scalpMaxRise: number;
  /** Net SOL bought (buys minus sells) inside the window. */
  scalpMinNet: number;
  /** Distinct buying wallets inside the window. */
  scalpMinBuyers: number;
  /** Price now at least this share of the window's high. */
  scalpNearHigh: number;
  /** Largest single buyer's share of the window's buy SOL (one wallet painting the tape). */
  scalpMaxWhale: number;
  /** Slots since the CreateEvent, bounds. */
  scalpMinAge: number;
  scalpMaxAge: number;
  /** SOL per scalp (capped by 1% of real reserve). */
  scalpSize: number;
  scalpTp: number;
  scalpSl: number;
  scalpMaxHold: number;

  // ---- entry 2: graduation approach
  gradMinRq: number;
  gradMaxRq: number;
  gradMinNet: number;
  gradMinRise: number;
  gradMinBuyers: number;
  gradNearHigh: number;
  /** Total SOL per graduation position (built over several replies, each capped at 1% of real SOL). */
  gradSize: number;
  gradTp: number;
  gradSl: number;
  gradMaxHold: number;

  // ---- shared execution
  /** Smallest buy worth sending; must stay >= 0.01 SOL so each coin counts as a round trip. */
  minBuy: number;
  buySlippageBps: number;
  /** Most positions of each kind at once (the harness cap is 5 overall). */
  maxScalps: number;
  maxGrads: number;
  /** Slots a coin is ignored after an exit. */
  cooldown: number;
  /** Most entries on one coin over the run. */
  maxEntriesPerCoin: number;
  /** The graduation door closes while equity is this far below its peak (drawdown brake). */
  ddBrake: number;

  // ---- guardrail pacing (at least 20 coins with a >= 0.01 SOL round trip)
  /** Coins wanted, and the block-time seconds by which to have them. */
  paceCoins: number;
  paceSecs: number;
  /** Probe buy size and the lightest momentum a probe still needs. */
  probeSize: number;
  probeMinBuyers: number;
}

export const PARAMS: Params = {
  window: 40,

  // Scalp: only clear bursts (+30% inside 40 slots, 6+ wallets, near the high) on small curves.
  // The 1% reserve cap keeps these at about 0.015-0.06 SOL; they exist mostly for breadth.
  scalpMinRq: 1.5,
  scalpMaxRq: 6,
  scalpMinRise: 0.3,
  scalpMaxRise: 1.5,
  scalpMinNet: 0.5,
  scalpMinBuyers: 6,
  scalpNearHigh: 0.9,
  scalpMaxWhale: 0.6,
  scalpMinAge: 0,
  scalpMaxAge: 100000,
  scalpSize: 0.05,
  scalpTp: 0.2,
  scalpSl: 0.12,
  scalpMaxHold: 150,

  // Graduation: enter as a curve pushes through 55 SOL real reserve with net inflow; +30% on the
  // curve is roughly 55 -> 67 SOL, so the take-profit does not need the coin to graduate. A short
  // holding limit (about a minute) and a 0.3 SOL stake cap the damage when the push stalls.
  gradMinRq: 55,
  gradMaxRq: 80,
  gradMinNet: 2,
  gradMinRise: 0,
  gradMinBuyers: 6,
  gradNearHigh: 0.95,
  gradSize: 0.3,
  gradTp: 0.3,
  gradSl: 0.12,
  gradMaxHold: 300,

  minBuy: 0.011,
  buySlippageBps: 800,
  maxScalps: 4,
  maxGrads: 2,
  cooldown: 300,
  maxEntriesPerCoin: 1,
  ddBrake: 0.1,

  paceCoins: 24,
  paceSecs: 4 * 3600,
  probeSize: 0.011,
  probeMinBuyers: 3,
};
