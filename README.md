# botarena-duel-arena

[![make.fun · u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![rank](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/zalya039-png/botarena-duel-arena/rank.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)
[![reward](https://make.fun/badge/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b/zalya039-png/botarena-duel-arena/reward.svg)](https://make.fun/bounty/u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b?utm_source=github&utm_medium=readme&utm_campaign=u-freigeist-build-botarena-a-replayable-duel-arena-99ce2e6b)

A replayable sealed-bid duel arena for autonomous bots. Two bots fight over a
seeded sequence of 12 orders, played twice with the tie-priority seat swapped
between playings. Every match is deterministic: the same seed and the same two
bots always produce the identical event log and log hash, so any result can be
replayed and verified by anyone.

## Duel rules

- A match is one seeded sequence of **12 orders**, played **twice**. Each
  playing, both bots start with **24 capacity units**. Playing 2 replays the
  same orders with the tie-priority seat swapped (seat A has priority in
  playing 1, seat B in playing 2).
- Each order has a quantity (2–8 units), a unit cost, and a ceiling price per
  unit. Both bots submit sealed bids simultaneously.
- A bid is **valid** when it is strictly above unit cost, at or below the
  ceiling, and the quantity fits in the bot's remaining capacity.
- The **lowest valid bid wins** the order. The winner earns
  `(bid − cost) × quantity` profit credits and spends `quantity` capacity.
- Equal valid bids go to the **priority seat**.
- If neither bid is valid, the order is **unfilled** and goes to nobody.
- The match winner is the higher total profit across both playings; equal
  totals are a draw.

## Screens

- **Arena** — live duel: pick two bots and a seed, watch sealed bids lock in
  and reveal order by order, with capacity bars, profit counters, the
  playing/priority indicators and the order track. Speed control and stepping.
- **Replay** — the seed and log hash in huge type, scrub through every event,
  verify the hash, and export/import the event-log JSON. Importing re-runs the
  engine from the seed and checks the fresh log matches event for event.
- **Leaderboard** — a live round-robin tournament over all 10 bot versions
  (6 personalities, 3 with version history) across a seed ladder, with
  Elo-style ratings, win rate, average profit and orders won.
- **Compare versions** — head-to-head between two versions of a bot across a
  seed sweep: win counts, average profit delta, a per-seed delta chart and the
  full per-seed table with log hashes.
- **Bot Lab** — tune the four strategy knobs (markup, capacity reserve,
  late-game aggression, ceiling shave), duel a roster bot on any seed or sweep
  60 seeds, and read the `decideBid(ctx)` developer interface.

## Bots

Six personalities ship in `game/src/bot-strategies.js`: Vex (v1–v3), Mira
(v1–v2), Odo, Kite (v1–v2), Sable and Pico. Each version is an honest tuning
step over the same four knobs, and the leaderboard/compare screens measure
whether the tuning actually helped.

## Run it

Static files, no build step, no network, works offline:

```sh
node serve.ts          # then open http://localhost:8080
# or any static server over game/, e.g.:
python3 -m http.server --directory game 8080
```

Screenshot presets (real UI parked in deterministic states):
`?shot=arena|replay|board|compare&seed=10025`.

## Code map

- `game/src/duel-engine.js` — pure deterministic engine: seeded orders,
  sealed-bid resolution, canonical event log, log hash.
- `game/src/bot-strategies.js` — `decideBid(ctx)` and the bot roster.
- `game/src/replay-log.js` — `exportLog` / `importLog` / `verifyLogHash` /
  `verifyReplay`.
- `game/src/leaderboard.js` — round-robin ratings and version comparison.
- `game/src/arena-ui.js` — all five screens.
- `tests/engine.test.mjs` — engine rule tests: `node --test tests/engine.test.mjs`

## Hand-in

`node main.ts` copies `game/` and `screenshots/` to `/output` (or
`$MAKEFUN_OUTPUT_DIR`) and writes `dossier.json`.

MIT licensed.
