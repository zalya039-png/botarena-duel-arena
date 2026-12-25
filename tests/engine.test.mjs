// BotArena engine tests. Run from the repo root:  node --test tests/engine.test.mjs
// These pin the duel rules exactly as the UI states them.

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CAPACITY_PER_PLAYING, canonicalJson, generateOrders, isValidBid,
  resolveOrder, runMatch,
} from '../game/src/duel-engine.js';
import { BOT_ROSTER, findBot } from '../game/src/bot-strategies.js';
import { exportLog, importLog, verifyLogHash, verifyReplay } from '../game/src/replay-log.js';
import { compareVersions, runRoundRobin } from '../game/src/leaderboard.js';

const vex = findBot('vex-v3');
const mira = findBot('mira-v2');

test('same seed and bots produce identical log and hash', () => {
  const a = runMatch(4242, vex, mira);
  const b = runMatch(4242, vex, mira);
  assert.equal(a.logHash, b.logHash);
  assert.equal(canonicalJson(a.events), canonicalJson(b.events));
  assert.match(a.logHash, /^[0-9a-f]{16}$/);
});

test('different seeds produce different order sequences and hashes', () => {
  const a = runMatch(4242, vex, mira);
  const b = runMatch(4243, vex, mira);
  assert.notEqual(a.logHash, b.logHash);
  assert.notDeepEqual(generateOrders(1), generateOrders(2));
});

test('order sequence shape: 12 orders, quantity 2-8', () => {
  for (const seed of [0, 1, 7, 4242, 999999]) {
    const orders = generateOrders(seed);
    assert.equal(orders.length, 12);
    for (const order of orders) {
      assert.ok(order.quantity >= 2 && order.quantity <= 8);
      assert.ok(order.unitCostCents > 0);
      assert.ok(order.ceilingCents > 0);
    }
  }
});

test('both playings start at 24 capacity and capacity never goes negative', () => {
  for (const seed of [3, 42, 4242, 20261225]) {
    for (const botA of BOT_ROSTER) {
      for (const botB of BOT_ROSTER) {
        const match = runMatch(seed, botA, botB);
        assert.equal(match.playings.length, 2);
        for (const playing of match.playings) {
          let spentA = 0;
          let spentB = 0;
          for (const r of playing.results) {
            assert.ok(r.capacityAfterA >= 0, `capacity A negative seed ${seed}`);
            assert.ok(r.capacityAfterB >= 0, `capacity B negative seed ${seed}`);
            if (r.winnerSeat === 'A') spentA += r.order.quantity;
            if (r.winnerSeat === 'B') spentB += r.order.quantity;
          }
          assert.equal(playing.state.A.capacity, CAPACITY_PER_PLAYING - spentA);
          assert.equal(playing.state.B.capacity, CAPACITY_PER_PLAYING - spentB);
        }
      }
    }
  }
});

test('valid bid definition: above cost, at/below ceiling, fits capacity', () => {
  const order = { id: 'ORD-01', quantity: 5, unitCostCents: 1000, ceilingCents: 1400 };
  assert.equal(isValidBid(1000, order, 24), false, 'at cost is invalid');
  assert.equal(isValidBid(999, order, 24), false, 'under cost is invalid');
  assert.equal(isValidBid(1001, order, 24), true);
  assert.equal(isValidBid(1400, order, 24), true, 'at ceiling is valid');
  assert.equal(isValidBid(1401, order, 24), false, 'over ceiling is invalid');
  assert.equal(isValidBid(1200, order, 4), false, 'quantity over capacity is invalid');
  assert.equal(isValidBid(1200, order, 5), true, 'quantity equal to capacity fits');
  assert.equal(isValidBid(null, order, 24), false, 'pass is not a valid bid');
});

test('invalid bids never win an order', () => {
  const order = { id: 'ORD-01', quantity: 5, unitCostCents: 1000, ceilingCents: 1400 };
  // A bids under cost (would be "lowest"), B bids validly: B must win.
  let r = resolveOrder({ order, bidA: 900, bidB: 1300, capacityA: 24, capacityB: 24, prioritySeat: 'A' });
  assert.equal(r.winnerSeat, 'B');
  // A bids over ceiling, B passes: nobody wins.
  r = resolveOrder({ order, bidA: 1500, bidB: null, capacityA: 24, capacityB: 24, prioritySeat: 'A' });
  assert.equal(r.winnerSeat, null);
  assert.equal(r.unfilled, true);
  // A cannot fit the quantity, B can.
  r = resolveOrder({ order, bidA: 1100, bidB: 1350, capacityA: 3, capacityB: 24, prioritySeat: 'A' });
  assert.equal(r.winnerSeat, 'B');
});

test('no valid bid means unfilled, profit zero, goes to nobody', () => {
  const order = { id: 'ORD-01', quantity: 4, unitCostCents: 1000, ceilingCents: 950 };
  const r = resolveOrder({ order, bidA: 960, bidB: null, capacityA: 24, capacityB: 24, prioritySeat: 'B' });
  assert.equal(r.unfilled, true);
  assert.equal(r.winnerSeat, null);
  assert.equal(r.profitCents, 0);
});

test('lowest valid bid wins and profit is (bid - cost) * quantity', () => {
  const order = { id: 'ORD-01', quantity: 6, unitCostCents: 1000, ceilingCents: 1600 };
  const r = resolveOrder({ order, bidA: 1250, bidB: 1200, capacityA: 24, capacityB: 24, prioritySeat: 'A' });
  assert.equal(r.winnerSeat, 'B');
  assert.equal(r.profitCents, (1200 - 1000) * 6);
});

test('tie goes to the priority seat, and priority swaps in playing 2', () => {
  const order = { id: 'ORD-01', quantity: 4, unitCostCents: 1000, ceilingCents: 1600 };
  const tieA = resolveOrder({ order, bidA: 1200, bidB: 1200, capacityA: 24, capacityB: 24, prioritySeat: 'A' });
  assert.equal(tieA.winnerSeat, 'A');
  assert.equal(tieA.tieBroken, true);
  const tieB = resolveOrder({ order, bidA: 1200, bidB: 1200, capacityA: 24, capacityB: 24, prioritySeat: 'B' });
  assert.equal(tieB.winnerSeat, 'B');

  const match = runMatch(4242, vex, mira);
  assert.equal(match.playings[0].prioritySeat, 'A');
  assert.equal(match.playings[1].prioritySeat, 'B');
  // Same orders in both playings.
  assert.deepEqual(
    match.playings[0].results.map((r) => r.orderId),
    match.playings[1].results.map((r) => r.orderId),
  );
});

test('match winner is higher total profit across both playings', () => {
  for (const seed of [1, 2, 3, 4242, 5150, 9001]) {
    const match = runMatch(seed, vex, mira);
    const sumA = match.playings[0].state.A.profitCents + match.playings[1].state.A.profitCents;
    const sumB = match.playings[0].state.B.profitCents + match.playings[1].state.B.profitCents;
    assert.equal(match.totals.A.profitCents, sumA);
    assert.equal(match.totals.B.profitCents, sumB);
    const expected = sumA === sumB ? null : sumA > sumB ? 'A' : 'B';
    assert.equal(match.winnerSeat, expected);
  }
});

test('export/import round-trip and replay verification', () => {
  const match = runMatch(777, findBot('kite-v2'), findBot('sable-v1'));
  const text = exportLog(match);
  const log = importLog(text);
  assert.equal(log.seed, 777);
  assert.equal(log.logHash, match.logHash);
  assert.equal(verifyLogHash(log), true);
  const result = verifyReplay(log, findBot);
  assert.equal(result.ok, true);
  assert.equal(result.match.logHash, match.logHash);
});

test('tampered log fails hash verification', () => {
  const match = runMatch(777, vex, mira);
  const log = importLog(exportLog(match));
  log.events[5] = { ...log.events[5], bidA: 1 };
  assert.equal(verifyLogHash(log), false);
  assert.equal(verifyReplay(log, findBot).ok, false);
});

test('import rejects malformed logs', () => {
  assert.throws(() => importLog('not json'));
  assert.throws(() => importLog('{"format":"other"}'));
  assert.throws(() => importLog('{"format":"botarena-log-v1","seed":1,"botA":"x","botB":"y","events":[],"logHash":"z"}'));
});

test('round-robin covers every pairing and ranks all bots', () => {
  const { standings, matchesPlayed } = runRoundRobin(BOT_ROSTER, { seedsPerPairing: 6, baseSeed: 100 });
  assert.equal(standings.length, BOT_ROSTER.length);
  assert.equal(matchesPlayed, (BOT_ROSTER.length * (BOT_ROSTER.length - 1)) / 2 * 6);
  for (const row of standings) {
    assert.equal(row.played, (BOT_ROSTER.length - 1) * 6);
    assert.equal(row.wins + row.draws + row.losses, row.played);
  }
  for (let i = 1; i < standings.length; i++) {
    assert.ok(standings[i - 1].rating >= standings[i].rating, 'standings sorted by rating');
  }
});

test('version comparison reports per-seed deltas that sum to the average', () => {
  const result = compareVersions(findBot('vex-v1'), findBot('vex-v3'), { seedCount: 25, baseSeed: 5000 });
  assert.equal(result.perSeed.length, 25);
  assert.equal(result.winsOld + result.winsNew + result.draws, 25);
  const totalDelta = result.perSeed.reduce((sum, s) => sum + s.deltaCents, 0);
  assert.ok(Math.abs(totalDelta / 25 - result.avgDeltaCents) < 0.001);
  for (const s of result.perSeed) {
    assert.equal(s.deltaCents, s.profitNewCents - s.profitOldCents);
    // Each compared match is itself replayable.
    const rerun = runMatch(s.seed, findBot('vex-v1'), findBot('vex-v3'));
    assert.equal(rerun.logHash, s.logHash);
  }
});
