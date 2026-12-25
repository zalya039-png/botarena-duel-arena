// BotArena duel engine: pure, deterministic, no DOM, no Math.random.
//
// A match is one seeded sequence of 12 orders played TWICE. In each
// playing both bots start with 24 capacity units. Playing 2 replays the
// exact same orders with the tie-priority seat swapped, so neither bot
// keeps the tie-break edge for the whole match.
//
// For every order both bots submit a sealed bid (price per unit, in integer
// cents). A bid is VALID when it is strictly above unit cost, at or below
// the buyer's ceiling, and the order quantity fits in the bot's remaining
// capacity. The lowest valid bid wins the order; the winner earns
// (bid - cost) * quantity profit credits and spends quantity capacity.
// Equal valid bids go to the priority seat (seat A in playing 1, seat B in
// playing 2). When neither bid is valid the order is UNFILLED and goes to
// nobody. The match winner is the higher total profit across both
// playings; equal totals are a draw.
//
// Determinism contract: same seed + same two bots => byte-identical event
// log and log hash, in the browser and in Node. All randomness comes from
// mulberry32 streams seeded from the match seed.

import { decideBid } from './bot-strategies.js';

export const CAPACITY_PER_PLAYING = 24;
export const ORDERS_PER_SEQUENCE = 12;
export const PLAYINGS_PER_MATCH = 2;

const ORDER_GOODS = [
  'coolant coils', 'servo kits', 'gyroscope rings', 'thermal pads',
  'actuator arms', 'sensor arrays', 'battery cells', 'valve blocks',
  'lens assemblies', 'motor housings', 'circuit looms', 'pump rotors',
  'heat sinks', 'encoder discs', 'relay banks', 'filter cartridges',
];

const BUYERS = [
  'Harbor Works', 'Northline Depot', 'Cinder & Co', 'Orbital Freight',
  'Marshlight Labs', 'The Foundry', 'Kestrel Yards', 'Lowtide Supply',
];

// mulberry32: tiny seeded PRNG, identical across JS engines because it only
// uses 32-bit integer ops.
export function mulberry32(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function normalizeSeed(seed) {
  const n = Math.floor(Number(seed));
  if (!Number.isFinite(n)) return 1;
  return n >>> 0;
}

// The 12 orders for a seed. Ceilings are drawn so most orders are winnable,
// some are thin, and a few sit at or under cost so no valid bid can exist.
export function generateOrders(seed) {
  const rng = mulberry32(normalizeSeed(seed) ^ 0x51ab3c9d);
  const orders = [];
  for (let i = 0; i < ORDERS_PER_SEQUENCE; i++) {
    const quantity = 2 + Math.floor(rng() * 7); // 2..8 units
    const unitCostCents = 400 + Math.floor(rng() * 1601); // 4.00..20.00 credits
    const roll = rng();
    let ceilingFactor;
    if (roll < 0.12) ceilingFactor = 0.82 + rng() * 0.18; // at/under cost: unfillable
    else if (roll < 0.42) ceilingFactor = 1.02 + rng() * 0.14; // thin margin
    else ceilingFactor = 1.16 + rng() * 0.42; // healthy margin
    const ceilingCents = Math.max(1, Math.round(unitCostCents * ceilingFactor));
    orders.push({
      id: `ORD-${String(i + 1).padStart(2, '0')}`,
      index: i,
      goods: ORDER_GOODS[Math.floor(rng() * ORDER_GOODS.length)],
      buyer: BUYERS[Math.floor(rng() * BUYERS.length)],
      quantity,
      unitCostCents,
      ceilingCents,
    });
  }
  return orders;
}

export function isValidBid(bidCents, order, capacity) {
  return (
    Number.isInteger(bidCents) &&
    bidCents > order.unitCostCents &&
    bidCents <= order.ceilingCents &&
    order.quantity <= capacity
  );
}

export function invalidBidReason(bidCents, order, capacity) {
  if (bidCents === null || bidCents === undefined) return 'passed';
  if (!Number.isInteger(bidCents)) return 'not a whole-cent bid';
  if (bidCents <= order.unitCostCents) return 'at or under unit cost';
  if (bidCents > order.ceilingCents) return 'over the ceiling';
  if (order.quantity > capacity) return 'not enough capacity left';
  return null;
}

// Resolve one order from two sealed bids. Pure: capacities and profits are
// read, never mutated; the caller applies the outcome.
export function resolveOrder({ order, bidA, bidB, capacityA, capacityB, prioritySeat }) {
  const validA = isValidBid(bidA, order, capacityA);
  const validB = isValidBid(bidB, order, capacityB);
  let winnerSeat = null;
  let tieBroken = false;
  if (validA && validB) {
    if (bidA < bidB) winnerSeat = 'A';
    else if (bidB < bidA) winnerSeat = 'B';
    else {
      winnerSeat = prioritySeat;
      tieBroken = true;
    }
  } else if (validA) winnerSeat = 'A';
  else if (validB) winnerSeat = 'B';

  const winningBidCents = winnerSeat === 'A' ? bidA : winnerSeat === 'B' ? bidB : null;
  const profitCents = winnerSeat === null
    ? 0
    : (winningBidCents - order.unitCostCents) * order.quantity;

  return {
    orderId: order.id,
    bidA, bidB, validA, validB,
    reasonA: invalidBidReason(bidA, order, capacityA),
    reasonB: invalidBidReason(bidB, order, capacityB),
    winnerSeat,
    tieBroken,
    winningBidCents,
    profitCents,
    unfilled: winnerSeat === null,
  };
}

// Run a whole match. Returns everything the UI, the replay screen and the
// leaderboard need, including the canonical event log and its hash.
export function runMatch(seed, botA, botB) {
  const matchSeed = normalizeSeed(seed);
  const orders = generateOrders(matchSeed);
  const events = [];
  const emit = (type, fields) => events.push({ seq: events.length, type, ...fields });

  emit('match_start', {
    seed: matchSeed,
    botA: botA.id, botB: botB.id,
    capacityPerPlaying: CAPACITY_PER_PLAYING,
    orders: orders.length,
  });

  const playings = [];
  const totals = { A: emptyTotals(), B: emptyTotals() };

  for (let playing = 1; playing <= PLAYINGS_PER_MATCH; playing++) {
    const prioritySeat = playing === 1 ? 'A' : 'B';
    // Each playing gets its own bot-jitter stream, so playing 2 is a fresh
    // negotiation over the same orders, not a photocopy of playing 1.
    const rngA = mulberry32(matchSeed ^ (0x9e3779b9 + playing * 0x85ebca6b));
    const rngB = mulberry32(matchSeed ^ (0xc2b2ae35 + playing * 0x27d4eb2f));
    const state = {
      A: { capacity: CAPACITY_PER_PLAYING, profitCents: 0, filled: 0 },
      B: { capacity: CAPACITY_PER_PLAYING, profitCents: 0, filled: 0 },
    };
    emit('playing_start', { playing, prioritySeat, capacity: CAPACITY_PER_PLAYING });

    const results = [];
    for (const order of orders) {
      emit('order_revealed', {
        playing, orderId: order.id, goods: order.goods, buyer: order.buyer,
        quantity: order.quantity, unitCostCents: order.unitCostCents,
        ceilingCents: order.ceilingCents,
      });
      const bidA = decideBid({
        bot: botA, order, capacity: state.A.capacity, profitCents: state.A.profitCents,
        orderIndex: order.index, ordersTotal: orders.length, playing, rng: rngA,
      });
      const bidB = decideBid({
        bot: botB, order, capacity: state.B.capacity, profitCents: state.B.profitCents,
        orderIndex: order.index, ordersTotal: orders.length, playing, rng: rngB,
      });
      emit('bids_revealed', { playing, orderId: order.id, bidA, bidB });

      const outcome = resolveOrder({
        order, bidA, bidB,
        capacityA: state.A.capacity, capacityB: state.B.capacity, prioritySeat,
      });
      if (outcome.winnerSeat !== null) {
        const winner = state[outcome.winnerSeat];
        winner.capacity -= order.quantity;
        winner.profitCents += outcome.profitCents;
        winner.filled += 1;
        emit('order_awarded', {
          playing, orderId: order.id, winnerSeat: outcome.winnerSeat,
          winningBidCents: outcome.winningBidCents, profitCents: outcome.profitCents,
          tieBroken: outcome.tieBroken,
          capacityA: state.A.capacity, capacityB: state.B.capacity,
          profitA: state.A.profitCents, profitB: state.B.profitCents,
        });
      } else {
        emit('order_unfilled', {
          playing, orderId: order.id, reasonA: outcome.reasonA, reasonB: outcome.reasonB,
          capacityA: state.A.capacity, capacityB: state.B.capacity,
          profitA: state.A.profitCents, profitB: state.B.profitCents,
        });
      }
      results.push({
        ...outcome,
        order,
        capacityAfterA: state.A.capacity, capacityAfterB: state.B.capacity,
        profitAfterA: state.A.profitCents, profitAfterB: state.B.profitCents,
      });
    }

    emit('playing_end', {
      playing, profitA: state.A.profitCents, profitB: state.B.profitCents,
      capacityA: state.A.capacity, capacityB: state.B.capacity,
      filledA: state.A.filled, filledB: state.B.filled,
    });
    playings.push({ playing, prioritySeat, results, state: cloneState(state) });
    for (const seat of ['A', 'B']) {
      totals[seat].profitCents += state[seat].profitCents;
      totals[seat].filled += state[seat].filled;
      totals[seat].capacityLeft += state[seat].capacity;
    }
  }

  const winnerSeat = totals.A.profitCents === totals.B.profitCents
    ? null
    : totals.A.profitCents > totals.B.profitCents ? 'A' : 'B';
  emit('match_end', {
    winnerSeat, profitA: totals.A.profitCents, profitB: totals.B.profitCents,
    filledA: totals.A.filled, filledB: totals.B.filled,
  });

  return {
    seed: matchSeed,
    botA, botB, orders, playings, totals, winnerSeat,
    events,
    logHash: hashCanonicalLog(events),
  };
}

function emptyTotals() {
  return { profitCents: 0, filled: 0, capacityLeft: 0 };
}

function cloneState(state) {
  return { A: { ...state.A }, B: { ...state.B } };
}

// Canonical JSON: object keys sorted, no whitespace. Two runs of the same
// match produce the same canonical string character for character.
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

// FNV-1a over the canonical log, run with two different offset bases and
// concatenated into a 64-bit-style hex fingerprint. Small, dependency-free
// and stable across engines; plenty to prove a replay is untouched.
export function hashCanonicalLog(events) {
  const text = events.map((e) => canonicalJson(e)).join('\n');
  return fnv1aHex(text, 0x811c9dc5) + fnv1aHex(text, 0x01000193 ^ 0x811c9dc5);
}

export function fnv1aHex(text, offsetBasis) {
  let hash = offsetBasis >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
    hash ^= (text.charCodeAt(i) >> 8) & 0xff;
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

export function formatCredits(cents) {
  const sign = cents < 0 ? '-' : '';
  const abs = Math.abs(Math.round(cents));
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, '0')}`;
}
