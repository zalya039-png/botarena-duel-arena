// BotArena user interface: arena, replay, leaderboard, version comparison
// and the Bot Lab. Every screen is driven by the real engine in
// duel-engine.js — the animation walks a precomputed match, the replay
// scrubs its canonical event log, and the tables run live tournaments.

import {
  CAPACITY_PER_PLAYING, formatCredits, runMatch,
} from './duel-engine.js';
import { BOT_ROSTER, findBot, makeCustomBot } from './bot-strategies.js';
import { describeEvent, exportLog, importLog, verifyLogHash, verifyReplay } from './replay-log.js';
import { compareVersions, runRoundRobin } from './leaderboard.js';

const $ = (id) => document.getElementById(id);
const credits = (cents) => formatCredits(cents);
const botLabel = (bot) => `${bot.name} ${bot.version}`;

const DEVELOPER_SNIPPET = `// A BotArena bot is one pure function. The engine calls it once per
// order with everything the bot may know — never the rival's bid.
export function decideBid(ctx) {
  const { bot, order, capacity, orderIndex, ordersTotal, rng } = ctx;
  // order: { quantity, unitCostCents, ceilingCents, goods, buyer }
  // Return a price in cents per unit, or null to pass.
  // Valid = above unit cost, at/below ceiling, quantity fits capacity.
  if (order.quantity > capacity) return null;
  const progress = orderIndex / (ordersTotal - 1);
  const markup = bot.params.markup * (1 - bot.params.aggression * progress);
  return Math.round(order.unitCostCents * (1 + markup));
}
// Same seed + same bots => identical event log and log hash.
// Export the log JSON from the Replay screen to prove a result.`;

const RULES_HTML = `
  <b>DUEL RULES</b>
  <span class="rule">12 seeded orders, played <strong>twice</strong></span><span class="dot">·</span>
  <span class="rule">each bot starts every playing with <strong>24 capacity</strong></span><span class="dot">·</span>
  <span class="rule">valid bid = <strong>above unit cost, at/below ceiling, fits capacity</strong></span><span class="dot">·</span>
  <span class="rule"><strong>lowest</strong> valid bid wins</span><span class="dot">·</span>
  <span class="rule">ties go to the <strong>priority seat</strong> (A in playing 1, B in playing 2)</span><span class="dot">·</span>
  <span class="rule">no valid bid = <strong>unfilled</strong>, goes to nobody</span><span class="dot">·</span>
  <span class="rule">most profit credits across both playings wins</span>`;

/* ================= shared helpers ================= */

function fillBotSelect(select, selectedId) {
  select.innerHTML = BOT_ROSTER
    .map((b) => `<option value="${b.id}"${b.id === selectedId ? ' selected' : ''}>${botLabel(b)} — ${b.tagline}</option>`)
    .join('');
}

function avatarSvg(bot, size = 92) {
  const shapes = {
    triangle: '50,8 92,86 8,86',
    circle: null,
    hex: '50,6 88,28 88,72 50,94 12,72 12,28',
    diamond: '50,4 92,50 50,96 8,50',
    square: '14,14 86,14 86,86 14,86',
    pentagon: '50,6 93,38 76,90 24,90 7,38',
  };
  const body = bot.shape === 'circle'
    ? `<circle cx="50" cy="52" r="42" fill="${bot.color}"/>`
    : `<polygon points="${shapes[bot.shape] ?? shapes.hex}" fill="${bot.color}"/>`;
  return `<svg width="${size}" height="${size}" viewBox="0 0 100 100" role="img" aria-label="${botLabel(bot)} avatar">
    <line x1="50" y1="2" x2="50" y2="16" stroke="${bot.accent}" stroke-width="3" stroke-linecap="round"/>
    <circle cx="50" cy="4" r="4" fill="${bot.accent}"/>
    ${body}
    <circle cx="50" cy="52" r="30" fill="rgba(10,14,26,.28)"/>
    <circle cx="39" cy="48" r="6.5" fill="#0a0e1a"/><circle cx="61" cy="48" r="6.5" fill="#0a0e1a"/>
    <circle cx="41" cy="46" r="2.2" fill="${bot.accent}"/><circle cx="63" cy="46" r="2.2" fill="${bot.accent}"/>
    <path d="M38 66 Q50 74 62 66" stroke="#0a0e1a" stroke-width="4" fill="none" stroke-linecap="round"/>
  </svg>`;
}

function showView(name) {
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('active', b.dataset.view === name));
  document.querySelectorAll('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${name}`));
  if (name === 'board' && !boardState.ran) runBoard();
  if (name === 'compare' && !compareState.ran) runCompare();
}

$('tabs').addEventListener('click', (event) => {
  const button = event.target.closest('button[data-view]');
  if (button) showView(button.dataset.view);
});

/* ================= arena ================= */

const arena = {
  match: null,
  playingIdx: 0,   // 0 or 1
  orderIdx: 0,     // 0..11
  phase: 'sealed', // 'sealed' | 'revealed' | 'done'
  timer: null,
};

function arenaBots() {
  return [findBot($('arena-bot-a').value), findBot($('arena-bot-b').value)];
}

function resetArena() {
  stopArenaTimer();
  const [botA, botB] = arenaBots();
  arena.match = runMatch(Number($('arena-seed').value) || 0, botA, botB);
  arena.playingIdx = 0;
  arena.orderIdx = 0;
  arena.phase = 'sealed';
  renderArena();
}

function arenaCursorState() {
  // Capacity / profit per seat at the current cursor, derived from the
  // engine's per-order results (never re-simulated in the UI).
  const { match, playingIdx, orderIdx, phase } = arena;
  const playing = match.playings[playingIdx];
  const resolvedHere = phase === 'done' ? 12 : orderIdx + (phase === 'revealed' ? 1 : 0);
  const last = resolvedHere > 0 ? playing.results[resolvedHere - 1] : null;
  const before = playingIdx === 1 ? match.playings[0].state : null;
  const seat = (key) => ({
    capacity: last ? last[`capacityAfter${key}`] : CAPACITY_PER_PLAYING,
    profitPlaying: last ? last[`profitAfter${key}`] : 0,
    profitTotal: (before ? before[key].profitCents : 0) + (last ? last[`profitAfter${key}`] : 0),
    filled: playing.results.slice(0, resolvedHere).filter((r) => r.winnerSeat === key).length
      + (before ? before[key].filled : 0),
  });
  return { playing, resolvedHere, A: seat('A'), B: seat('B') };
}

function renderBotPanel(el, bot, seatKey, state, prioritySeat) {
  const s = state[seatKey];
  const isWinner = arena.phase === 'done' && arena.match.winnerSeat === seatKey;
  el.className = `bot-panel${isWinner ? ' winner' : ''}`;
  el.style.setProperty('--bot-color', bot.color);
  const cells = Array.from({ length: CAPACITY_PER_PLAYING }, (_, i) =>
    `<i class="${i < s.capacity ? 'full' : ''}"></i>`).join('');
  el.innerHTML = `
    <div class="seat-label">SEAT ${seatKey}${prioritySeat === seatKey ? '<span class="priority-badge">★ TIE PRIORITY</span>' : ''}</div>
    <div class="bot-avatar">${avatarSvg(bot)}</div>
    <div class="bot-name">${bot.name} <span class="ver">${bot.version}</span></div>
    <div class="bot-tag">${bot.tagline}</div>
    <div class="stat-label"><span>Capacity</span><b>${s.capacity} / ${CAPACITY_PER_PLAYING} units</b></div>
    <div class="capacity-bar">${cells}</div>
    <div class="stat-label"><span>Profit · match</span><b>${s.filled} orders won</b></div>
    <div class="profit-big">${credits(s.profitTotal)} <small>CREDITS</small></div>
    <div class="stat-label"><span>This playing</span><b>${credits(s.profitPlaying)} credits</b></div>
    <div class="bot-params">
      <span>markup ${Math.round(bot.params.markup * 100)}%</span>
      <span>reserve ${bot.params.reserve}</span>
      <span>aggression ${bot.params.aggression.toFixed(2)}</span>
      <span>shave ${Math.round(bot.params.ceilingShave * 100)}%</span>
    </div>`;
}

function renderBidCard(el, bot, result, seatKey) {
  const who = `${botLabel(bot)} · seat ${seatKey}`;
  if (arena.phase === 'sealed') {
    el.className = 'bid-card sealed';
    el.innerHTML = `<div class="who">${who}</div><div class="seal">?</div>
      <div class="sealed-text">SEALED BID LOCKED IN</div>`;
    return;
  }
  const bid = seatKey === 'A' ? result.bidA : result.bidB;
  const valid = seatKey === 'A' ? result.validA : result.validB;
  const reason = seatKey === 'A' ? result.reasonA : result.reasonB;
  const won = result.winnerSeat === seatKey;
  el.className = `bid-card${won ? ' won' : valid ? ' lost' : ' invalid'}`;
  const price = bid === null ? 'PASS' : credits(bid);
  const note = won
    ? `★ WINS ORDER · +${credits(result.profitCents)} profit credits`
    : valid
      ? 'valid bid — undercut by rival'
      : `no valid bid — ${reason}`;
  el.innerHTML = `<div class="who">${who}</div>
    <div class="bid-price" style="color:${bot.color}">${price}</div>
    <div class="bid-note">${bid === null ? note : `credits / unit · ${note}`}</div>`;
}

function renderArena() {
  const { match, playingIdx, orderIdx, phase } = arena;
  const state = arenaCursorState();
  const { playing } = state;
  const order = match.orders[Math.min(orderIdx, 11)];
  const result = playing.results[Math.min(orderIdx, 11)];

  $('arena-playing-pill').innerHTML = phase === 'done'
    ? 'Match <b>complete</b>'
    : `Playing <b>${playingIdx + 1} of 2</b> · priority seat <b>${playing.prioritySeat}</b>`;

  renderBotPanel($('panel-a'), match.botA, 'A', state, playing.prioritySeat);
  renderBotPanel($('panel-b'), match.botB, 'B', state, playing.prioritySeat);

  $('order-card').innerHTML = phase === 'done' ? `
      <div class="order-eyebrow">MATCH COMPLETE · SEED ${match.seed}</div>
      <div class="order-title">${match.winnerSeat === null ? '🤝 Draw' : `🏆 ${botLabel(match.winnerSeat === 'A' ? match.botA : match.botB)} wins`}</div>
      <div class="order-sub">${credits(match.totals.A.profitCents)} vs ${credits(match.totals.B.profitCents)} profit credits across both playings</div>
      <div class="order-facts"><div class="fact"><div class="k">Log hash</div><div class="v mono" style="font-size:19px;color:var(--gold)">${match.logHash}</div></div></div>`
    : `
      <div class="order-eyebrow">PLAYING ${playingIdx + 1} · ORDER ${orderIdx + 1} OF 12 · ${order.id}</div>
      <div class="order-title">${order.quantity} × ${order.goods}</div>
      <div class="order-sub">Buyer: ${order.buyer} — lowest valid sealed bid takes the order</div>
      <div class="order-facts">
        <div class="fact"><div class="k">Quantity</div><div class="v">${order.quantity} units</div></div>
        <div class="fact"><div class="k">Unit cost</div><div class="v cost">${credits(order.unitCostCents)}</div></div>
        <div class="fact"><div class="k">Ceiling / unit</div><div class="v ceiling">${credits(order.ceilingCents)}</div></div>
        <div class="fact"><div class="k">Margin room</div><div class="v">${order.ceilingCents > order.unitCostCents ? `+${Math.round((order.ceilingCents / order.unitCostCents - 1) * 100)}%` : 'none'}</div></div>
      </div>`;

  if (phase === 'done') {
    const lastResult = match.playings[1].results[11];
    renderBidCard($('bid-a'), match.botA, lastResult, 'A');
    renderBidCard($('bid-b'), match.botB, lastResult, 'B');
    $('arena-verdict').innerHTML = `Final log hash <span class="gold mono">${match.logHash}</span> — open Replay to verify this exact match from seed ${match.seed}.`;
  } else {
    renderBidCard($('bid-a'), match.botA, result, 'A');
    renderBidCard($('bid-b'), match.botB, result, 'B');
    if (phase === 'sealed') {
      $('arena-verdict').textContent = 'Both bots have bid in secret. Reveal to open the envelopes…';
    } else if (result.unfilled) {
      $('arena-verdict').innerHTML = `<span class="unfilled">UNFILLED</span> — no valid bid, ${order.id} goes to nobody.`;
    } else {
      const winner = result.winnerSeat === 'A' ? match.botA : match.botB;
      $('arena-verdict').innerHTML =
        `<span class="gold">${botLabel(winner)}</span> takes ${order.id} at ${credits(result.winningBidCents)}/unit` +
        `${result.tieBroken ? ' — equal bids, priority seat decides' : ''}.`;
    }
  }

  $('track-title').textContent = `Playing ${playingIdx + 1} sequence · tie priority seat ${playing.prioritySeat}`;
  $('track-hash').textContent = `seed ${match.seed} · log ${match.logHash.slice(0, 8)}…`;
  $('order-track').innerHTML = playing.results.map((r, i) => {
    const resolved = i < state.resolvedHere;
    const cls = !resolved
      ? (i === orderIdx && phase !== 'done' ? 'current' : '')
      : r.unfilled ? 'unfilled' : r.winnerSeat === 'A' ? 'won-a' : 'won-b';
    const mark = !resolved ? '·' : r.unfilled ? '✕' : r.winnerSeat;
    return `<div class="track-cell ${cls}">${r.orderId.replace('ORD-', '')}<span class="cell-win">${mark}</span></div>`;
  }).join('');

  $('arena-play').textContent = arena.timer ? '⏸ Pause' : phase === 'done' ? '↻ Replay duel' : '▶ Play duel';
}

function advanceArena() {
  if (arena.phase === 'done') { resetArena(); return; }
  if (arena.phase === 'sealed') {
    arena.phase = 'revealed';
  } else if (arena.orderIdx < 11) {
    arena.orderIdx += 1;
    arena.phase = 'sealed';
  } else if (arena.playingIdx === 0) {
    arena.playingIdx = 1;
    arena.orderIdx = 0;
    arena.phase = 'sealed';
  } else {
    arena.phase = 'done';
    stopArenaTimer();
  }
  renderArena();
}

function stopArenaTimer() {
  if (arena.timer) { clearInterval(arena.timer); arena.timer = null; }
}

$('arena-play').addEventListener('click', () => {
  if (arena.timer) { stopArenaTimer(); renderArena(); return; }
  if (arena.phase === 'done') resetArena();
  arena.timer = setInterval(advanceArena, Number($('arena-speed').value));
  renderArena();
});
$('arena-step').addEventListener('click', () => { stopArenaTimer(); advanceArena(); });
$('arena-reset').addEventListener('click', resetArena);
$('arena-speed').addEventListener('change', () => {
  if (arena.timer) { stopArenaTimer(); arena.timer = setInterval(advanceArena, Number($('arena-speed').value)); }
});
$('arena-random-seed').addEventListener('click', () => {
  $('arena-seed').value = Math.floor(Math.random() * 900000) + 1000;
  resetArena();
});
for (const id of ['arena-bot-a', 'arena-bot-b', 'arena-seed']) {
  $(id).addEventListener('change', resetArena);
}

/* ================= replay ================= */

const replay = { match: null, log: null };

function renderReplay() {
  const { match, log } = replay;
  if (!match) return;
  $('replay-seed-huge').textContent = match.seed;
  $('replay-hash-huge').textContent = match.logHash;
  $('replay-hash-sub').textContent =
    `${botLabel(match.botA)} (seat A) vs ${botLabel(match.botB)} (seat B) · ${match.events.length} events · ` +
    `${match.winnerSeat === null ? 'draw' : `${botLabel(match.winnerSeat === 'A' ? match.botA : match.botB)} won`} ` +
    `${credits(match.totals.A.profitCents)} – ${credits(match.totals.B.profitCents)} profit credits`;
  const scrub = $('replay-scrub');
  scrub.max = match.events.length - 1;
  if (Number(scrub.value) > match.events.length - 1) scrub.value = 0;
  const names = { A: botLabel(match.botA), B: botLabel(match.botB) };
  $('replay-event-list').innerHTML = match.events.map((e, i) =>
    `<div data-i="${i}"><span class="seq mono">#${String(i).padStart(2, '0')}</span>${describeEvent(e, names)}</div>`).join('');
  renderReplayCursor();
  if (log) $('replay-log-text').value = exportLog(match);
}

function renderReplayCursor() {
  const { match } = replay;
  if (!match) return;
  const i = Number($('replay-scrub').value);
  const names = { A: botLabel(match.botA), B: botLabel(match.botB) };
  $('replay-position').textContent = `event ${i + 1} / ${match.events.length}`;
  $('replay-event-now').textContent = describeEvent(match.events[i], names);
  document.querySelectorAll('#replay-event-list div').forEach((div, j) => {
    div.classList.toggle('at', j === i);
    div.classList.toggle('done', j < i);
  });
  const at = document.querySelector('#replay-event-list div.at');
  if (at) at.scrollIntoView({ block: 'nearest' });
}

function loadReplay() {
  const botA = findBot($('replay-bot-a').value);
  const botB = findBot($('replay-bot-b').value);
  replay.match = runMatch(Number($('replay-seed').value) || 0, botA, botB);
  replay.log = null;
  $('replay-scrub').value = 0;
  $('replay-verify-result').className = 'verify-result';
  renderReplay();
}

function showVerify(ok, message) {
  const el = $('replay-verify-result');
  el.className = `verify-result ${ok ? 'ok' : 'bad'}`;
  el.textContent = `${ok ? '✓' : '✕'} ${message}`;
}

$('replay-load').addEventListener('click', loadReplay);
$('replay-verify').addEventListener('click', () => {
  if (!replay.match) loadReplay();
  const doc = importLog(exportLog(replay.match));
  const result = verifyReplay(doc, findBot);
  showVerify(result.ok, `${result.reason} Hash ${replay.match.logHash} recomputed from seed ${replay.match.seed}.`);
});
$('replay-export').addEventListener('click', () => {
  if (!replay.match) loadReplay();
  $('replay-log-text').value = exportLog(replay.match);
  $('replay-log-text').select();
});
$('replay-download').addEventListener('click', () => {
  if (!replay.match) loadReplay();
  const blob = new Blob([exportLog(replay.match)], { type: 'application/json' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `botarena-seed-${replay.match.seed}-${replay.match.logHash}.json`;
  link.click();
  URL.revokeObjectURL(link.href);
});
$('replay-import').addEventListener('click', () => {
  try {
    const doc = importLog($('replay-log-text').value);
    const result = verifyReplay(doc, findBot);
    if (!result.ok) { showVerify(false, result.reason); return; }
    replay.match = result.match;
    replay.log = doc;
    $('replay-bot-a').value = doc.botA;
    $('replay-bot-b').value = doc.botB;
    $('replay-seed').value = doc.seed;
    $('replay-scrub').value = 0;
    renderReplay();
    showVerify(true, `Imported log verified — hash ${doc.logHash} matches a fresh run of seed ${doc.seed}.`);
  } catch (err) {
    showVerify(false, err.message);
  }
});
$('replay-scrub').addEventListener('input', renderReplayCursor);
$('replay-prev').addEventListener('click', () => {
  $('replay-scrub').value = Math.max(0, Number($('replay-scrub').value) - 1);
  renderReplayCursor();
});
$('replay-next').addEventListener('click', () => {
  $('replay-scrub').value = Math.min(replay.match.events.length - 1, Number($('replay-scrub').value) + 1);
  renderReplayCursor();
});
$('replay-event-list').addEventListener('click', (event) => {
  const div = event.target.closest('div[data-i]');
  if (div) { $('replay-scrub').value = div.dataset.i; renderReplayCursor(); }
});

/* ================= leaderboard ================= */

const boardState = { ran: false };

function runBoard() {
  const seeds = Number($('board-seeds').value);
  const started = performance.now();
  const { standings, matchesPlayed } = runRoundRobin(BOT_ROSTER, { seedsPerPairing: seeds, baseSeed: 1000 });
  const ms = Math.round(performance.now() - started);
  boardState.ran = true;
  $('board-summary').innerHTML =
    `<b>${matchesPlayed.toLocaleString()}</b> matches · ${seeds} seeds/pairing · computed live in ${ms} ms`;
  $('board-table-wrap').innerHTML = `
    <table class="standings">
      <thead><tr>
        <th>#</th><th>Bot</th><th>Rating</th><th>Win rate</th><th>W–D–L</th>
        <th>Avg profit / match</th><th>Avg orders won</th><th>Style</th>
      </tr></thead>
      <tbody>${standings.map((row, i) => `
        <tr>
          <td class="rank">${i + 1}</td>
          <td><span class="bot-chip"><span class="bot-dot" style="background:${row.bot.color};color:${row.bot.color}"></span>${botLabel(row.bot)}</span></td>
          <td class="rating">${row.rating}</td>
          <td><span class="winbar"><i style="width:${Math.round(row.winRate * 100)}%"></i></span>${Math.round(row.winRate * 100)}%</td>
          <td>${row.wins}–${row.draws}–${row.losses}</td>
          <td>${credits(row.avgProfitCents)} credits</td>
          <td>${row.avgFilled.toFixed(1)} / 24</td>
          <td style="color:var(--muted);font-size:13px">${row.bot.tagline}</td>
        </tr>`).join('')}
      </tbody>
    </table>`;
}

$('board-run').addEventListener('click', runBoard);

/* ================= compare versions ================= */

const compareState = { ran: false };

function deltaChart(result) {
  const width = 1160;
  const height = 172;
  const mid = height / 2;
  const maxAbs = Math.max(1000, ...result.perSeed.map((s) => Math.abs(s.deltaCents)));
  const barW = width / result.perSeed.length;
  const bars = result.perSeed.map((s, i) => {
    const h = Math.max(2, (Math.abs(s.deltaCents) / maxAbs) * (mid - 18));
    const y = s.deltaCents >= 0 ? mid - h : mid;
    const fill = s.deltaCents >= 0 ? '#2ee6a8' : '#ff5470';
    return `<rect x="${(i * barW + 1).toFixed(1)}" y="${y.toFixed(1)}" width="${(barW - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${fill}" opacity="0.88"><title>seed ${s.seed}: ${s.deltaCents >= 0 ? '+' : ''}${credits(s.deltaCents)} credits</title></rect>`;
  }).join('');
  return `<svg class="delta-chart" viewBox="0 0 ${width} ${height}" role="img" aria-label="Per-seed profit delta chart">
    <line x1="0" y1="${mid}" x2="${width}" y2="${mid}" stroke="#2a3763" stroke-width="1.5"/>
    ${bars}
    <text x="6" y="18" fill="#2ee6a8" font-size="13" font-weight="700">▲ ${botLabel(result.botNew)} ahead</text>
    <text x="6" y="${height - 8}" fill="#ff8fa5" font-size="13" font-weight="700">▼ ${botLabel(result.botOld)} ahead</text>
    <text x="${width - 6}" y="18" fill="#64719c" font-size="12" text-anchor="end">one bar per seed · profit delta in credits</text>
  </svg>`;
}

function runCompare() {
  const botOld = findBot($('compare-old').value);
  const botNew = findBot($('compare-new').value);
  const seedCount = Number($('compare-seeds').value);
  const result = compareVersions(botOld, botNew, { seedCount, baseSeed: 5000 });
  compareState.ran = true;
  const verdict = result.avgDeltaCents > 0
    ? `${botLabel(botNew)} earns ${credits(result.avgDeltaCents)} more profit credits per match on average.`
    : result.avgDeltaCents < 0
      ? `${botLabel(botNew)} earns ${credits(-result.avgDeltaCents)} fewer profit credits per match — this tuning did not pay off head-to-head.`
      : 'Dead even on average profit.';
  $('compare-out').innerHTML = `
    <div class="compare-stats">
      <div class="compare-stat"><div class="k">${botLabel(botOld)} wins</div><div class="v" style="color:#ff8fa5">${result.winsOld}</div></div>
      <div class="compare-stat"><div class="k">${botLabel(botNew)} wins</div><div class="v" style="color:var(--mint)">${result.winsNew}</div></div>
      <div class="compare-stat"><div class="k">Avg profit · old → new</div><div class="v">${credits(result.avgProfitOldCents)} → ${credits(result.avgProfitNewCents)}</div></div>
      <div class="compare-stat"><div class="k">Avg delta / match</div><div class="v" style="color:${result.avgDeltaCents >= 0 ? 'var(--mint)' : '#ff8fa5'}">${result.avgDeltaCents >= 0 ? '+' : ''}${credits(result.avgDeltaCents)}</div></div>
    </div>
    <div class="card" style="padding:14px 18px">
      <div style="font-weight:800;margin-bottom:6px">${botLabel(botOld)} vs ${botLabel(botNew)} across ${seedCount} seeds
        <span style="color:var(--muted);font-weight:600">— ${verdict}</span></div>
      ${deltaChart(result)}
      <details style="margin-top:8px">
        <summary style="cursor:pointer;color:var(--muted);font-size:13px;font-weight:700">Per-seed results (${seedCount})</summary>
        <div style="max-height:220px;overflow:auto;margin-top:8px">
          <table class="standings"><thead><tr><th>Seed</th><th>${botLabel(botOld)}</th><th>${botLabel(botNew)}</th><th>Delta</th><th>Log hash</th></tr></thead>
          <tbody>${result.perSeed.map((s) => `<tr>
            <td class="mono">${s.seed}</td><td>${credits(s.profitOldCents)}</td><td>${credits(s.profitNewCents)}</td>
            <td style="color:${s.deltaCents >= 0 ? 'var(--mint)' : '#ff8fa5'}">${s.deltaCents >= 0 ? '+' : ''}${credits(s.deltaCents)}</td>
            <td class="mono" style="color:var(--faint);font-size:12px">${s.logHash}</td></tr>`).join('')}
          </tbody></table>
        </div>
      </details>
    </div>`;
}

$('compare-run').addEventListener('click', runCompare);

/* ================= bot lab ================= */

function labParams() {
  return {
    markup: Number($('lab-markup').value) / 100,
    reserve: Number($('lab-reserve').value),
    aggression: Number($('lab-aggression').value) / 100,
    ceilingShave: Number($('lab-shave').value) / 100,
  };
}

function refreshLabOutputs() {
  const p = labParams();
  $('lab-markup-out').textContent = `${Math.round(p.markup * 100)}%`;
  $('lab-reserve-out').textContent = `${p.reserve} units`;
  $('lab-aggression-out').textContent = p.aggression.toFixed(2);
  $('lab-shave-out').textContent = `${Math.round(p.ceilingShave * 100)}%`;
}

for (const id of ['lab-markup', 'lab-reserve', 'lab-aggression', 'lab-shave']) {
  $(id).addEventListener('input', refreshLabOutputs);
}

$('lab-run').addEventListener('click', () => {
  const labBot = makeCustomBot(labParams());
  const opponent = findBot($('lab-opponent').value);
  const seed = Number($('lab-seed').value) || 0;
  const match = runMatch(seed, labBot, opponent);
  const won = match.winnerSeat === 'A';
  $('lab-result').innerHTML = `
    <div class="big">${match.winnerSeat === null ? '🤝 Draw' : won ? '🏆 Lab Bot wins!' : `${botLabel(opponent)} wins`}</div>
    <p>Seed <b class="mono">${match.seed}</b> · Lab Bot <b>${credits(match.totals.A.profitCents)}</b> vs
       ${botLabel(opponent)} <b>${credits(match.totals.B.profitCents)}</b> profit credits ·
       orders won ${match.totals.A.filled} – ${match.totals.B.filled}.</p>
    <p style="color:var(--muted)">Playing 1: ${credits(match.playings[0].state.A.profitCents)} – ${credits(match.playings[0].state.B.profitCents)} ·
       Playing 2 (priority swapped): ${credits(match.playings[1].state.A.profitCents)} – ${credits(match.playings[1].state.B.profitCents)}.</p>
    <p>Log hash <span class="mono" style="color:var(--gold)">${match.logHash}</span> — this exact duel replays from the seed.</p>`;
});

$('lab-sweep').addEventListener('click', () => {
  const labBot = makeCustomBot(labParams());
  const opponent = findBot($('lab-opponent').value);
  let wins = 0;
  let losses = 0;
  let draws = 0;
  let profitLab = 0;
  let profitOpp = 0;
  for (let s = 0; s < 60; s++) {
    const match = runMatch(20000 + s * 31337, labBot, opponent);
    if (match.winnerSeat === 'A') wins += 1;
    else if (match.winnerSeat === 'B') losses += 1;
    else draws += 1;
    profitLab += match.totals.A.profitCents;
    profitOpp += match.totals.B.profitCents;
  }
  $('lab-result').innerHTML = `
    <div class="big">60-seed sweep vs ${botLabel(opponent)}</div>
    <p>Lab Bot won <b>${wins}</b>, lost <b>${losses}</b>, drew <b>${draws}</b>.</p>
    <p>Average profit: Lab Bot <b>${credits(profitLab / 60)}</b> vs ${botLabel(opponent)}
       <b>${credits(profitOpp / 60)}</b> credits per match.</p>
    <p style="color:var(--muted)">Try raising aggression if capacity is left over, or markup if you win orders too cheaply.</p>`;
});

/* ================= boot + screenshot presets ================= */

function boot() {
  fillBotSelect($('arena-bot-a'), 'vex-v3');
  fillBotSelect($('arena-bot-b'), 'mira-v2');
  fillBotSelect($('replay-bot-a'), 'vex-v3');
  fillBotSelect($('replay-bot-b'), 'mira-v2');
  fillBotSelect($('compare-old'), 'vex-v1');
  fillBotSelect($('compare-new'), 'vex-v3');
  fillBotSelect($('lab-opponent'), 'mira-v2');
  $('rules-strip').innerHTML = RULES_HTML;
  $('compare-snippet').textContent = DEVELOPER_SNIPPET;
  $('lab-snippet').textContent = DEVELOPER_SNIPPET;
  refreshLabOutputs();
  resetArena();
  loadReplay();

  // Screenshot presets (?shot=arena|replay|board|compare&seed=N): the real
  // UI and engine, parked in a deterministic, representative state.
  const params = new URLSearchParams(location.search);
  const shot = params.get('shot');
  const seed = params.get('seed');
  if (seed !== null) {
    $('arena-seed').value = seed;
    $('replay-seed').value = seed;
    resetArena();
    loadReplay();
  }
  if (shot === 'arena') {
    // Mid-duel: eight orders of playing 1 resolved, ninth sealed.
    arena.orderIdx = 8;
    arena.phase = 'sealed';
    renderArena();
  } else if (shot === 'replay') {
    showView('replay');
    $('replay-scrub').value = Math.floor(replay.match.events.length * 0.55);
    renderReplayCursor();
    const doc = importLog(exportLog(replay.match));
    showVerify(verifyLogHash(doc), `Hash verified — seed ${replay.match.seed} re-runs to the identical log.`);
    $('replay-export').click();
    window.getSelection()?.removeAllRanges();
    document.activeElement?.blur();
  } else if (shot === 'board') {
    showView('board');
  } else if (shot === 'compare') {
    showView('compare');
  }
}

boot();
