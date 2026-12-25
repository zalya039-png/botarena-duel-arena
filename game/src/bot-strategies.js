// BotArena bot strategies.
//
// Every bot is an autonomous bidder described by four tuning knobs, plus a
// name, a version and a look. The engine calls decideBid(ctx) once per order;
// the bot never sees the opponent's sealed bid. A bot returns a price in
// integer cents per unit, or null to pass. Whether a returned price counts
// is the engine's call (see isValidBid in duel-engine.js): a bid only wins
// when it is strictly above unit cost, at or below the buyer's ceiling, and
// the order quantity fits in the bot's remaining capacity.
//
// The four knobs:
//   markup      target profit margin over unit cost, as a fraction (0.22 = 22%)
//   reserve     capacity units the bot tries to keep free for later orders;
//               while at or under the reserve it bids pickier (higher margin)
//   aggression  how much the markup melts away as the playing runs out of
//               orders (0 = never, 1 = markup nearly gone by the last order)
//   ceilingShave how far below the ceiling the bot caps its bid, as a
//               fraction of the ceiling, to undercut ceiling-huggers

export function decideBid(ctx) {
  const { bot, order, capacity, orderIndex, ordersTotal, rng } = ctx;
  const p = bot.params;

  // Cannot fulfil the order at all: pass rather than bid invalidly.
  if (order.quantity > capacity) return null;

  const progress = ordersTotal <= 1 ? 1 : orderIndex / (ordersTotal - 1);

  // Late-game aggression: the markup melts as orders run out, because
  // leftover capacity at the end of a playing is worth nothing.
  let markup = p.markup * (1 - p.aggression * progress * 0.75);

  // Capacity reserve: while the bot is holding its last units it only
  // spends them on fat margins, unless the playing is nearly over.
  const guardingReserve = capacity - order.quantity < p.reserve && progress < 0.75;
  if (guardingReserve) markup *= 1.55;

  let bid = order.unitCostCents * (1 + markup);

  // A whisper of deterministic jitter (seeded rng supplied by the engine)
  // so identical twins do not tie on every single order.
  bid *= 1 + (rng() - 0.5) * 0.03;

  bid = Math.round(bid);

  // A bid at or under cost earns nothing; nudge one cent over cost when
  // the ceiling allows it, otherwise pass.
  if (bid <= order.unitCostCents) {
    bid = order.unitCostCents + 1;
  }
  if (bid > order.ceilingCents) {
    // The bot's target margin does not fit under this ceiling. It only
    // stoops when the margin at the ceiling is still close to target —
    // and then it shaves a little below the ceiling to undercut any
    // rival hugging it. Greedy bots pass here and watch leaner rivals
    // take the order; that is the arena's central tension.
    const ceilingMargin = (order.ceilingCents - order.unitCostCents) / order.unitCostCents;
    if (ceilingMargin >= p.markup * 0.45 && !guardingReserve) {
      bid = Math.round(order.ceilingCents * (1 - p.ceilingShave));
    } else {
      return null;
    }
  }
  if (bid <= order.unitCostCents) return null;
  return bid;
}

export function describeBot(bot) {
  const p = bot.params;
  return `${bot.name} ${bot.version} — ${bot.tagline} ` +
    `(markup ${Math.round(p.markup * 100)}%, reserve ${p.reserve}, ` +
    `aggression ${p.aggression.toFixed(2)}, ceiling shave ${Math.round(p.ceilingShave * 100)}%)`;
}

function bot(id, name, version, tagline, color, accent, shape, params) {
  return { id, name, version, tagline, color, accent, shape, params };
}

// The shipped roster: six personalities, three of them with versioned
// variants so the Compare screen has real history to chew on. Versions are
// honest tuning steps: each one fixes a weakness the previous one showed.
export const BOT_ROSTER = [
  bot('vex-v1', 'Vex', 'v1', 'Greedy opener, fades late', '#ff5470', '#ffd166', 'triangle',
    { markup: 0.38, reserve: 2, aggression: 0.15, ceilingShave: 0.02 }),
  bot('vex-v2', 'Vex', 'v2', 'Learned to spend capacity before it expires', '#ff5470', '#ffd166', 'triangle',
    { markup: 0.30, reserve: 3, aggression: 0.55, ceilingShave: 0.04 }),
  bot('vex-v3', 'Vex', 'v3', 'Lean markup, ruthless endgame', '#ff5470', '#ffd166', 'triangle',
    { markup: 0.24, reserve: 3, aggression: 0.85, ceilingShave: 0.06 }),
  bot('mira-v1', 'Mira', 'v1', 'Patient sniper, guards her units', '#4cc9f0', '#b8f1ff', 'circle',
    { markup: 0.34, reserve: 7, aggression: 0.30, ceilingShave: 0.03 }),
  bot('mira-v2', 'Mira', 'v2', 'Same patience, sharper shave', '#4cc9f0', '#b8f1ff', 'circle',
    { markup: 0.28, reserve: 6, aggression: 0.50, ceilingShave: 0.08 }),
  bot('odo-v1', 'Odo', 'v1', 'Steady tortoise, almost never passes', '#80ed99', '#e9ffb0', 'hex',
    { markup: 0.20, reserve: 1, aggression: 0.35, ceilingShave: 0.05 }),
  bot('kite-v1', 'Kite', 'v1', 'All-in early, empty by order nine', '#f9c74f', '#fff3b0', 'diamond',
    { markup: 0.16, reserve: 0, aggression: 0.10, ceilingShave: 0.10 }),
  bot('kite-v2', 'Kite', 'v2', 'Still fast, keeps a landing strip', '#f9c74f', '#fff3b0', 'diamond',
    { markup: 0.19, reserve: 4, aggression: 0.65, ceilingShave: 0.09 }),
  bot('sable-v1', 'Sable', 'v1', 'Ceiling-hugger, wins ties on nerve', '#b388ff', '#e6d7ff', 'square',
    { markup: 0.45, reserve: 5, aggression: 0.45, ceilingShave: 0.01 }),
  bot('pico-v1', 'Pico', 'v1', 'Tiny margins, huge volume', '#ff9f6e', '#ffe0cc', 'pentagon',
    { markup: 0.12, reserve: 0, aggression: 0.70, ceilingShave: 0.12 }),
];

export function findBot(botId) {
  return BOT_ROSTER.find((b) => b.id === botId) ?? null;
}

export function botFamilies() {
  const families = new Map();
  for (const b of BOT_ROSTER) {
    if (!families.has(b.name)) families.set(b.name, []);
    families.get(b.name).push(b);
  }
  return [...families.entries()].map(([name, versions]) => ({ name, versions }));
}

// Build a custom bot from Bot Lab slider values.
export function makeCustomBot(params, name = 'Lab Bot') {
  return {
    id: 'lab-bot',
    name,
    version: 'lab',
    tagline: 'Hand-tuned in the Bot Lab',
    color: '#2ee6a8',
    accent: '#d2fff0',
    shape: 'circle',
    params: {
      markup: clamp(params.markup, 0.01, 0.9),
      reserve: Math.round(clamp(params.reserve, 0, 12)),
      aggression: clamp(params.aggression, 0, 1),
      ceilingShave: clamp(params.ceilingShave, 0, 0.4),
    },
  };
}

function clamp(value, lo, hi) {
  return Math.min(hi, Math.max(lo, Number(value) || 0));
}
