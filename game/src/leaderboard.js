// BotArena leaderboard and version comparison.
//
// Both are computed live by running the real engine: a round-robin over
// every bot version across many seeds, and a head-to-head between two
// versions of the same bot across a seed sweep. Nothing is pre-baked, so
// the tables always reflect the shipped strategies.

import { runMatch } from './duel-engine.js';

export const ELO_START = 1200;
export const ELO_K = 24;

function expectedScore(ratingA, ratingB) {
  return 1 / (1 + Math.pow(10, (ratingB - ratingA) / 400));
}

// Every pairing plays `seedsPerPairing` matches on a shared seed ladder, so
// each bot faces the same order sequences. Ratings update match by match.
export function runRoundRobin(bots, { seedsPerPairing = 40, baseSeed = 1000 } = {}) {
  const table = new Map(bots.map((bot) => [bot.id, {
    bot,
    rating: ELO_START,
    played: 0, wins: 0, draws: 0, losses: 0,
    profitCents: 0, filled: 0, unfilledAgainst: 0,
  }]));

  let matchesPlayed = 0;
  // Interleave by seed round (all pairings play seed 1, then seed 2, ...)
  // so ratings evolve evenly instead of one bot finishing its whole
  // schedule against stale ratings.
  for (let s = 0; s < seedsPerPairing; s++) {
    for (let i = 0; i < bots.length; i++) {
      for (let j = i + 1; j < bots.length; j++) {
        const a = bots[i];
        const b = bots[j];
        const seed = baseSeed + s * 7919 + i * 131 + j * 17;
        const match = runMatch(seed, a, b);
        matchesPlayed += 1;
        const rowA = table.get(a.id);
        const rowB = table.get(b.id);
        const scoreA = match.winnerSeat === 'A' ? 1 : match.winnerSeat === 'B' ? 0 : 0.5;
        const delta = ELO_K * (scoreA - expectedScore(rowA.rating, rowB.rating));
        rowA.rating += delta;
        rowB.rating -= delta;
        for (const [row, seat] of [[rowA, 'A'], [rowB, 'B']]) {
          row.played += 1;
          row.profitCents += match.totals[seat].profitCents;
          row.filled += match.totals[seat].filled;
          if (match.winnerSeat === seat) row.wins += 1;
          else if (match.winnerSeat === null) row.draws += 1;
          else row.losses += 1;
        }
      }
    }
  }

  const standings = [...table.values()]
    .map((row) => ({
      ...row,
      rating: Math.round(row.rating),
      winRate: row.played ? (row.wins + row.draws * 0.5) / row.played : 0,
      avgProfitCents: row.played ? row.profitCents / row.played : 0,
      avgFilled: row.played ? row.filled / row.played : 0,
    }))
    .sort((x, y) => y.rating - x.rating || y.avgProfitCents - x.avgProfitCents);

  return { standings, matchesPlayed, seedsPerPairing, baseSeed };
}

// Head-to-head between two versions of one bot across a seed sweep. The
// per-seed deltas feed the comparison chart; the summary says plainly
// whether the newer tuning actually earned its keep.
export function compareVersions(botOld, botNew, { seedCount = 60, baseSeed = 5000 } = {}) {
  const perSeed = [];
  let winsOld = 0;
  let winsNew = 0;
  let draws = 0;
  let profitOld = 0;
  let profitNew = 0;
  for (let s = 0; s < seedCount; s++) {
    const seed = baseSeed + s * 104729;
    const match = runMatch(seed, botOld, botNew);
    const deltaCents = match.totals.B.profitCents - match.totals.A.profitCents;
    perSeed.push({
      seed,
      profitOldCents: match.totals.A.profitCents,
      profitNewCents: match.totals.B.profitCents,
      deltaCents,
      winner: match.winnerSeat === 'A' ? 'old' : match.winnerSeat === 'B' ? 'new' : 'draw',
      logHash: match.logHash,
    });
    profitOld += match.totals.A.profitCents;
    profitNew += match.totals.B.profitCents;
    if (match.winnerSeat === 'A') winsOld += 1;
    else if (match.winnerSeat === 'B') winsNew += 1;
    else draws += 1;
  }
  return {
    botOld, botNew, seedCount, baseSeed, perSeed,
    winsOld, winsNew, draws,
    avgProfitOldCents: profitOld / seedCount,
    avgProfitNewCents: profitNew / seedCount,
    avgDeltaCents: (profitNew - profitOld) / seedCount,
  };
}
