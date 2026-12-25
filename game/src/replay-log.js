// BotArena replay logs: export, import and verification.
//
// A replay log is a self-contained JSON document: the seed, the two bot ids,
// the full canonical event list and the log hash. Anyone holding the log can
// (1) check the hash still matches the events, proving the file was not
// edited, and (2) re-run the engine from the seed and check the fresh log
// hash matches too, proving the match really happened under these rules.

import { canonicalJson, hashCanonicalLog, runMatch } from './duel-engine.js';

export const LOG_FORMAT = 'botarena-log-v1';

export function exportLog(match) {
  const doc = {
    format: LOG_FORMAT,
    seed: match.seed,
    botA: match.botA.id,
    botB: match.botB.id,
    logHash: match.logHash,
    events: match.events,
  };
  return JSON.stringify(doc, null, 2);
}

export function importLog(text) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error('That is not valid JSON.');
  }
  if (!doc || typeof doc !== 'object') throw new Error('Log must be a JSON object.');
  if (doc.format !== LOG_FORMAT) throw new Error(`Expected format "${LOG_FORMAT}".`);
  if (!Number.isInteger(doc.seed)) throw new Error('Log is missing an integer seed.');
  if (typeof doc.botA !== 'string' || typeof doc.botB !== 'string') {
    throw new Error('Log is missing bot ids.');
  }
  if (!Array.isArray(doc.events) || doc.events.length === 0) {
    throw new Error('Log has no events.');
  }
  if (typeof doc.logHash !== 'string') throw new Error('Log is missing its log hash.');
  return doc;
}

// Does the stored hash still match the stored events?
export function verifyLogHash(log) {
  return hashCanonicalLog(log.events) === log.logHash;
}

// Re-run the match from the seed with the named bots and compare the fresh
// event log to the imported one, event for event.
export function verifyReplay(log, botLookup) {
  const botA = botLookup(log.botA);
  const botB = botLookup(log.botB);
  if (!botA || !botB) {
    return { ok: false, reason: `Unknown bot id (${!botA ? log.botA : log.botB}).` };
  }
  if (!verifyLogHash(log)) {
    return { ok: false, reason: 'Stored hash does not match stored events — the log was edited.' };
  }
  const rerun = runMatch(log.seed, botA, botB);
  const sameEvents = canonicalJson(rerun.events) === canonicalJson(log.events);
  if (!sameEvents || rerun.logHash !== log.logHash) {
    return {
      ok: false,
      reason: 'Re-running the seed produces a different log.',
      expectedHash: rerun.logHash,
      actualHash: log.logHash,
    };
  }
  return { ok: true, reason: 'Replay verified: seed re-run reproduces the exact log.', match: rerun };
}

// Human-readable one-liner for an event, used by the replay timeline.
export function describeEvent(event, names = { A: 'Seat A', B: 'Seat B' }) {
  const credits = (c) => (c / 100).toFixed(2);
  switch (event.type) {
    case 'match_start':
      return `Match starts — seed ${event.seed}, ${names.A} vs ${names.B}, ${event.orders} orders, ${event.capacityPerPlaying} capacity each per playing.`;
    case 'playing_start':
      return `Playing ${event.playing} begins. Tie priority: ${names[event.prioritySeat]}. Capacities reset to ${event.capacity}.`;
    case 'order_revealed':
      return `${event.orderId}: ${event.buyer} wants ${event.quantity} × ${event.goods} (cost ${credits(event.unitCostCents)}/unit, ceiling ${credits(event.ceilingCents)}/unit).`;
    case 'bids_revealed':
      return `Sealed bids opened for ${event.orderId}: ${names.A} ${event.bidA === null ? 'passed' : credits(event.bidA)}, ${names.B} ${event.bidB === null ? 'passed' : credits(event.bidB)}.`;
    case 'order_awarded':
      return `${event.orderId} awarded to ${names[event.winnerSeat]} at ${credits(event.winningBidCents)}/unit (+${credits(event.profitCents)} profit credits)${event.tieBroken ? ' — tie broken by priority seat' : ''}.`;
    case 'order_unfilled':
      return `${event.orderId} unfilled — no valid bid (${names.A}: ${event.reasonA}, ${names.B}: ${event.reasonB}). Goes to nobody.`;
    case 'playing_end':
      return `Playing ${event.playing} ends: ${names.A} ${credits(event.profitA)} profit, ${names.B} ${credits(event.profitB)} profit.`;
    case 'match_end':
      return event.winnerSeat === null
        ? `Match drawn at ${credits(event.profitA)} profit credits each.`
        : `${names[event.winnerSeat]} wins the match ${credits(Math.max(event.profitA, event.profitB))} to ${credits(Math.min(event.profitA, event.profitB))} profit credits.`;
    default:
      return event.type;
  }
}
