// Étude: the app. Views and flow; the listening, arranging and engraving live in their own files.
import { SHELF, SONGBOOK } from './library.js';
import { makeScore, measureCount, measureStart, measureIndex, scoreEnd, events as scoreEvents, qnToSec, EPS, bars as barsOf, beatOf } from './score.js';
import { readMusicXML, writeMusicXML } from './musicxml.js';
import { parseMidi, writeMidi } from './midi.js';
import { readMxl } from './zip.js';
import { arrange, LEVELS, isMonophonic } from './arranger/arrange.js';
import { detectKey } from './arranger/analysis.js';
import { rateScore } from './arranger/difficulty.js';
import { assignFingering } from './arranger/fingering.js';
import { WaitFollower, TimedFollower, FreeFollower, alignOffline } from './follower.js';
import { summarize, measureLabel } from './feedback.js';
import { ScoreView } from './notation.js';
import { Stage, HAND } from './stage.js';
import { MicInput, MidiInput, VirtualInput, decodeFile, openMic, resample } from './audio-input.js';
import { synth } from './synth.js';
import { Store } from './store.js';
import { STAGES, unlockedStages, nextCard, explain, cardXML, readingStats } from './reading.js';
import { estimateA4 } from './detector.js';
import { noteName, keyName, uid, median } from './music.js';
import { MAQAMAT, IQAAT, maqamById, maqamExercise, spellMaqam, tuningOf, hasQuarterTones, pianoSubstitute, fromQ24 } from './maqam.js';
import { findEngine, engine, analyseSong, stemURL, transcribeTake, wav } from './local.js';
import { partsToScore, melodyFromAudio } from './song.js';
import { revise } from './second.js';
import { hearAll } from './offline.js';
import { buildSession } from './session.js';
import { fiveFinger, scale, rhythmDrill } from './drills.js';
import { Game } from './game.js';
import { coachVoice, takeFacts, explainTake, ask } from './coach.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const pct = (x) => (x === null || x === undefined || Number.isNaN(x) ? '–' : Math.round(x * 100) + '%');
const icon = (id) => `<svg class="i"><use href="#i-${id}"/></svg>`;
const gradeColor = (g) => (g === null || g === undefined ? '' : g >= 0.9 ? '#74dba0' : g >= 0.7 ? '#c3d46a' : g >= 0.45 ? '#f2b45c' : '#ff6b6b');
let toastT; const toast = (t, ms = 3200) => { $('toast').textContent = t; $('toast').classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), ms); };
const store = await new Store().init(), S = () => store.state.settings, save = (k, v) => { S()[k] = v; store.save(); };
store.onchange = () => { applySettings(); route(); };

// ============================================================ pieces
const mineOf = (p) => ({ id: p.id, title: p.title, composer: p.composer, ar: p.meta?.song ? SONGBOOK.find((x) => x.id === p.meta.song)?.ar : null, level: p.level, mine: true, at: p.meta?.at ?? 0, load: async () => makeScore(p) });
const allPieces = () => [...[...store.pieces].map(mineOf).sort((a, b) => b.at - a.at), ...SHELF];
const findPiece = (id) => allPieces().find((p) => p.id === id);
const current = () => findPiece(store.state.lastPiece) ?? findPiece('lib-ode') ?? allPieces()[0];
const lengths = new Map(); async function barCount(p) { if (p.bars) return p.bars; if (!lengths.has(p.id)) lengths.set(p.id, measureCount(await p.load())); return lengths.get(p.id); }

// Cover art is drawn from the piece's own title, so each has a face you can recognise.
const INKS = [['#e9c46a', '#8f1d2c', '#23395b'], ['#d9e2dc', '#2f6f73', '#ff7a45'], ['#f1c5a8', '#7d2e4a', '#24345c'], ['#b9cfe4', '#1f2f57', '#dcae62'], ['#e7d3b0', '#472338', '#c44d2d']];
function cover(p) {
  let h = 7; for (const c of p.title) h = (h * 31 + c.charCodeAt(0)) >>> 0; const r = () => ((h = (h * 1103515245 + 12345) >>> 0) >>> 8) / 16777216, [bg, a, b] = INKS[Math.floor(r() * 5)], k = p.ar || /maqam/i.test(p.title) ? 4 : [...p.title].reduce((x, c) => x + c.charCodeAt(0), p.title.length) % 5; let art = '';
  if (k === 0) for (let i = 0; i < 9; i++) art += `<circle cx="${20 + r() * 80}" cy="${20 + r() * 64}" r="${6 + r() * 26}" fill="${i % 2 ? a : b}" opacity="${0.35 + r() * 0.5}"/>`;
  if (k === 1) for (let i = 0; i < 9; i++) art += `<path d="M0 ${14 + i * 10} C 30 ${14 + i * 10 - 20 * r()} 80 ${14 + i * 10 + 26 * r()} 120 ${10 + i * 11}" fill="none" stroke="${i % 3 ? a : b}" stroke-width="${2 + r() * 5}"/>`;
  if (k === 2) for (let i = 0; i < 12; i++) art += `<rect x="${i * 10}" y="${8 + r() * 50}" width="8.500" height="${30 + r() * 60}" fill="${i % 3 ? a : b}"/>`;
  if (k === 3) { const n = 5 + Math.floor(r() * 4); for (let i = n; i > 0; i--) art += `<path d="M60 108 m-${i * 11} 0 a${i * 11} ${i * 11} 0 0 1 ${i * 22} 0z" fill="${i % 2 ? a : i % 3 ? bg : b}"/>`; }
  if (k === 4) for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) { const X = x * 34 + (y % 2) * 17, Y = 6 + y * 30; art += `<g transform="translate(${X} ${Y})" fill="none" stroke="${(x + y) % 2 ? a : b}" stroke-width="3"><rect x="-10" y="-10" width="20" height="20"/><rect x="-10" y="-10" width="20" height="20" transform="rotate(45)"/></g>`; }
  const t = p.title.replace(/\s*\((BWV|WoO|level)[^)]*\)/, ''); return `<button class="cover${p.slot ? ' slot' : ''}" data-${p.slot ? 'slot' : 'id'}="${esc(p.id)}" aria-label="${p.slot ? `Add your recording of ${esc(p.title)}` : `Practise ${esc(p.title)}`}"><svg viewBox="0 0 120 160" preserveAspectRatio="xMidYMin slice" aria-hidden="true"><rect width="120" height="160" fill="${bg}"/>${art}</svg><span class="t">${p.ar ? `<span class="ar" lang="ar" dir="rtl">${p.ar}</span>` : ''}<b>${esc(t)}</b><i>${esc((p.composer || '').replace(/ · .*/, '')) || '&nbsp;'}</i></span></button>`;
}

// ============================================================ routing
const VIEWS = ['home', 'practice', 'pieces', 'maqam', 'read', 'progress', 'piano'];
function route() {
  let v = location.hash.slice(1); if (v === 'settings') v = 'piano'; if (!VIEWS.includes(v)) v = 'home';
  for (const x of VIEWS) $('v-' + x).classList.toggle('on', x === v);
  document.querySelectorAll('.nav a.tab').forEach((a) => a.setAttribute('aria-current', a.getAttribute('href') === '#' + v ? 'page' : 'false'));
  if (v !== 'practice') { stopRun(true); stopPlayback(); closeAll(); } if (v !== 'home') { ghost.stop(); room?.setActive(false); } if (v !== 'read') stopReadMic(); if (v !== 'piano') { stopTest(); stopCamera(); } if (v !== 'maqam') { stopIqa(); mq.stop?.(); }
  if (v !== 'practice' && v !== 'maqam') synth.setTuning(null); view = v;
  ({ home: renderHome, pieces: renderPieces, maqam: renderMaqam, read: enterRead, progress: renderProgress, piano: renderPiano, practice: enterPractice })[v]?.(); scrollTo(0, 0);
}
let view = 'home'; addEventListener('hashchange', route); const go = (h) => { if (location.hash === '#' + h) route(); else location.hash = '#' + h; };

function seg(id, value, onPick) { const el = $(id), set = (v) => el.querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.v === v))); set(value); el.addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) { set(b.dataset.v); onPick(b.dataset.v); } }); return set; }

// ============================================================ home: the instrument
let room = null, roomTried = false;
async function openRoom() {
  if (roomTried) return room; roomTried = true;
  try {
    const { Instrument3D } = await import('./instrument3d.js'); await document.fonts?.load('600 40px Fraunces').catch(() => {});
    room = new Instrument3D($('room3d'), { onKey: (m) => { ghost.pause(); virtual.press(m); }, onKeyUp: (m) => virtual.release(m), onStop: (s) => { synth.setStop(s); save('stop', s); toast({ piano: 'Piano', harmonium: 'Harmonium: pump the treadles', harpsichord: 'Harpsichord' }[s]); }, onSheet: () => openPractice(current().id) }); room.setStop(S().stop ?? 'piano');
  } catch (e) { console.warn('3D unavailable', e); $('room3d').style.background = 'radial-gradient(80% 90% at 72% 40%,#4a2a24,#100a10)'; document.querySelector('.hint3d').hidden = true; }
  return room;
}
// The instrument plays your piece by itself while nobody is at it. Silent until asked.
const ghost = {
  on: false, loud: false, id: null, async start(p) { if (matchMedia('(prefers-reduced-motion: reduce)').matches && !this.loud) return; this.stop(); this.on = true; const tk = (this.tk = {}), s = await p.load(); if (this.tk !== tk || !this.on) return; const b = barsOf(s), end = b[Math.min(b.length - 1, 23)], ns = s.notes.filter((n) => n.start < end.start + end.len), spq = 60 / s.tempo; let i = 0, t0 = performance.now() + 700; synth.setTuning(hasQuarterTones(s.notes) ? tuningOf(s.notes) : null);
    const tick = () => { if (this.tk !== tk || !this.on) return; if (this.hush && performance.now() < this.hush) t0 += 60; else { const q = (performance.now() - t0) / 1000 / spq; while (i < ns.length && ns[i].start <= q) { const n = ns[i++], v = n.hand === 'R' ? 0.62 : 0.42; room?.press(n.midi, { hand: n.hand, dur: Math.max(0.12, n.dur * spq * 0.9), vel: v }); if (this.loud) synth.note(n.midi, synth.now(), n.dur * spq, v); } if (i >= ns.length && q > end.start + end.len + 2) { i = 0; t0 = performance.now(); } } this.timer = setTimeout(tick, 16); }; tick(); },
  pause() { this.hush = performance.now() + 4000; }, stop() { this.on = false; this.tk = null; clearTimeout(this.timer); if (this.loud) synth.stopAll(); this.setLoud(false); }, setLoud(v) { this.loud = v; $('ghostBtn').setAttribute('aria-pressed', String(v)); $('ghostBtn').lastElementChild.textContent = v ? 'Quiet please' : 'Hear it play'; },
};
$('ghostBtn').onclick = () => { const v = !ghost.loud; if (!v) synth.stopAll(); else synth.ensure(); ghost.setLoud(v); if (v && !ghost.on) { ghost.start(current()); ghost.setLoud(true); } };

let plan = [], planFor = null;
async function renderHome() {
  const h = new Date().getHours(), p = current(), st = store.streak(), mins = store.minutesByDay(1)[0].minutes; $('greet').textContent = h < 5 ? 'Still up?' : h < 12 ? 'Good morning.' : h < 18 ? 'Good afternoon.' : 'Good evening.';
  $('homeStreak').textContent = st.current; $('todayMin').textContent = Math.round(mins); let mastered = 0; for (const pm of Object.values(store.state.mastery)) for (const g of Object.values(pm.both ?? {})) if (g.grade >= 0.9) mastered++; $('homeBars').textContent = mastered;
  $('homeShelf').innerHTML = [...allPieces().filter((x) => x.mine).slice(0, 3), ...['lib-helwa', 'lib-lamma-bada', 'lib-ode', 'lib-gymnopedie', 'lib-fur-elise', 'lib-prelude-c', 'lib-clair'].map(findPiece)].slice(0, 6).map((x) => `<div class="piece">${cover(x)}</div>`).join(''); const c = store.calibration; $('qPianoSub').textContent = c.a4 ? `Tuned to yours: A = ${c.a4.toFixed(1)} Hz` : 'A one-minute tuning check';
  openRoom().then((r) => { if (view === 'home' && r) { r.setActive(true); r.setSheet(p.title, p.composer); if (!ghost.on) ghost.start(p); } });
  const s = await p.load(); if (view !== 'home') return; const key = p.id + store.state.sessions.length; if (planFor !== key) { plan = buildSession(store, p, s); planFor = key; }
  const total = plan.reduce((a, x) => a + x.minutes, 0); $('say').textContent = mins >= S().goalMinutes ? `You have done today’s ${S().goalMinutes} minutes. Anything more is for pleasure.` : `${p.title}. ${total} minutes, planned from your last sessions.`; if (!store.state.sessions.length) $('say').textContent = `Begin with ${p.title}. About ${total} minutes, one step at a time.`;
  $('plan').innerHTML = plan.map((x) => `<li>${icon({ drill: 'hand', bars: 'play', read: 'read', run: 'play', listen: 'hear' }[x.kind])}<span>${esc(x.title)}</span><span class="m">${x.minutes} min</span></li>`).join('');
}
$('homeShelf').onclick = $('pieceRows').onclick = null;
let forSong = null; document.addEventListener('click', (e) => { const c = e.target.closest('.cover'); if (c?.dataset.slot) { forSong = SONGBOOK.find((x) => x.id === c.dataset.slot); $('importFile').click(); return; } if (c) openPractice(c.dataset.id); });
$('qAdd').onclick = () => go('pieces'); $('qMaqam').onclick = () => go('maqam'); $('qPiano').onclick = () => go('piano');

// ============================================================ session
const sess = { steps: null, i: 0 };
$('goSession').onclick = () => { synth.ensure(); if (plan.length) { sess.steps = plan.map((x) => ({ ...x })); sess.i = 0; runStep(); } else openPractice(current().id); };
async function runStep() {
  const x = sess.steps?.[sess.i]; if (!x) { endSession(true); return; } const p = findPiece(x.piece) ?? current(); closeAll();
  if (x.kind === 'read') { go('read'); toast('A few note cards. Come back with Next.'); paintSession(); return; }
  if (x.kind === 'drill') { const s = await p.load(); let d; if (x.drill === 'bar') d = rhythmDrill(s, x.bar); else if (x.drill === 'maqam') d = makeScore({ ...maqamExercise(s.meta.maqam.id), id: 'drill-maqam' }); else d = new Date().getDate() % 2 ? fiveFinger(s.fifths, s.mode) : scale(s.fifths, s.mode); await openScore(d, { mode: 'wait', hands: 'both' }); }
  else await openPractice(p.id, { bars: x.bars, hands: x.hands, mode: x.mode, ladder: x.ladder }); paintSession(); if (x.kind === 'listen') startPlayback();
}
function paintSession() { const on = !!sess.steps; $('sessionBar').hidden = !on; $('rNext').hidden = !on; if (!on) return; const x = sess.steps[sess.i]; $('sDots').innerHTML = sess.steps.map((_, i) => `<i class="${i < sess.i ? 'ok' : i === sess.i ? 'on' : ''}"></i>`).join(''); $('sTitle').textContent = x.title; $('sWhy').textContent = x.why; $('sNext').textContent = sess.i === sess.steps.length - 1 ? 'Finish' : 'Next'; if (view === 'read') { $('stageLine').innerHTML = '<button class="primary" id="sBack">Done reading, next step</button>'; $('sBack').onclick = nextStep; } }
function nextStep() { if (!sess.steps) return; sess.i++; runStep(); } function endSession(done) { sess.steps = null; paintSession(); planFor = null; if (done) { go('home'); toast('That was today’s session. Well played.'); } }
$('sNext').onclick = $('rNext').onclick = nextStep; $('sEnd').onclick = () => endSession(false);

// ============================================================ practice
const P = { score: null, orig: null, id: null, view: new ScoreView($('scoreBox'), { zoom: 0.95 }), follower: null, input: null, running: false, playing: false, mode: S().mode, hands: S().hands, hint: S().hint, qt: S().quarter ?? 'retune', bars: [0, 0], win: null, tempo: 90, log: [] };
const stage = new Stage($('stage'), { fall: 0.6, onPress: (m) => virtual.press(m), onRelease: (m) => virtual.release(m) });
const virtual = new VirtualInput({ onFrame: (f) => onFrame(f) }).attach();
const setMode = seg('modeSeg', P.mode, (v) => { P.mode = v; save('mode', v); stopRun(true); paintDock(); }), setHands = seg('handSeg', P.hands, (v) => { P.hands = v; save('hands', v); stopRun(true); showHints(0); dimOther(); });
seg('hintSeg', P.hint, (v) => { P.hint = v; save('hint', v); showHints(P.follower?.i ?? 0); }); seg('kbSeg', S().kbMode ?? 'fit', (v) => { save('kbMode', v); fitKeyboard(); });
const setQt = seg('qtSeg', P.qt, (v) => { P.qt = v; save('quarter', v); openScore(P.orig, { keep: true }); });
const setView = seg('viewSeg', S().view ?? (innerWidth < 620 ? 'light' : 'both'), (v) => { save('view', v); layout(); });
function layout() { const v = S().view ?? (innerWidth < 620 ? 'light' : 'both'); setView(v); $('pbody').dataset.view = v; const con = v === 'concert'; if (con !== !!stage.road) { stopRun(true); stage.road = con; } $('hud').hidden = !con; if (con) resetHud(); $('modeBtn').disabled = con; stage.setFall(v === 'score' ? 0 : v === 'both' ? 0.55 : 0.74); fitSpan(); if (v !== 'light' && !con) requestAnimationFrame(() => renderScore()); paintDock(); idle(); }
// Fast music falls from closer up, so a sixteenth is never a sliver.
function fitSpan() { if (!P.score) return; const [a, b] = [range().from, range().to], d = P.score.notes.filter((n) => n.start >= a && n.start < b).map((n) => n.dur).sort((x, y) => x - y), short = d[Math.floor(d.length * 0.2)] ?? 1; stage.span = Math.max(1.8, Math.min(8, ((stage.ky || 200) * Math.max(0.2, short)) / 22)); stage.kick(); }
$('loop').checked = !!S().loop; $('loop').onchange = () => { save('loop', $('loop').checked); if ($('loop').checked && P.ladder) { P.ladder = null; $('ladder').checked = false; } paintDock(); };
$('ladder').onchange = () => { P.ladder = $('ladder').checked ? { k: 0 } : null; if (P.ladder) { P.mode = 'timed'; setMode('timed'); if ($('loop').checked) { $('loop').checked = false; save('loop', false); } } paintDock(); };
$('band').checked = !!S().band; $('band').onchange = () => save('band', $('band').checked);
$('backing').checked = S().backing !== false; $('backing').onchange = () => save('backing', $('backing').checked);
$('beatSel').innerHTML = '<option value="click">Metronome</option><option value="none">Silent count, no click</option>' + Object.entries(IQAAT).map(([k, r]) => `<option value="${k}">${esc(r.name)} · ${r.time.join('/')}</option>`).join(''); $('beatSel').onchange = () => { P.beat = $('beatSel').value; };
const LAD = [0.5, 0.6, 0.7, 0.8, 0.9, 1], tempoNow = () => (P.ladder ? Math.round(P.score.tempo * LAD[P.ladder.k]) : P.tempo);
function bump(d) { stopRun(true); stopPlayback(); P.tempo = Math.max(24, Math.min(220, Math.round((P.tempo + d) / 2) * 2)); if (P.ladder) { P.ladder = null; $('ladder').checked = false; } paintDock(); } for (const [id, d] of [['slower', -4], ['faster', 4]]) { let t, r; const el = $(id); el.onclick = () => bump(d); el.onpointerdown = () => { t = setTimeout(() => { r = setInterval(() => bump(d), 90); }, 450); }; el.onpointerup = el.onpointerleave = el.onpointercancel = () => { clearTimeout(t); clearInterval(r); }; }
function paintDock() { if (!P.score) return; $('tempoOut').textContent = Math.round(tempoNow()); $('modeBtnTxt').textContent = stage.road ? 'On the beat' : P.ladder ? 'Speed ladder' : (S().loop ? 'Loop · ' : '') + ({ wait: 'Waits for you', timed: 'Keeps time', free: 'Your own pace' }[P.mode]); }
$('modeBtn').onclick = $('optBtn').onclick = () => { $('drawer').classList.add('on'); $('scrim').classList.add('on'); $('drawer').setAttribute('aria-hidden', 'false'); };
function closeAll() { for (const id of ['drawer', 'report']) { $(id).classList.remove('on'); $(id).setAttribute('aria-hidden', 'true'); } $('scrim').classList.remove('on'); stopBack(); coachAbort?.abort(); }
$('drawerClose').onclick = $('scrim').onclick = $('reportClose').onclick = closeAll; addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAll(); if (e.code === 'Space' && view === 'practice' && !/input|textarea|select|button/i.test(e.target.tagName)) { e.preventDefault(); $('playBtn').click(); } });
const cue = (a, b = '') => { $('cue').children[0].textContent = a; $('cue').children[1].textContent = b; };

let backingNode = null;
function stopBacking() { if (!backingNode) return; try { backingNode.stop(); } catch { /* ended */ } backingNode = null; }
function startBacking(t0, rFrom, rTo, tempo) {
  stopBacking();
  if (!P.backingBuf || S().backing === false) return;
  const ctx = synth.ensure(), bMeta = P.score?.meta?.backing ?? {}, baseBpm = bMeta.bpm || P.score.tempo || 90;
  const rate = Math.max(0.4, Math.min(2.2, tempo / baseBpm));
  const beatToSec = (qn) => {
    const beats = bMeta.beats, shift = bMeta.beatShift ?? 0, b = qn + shift;
    if (beats?.length >= 2) {
      if (b <= 0) return Math.max(0, beats[0] + b * (beats[1] - beats[0]));
      const i = Math.floor(b);
      if (i < beats.length - 1) return beats[i] + (b - i) * (beats[i + 1] - beats[i]);
      const p = beats[beats.length - 1] - beats[beats.length - 2];
      return beats[beats.length - 1] + (b - (beats.length - 1)) * p;
    }
    return qnToSec(P.score, qn, baseBpm);
  };
  const off = Math.max(0, beatToSec(rFrom));
  if (off >= P.backingBuf.duration - 0.1) return;
  const durAudio = Math.max(0.2, Math.min(P.backingBuf.duration - off, beatToSec(rTo) - off + 0.5));
  const src = ctx.createBufferSource(), g = ctx.createGain();
  src.buffer = P.backingBuf; src.playbackRate.value = rate; g.gain.value = 0.65;
  src.connect(g).connect(ctx.destination);
  src.start(Math.max(ctx.currentTime, t0), off, durAudio);
  backingNode = src;
  src.onended = () => { if (backingNode === src) backingNode = null; };
}
async function loadBackingFor(pid) {
  P.backingBuf = null; $('backingOpt').hidden = true;
  if (!pid) return;
  const blob = await store.loadAudio(pid);
  if (!blob || P.id !== pid) return;
  $('backingOpt').hidden = false;
  try {
    const ab = blob instanceof ArrayBuffer ? blob : await blob.arrayBuffer();
    const buf = await synth.ensure().decodeAudioData(ab.slice(0));
    if (P.id === pid) P.backingBuf = buf;
  } catch (e) { console.warn('Could not decode backing track', e); }
}

async function openPractice(id, o = {}) { const p = findPiece(id) ?? current(); store.state.lastPiece = p.id; store.save(); P.loading = true; if (view !== 'practice') go('practice'); try { await openScore(await p.load(), { ...o, id: p.id }); } catch (e) { console.error(e); $('scoreBox').innerHTML = `<div class="empty">${esc(e.message)}</div>`; } P.loading = false; }
async function openScore(s, { id = null, bars = null, hands = null, mode = null, ladder = null, keep = false } = {}) {
  stopRun(true); stopPlayback(); if (view !== 'practice') go('practice'); const pid = keep ? P.id : id; P.orig = s; P.id = pid; let q = hasQuarterTones(s.notes);
  $('qtOpt').hidden = !q; setQt(P.qt); if (q && P.qt !== 'retune') { s = makeScore({ ...s, id: s.id, xml: undefined, notes: pianoSubstitute(s.notes, P.qt) }); q = false; }
  if (s.notes.some((n) => !n.finger)) { const f = { ...s, notes: s.notes.map((n) => ({ ...n })) }; assignFingering(f); s.notes.forEach((n, i) => { n.finger ??= f.notes[i].finger; }); }
  P.score = s; const tune = q ? tuningOf(s.notes) : new Array(12).fill(0); synth.setTuning(tune); stage.cents = tune; $('pTitle').textContent = s.title; $('pSub').textContent = [s.composer, s.meta?.maqam ? `Maqam ${maqamById(s.meta.maqam.id)?.name}` : keyName(s.fifths, s.mode), `${s.time.join('/')}`].filter(Boolean).join(' · ');
  const n = measureCount(s); if (!keep) { P.tempo = Math.round(s.tempo); P.bars = bars ? [Math.max(0, bars[0]), Math.min(n - 1, bars[1])] : n > 40 ? [0, 15] : [0, n - 1]; if (hands) { P.hands = hands; setHands(hands); } if (mode) { P.mode = mode; setMode(mode); } P.ladder = ladder ? { k: 1 } : null; $('ladder').checked = !!ladder; loadBackingFor(pid); }
  P.beat = $('beatSel').value = s.meta?.maqam ? (s.time.join() === '10,8' ? 'samai' : s.time.join() === '4,4' ? 'maqsum' : 'click') : 'click'; P.win = null; paintDock(); paintRibbon(); fitKeyboard(); layout(); stage.setMusic(s.notes, barsOf(s).map((b, i) => ({ start: b.start, len: b.len, label: measureLabel(s, i) || '' })), range()); dimOther(); stage.setPos(range().from, true); idle(); showHints(0);
}
function enterPractice() { if (P.loading) { /* on its way */ } else if (!P.score) openPractice(current().id); else { layout(); const q = hasQuarterTones(P.score.notes); synth.setTuning(q ? tuningOf(P.score.notes) : null); } paintSession(); }
const range = () => { const [a, b] = P.bars, n = measureCount(P.score); return { from: measureStart(P.score, a), to: b + 1 >= n ? scoreEnd(P.score) + 1 : measureStart(P.score, b + 1) }; };
const concert = () => !!stage.road, best = () => S().best?.[P.id ?? P.score?.id] ?? 0;
const idle = () => concert() ? cue('Ready?', 'Hit each key as its note reaches the line. Slow the tempo down if it rushes at you.') : cue('Press play, then follow the light', P.mode === 'wait' ? 'It waits until you find each note.' : P.mode === 'timed' ? 'You will get a count-in.' : 'Take your own time.');
function dimOther() { for (const n of stage.notes) n.dim = P.hands !== 'both' && n.hand !== P.hands; stage.kick(); }
function fitKeyboard() { const lo0 = S().lowKey, hi0 = S().highKey; if ((S().kbMode ?? 'fit') === 'full' || !P.score?.notes.length) return stage.setRange(lo0, hi0); const r = range(), sel = P.score.notes.filter((n) => n.start >= r.from - EPS && n.start < r.to - EPS), ps = (sel.length ? sel : P.score.notes).map((n) => n.midi); let lo = Math.min(...ps) - 2, hi = Math.max(...ps) + 2; const need = 29 - (hi - lo); if (need > 0) { lo -= Math.ceil(need / 2); hi += Math.floor(need / 2); } lo -= [0, 1, 0, 1, 0, 0, 1, 0, 1, 0, 1, 0][((lo % 12) + 12) % 12]; stage.setRange(Math.max(lo0, lo), Math.min(hi0, hi)); }

// Which bars are engraved: everything when short, otherwise a window around the selection.
async function renderScore() {
  if (!P.score || /light|concert/.test($('pbody').dataset.view)) return; const n = measureCount(P.score), [a, b] = P.bars, need = n <= 28 ? null : [a, Math.min(n - 1, Math.max(b, a + 11), a + 47)], w = P.win;
  if (w && w.s === P.score && w.width === $('scoreBox').clientWidth && (!need || (w.r && a >= w.r[0] && b <= w.r[1]) || !w.r)) { P.view.cursorTo(range().from); return; }
  P.win = { s: P.score, r: need, width: $('scoreBox').clientWidth }; if (P.view.score !== P.score && !P.view.sameSource(P.score)) $('scoreBox').innerHTML = '<div class="empty">Engraving…</div>'; await sleep(20); if (P.win.s !== P.score) return;
  try { await P.view.render(P.score, { bars: need, zoom: innerWidth < 620 ? 0.72 : 0.95 }); P.view.cursorTo(range().from); } catch (e) { console.error(e); $('scoreBox').innerHTML = `<div class="empty">This passage could not be engraved, but you can still practise it in Light view.</div>`; }
}
let rsT; new ResizeObserver(() => { clearTimeout(rsT); rsT = setTimeout(() => { if (view === 'practice' && P.win && P.win.width !== $('scoreBox').clientWidth) renderScore(); }, 250); }).observe($('scoreBox'));

// the ribbon: one cell per bar, coloured by how well you know it; drag to choose
function paintRibbon() { const n = measureCount(P.score), m = P.id ? store.mastery(P.id, P.hands) : {}, w = ($('ribbon').clientWidth || innerWidth - 40) / n, st = w > 24 ? 1 : w > 16 ? 4 : 8; $('cells').innerHTML = Array.from({ length: n }, (_, i) => { const c = gradeColor(m[i]?.grade), l = measureLabel(P.score, i), show = st === 1 || (l % st === 0 && (w > 14 || i < n - 1)); return `<i class="${c ? 'dark' : ''}" style="${c ? 'background:' + c : ''}" title="Bar ${l}">${show ? l : ''}</i>`; }).join(''); paintSel(); }
function paintSel() { const n = measureCount(P.score), [a, b] = P.bars; $('sel').style.left = (a / n) * 100 + '%'; $('sel').style.width = ((b - a + 1) / n) * 100 + '%'; $('sel').hidden = a === 0 && b === n - 1; }
{ const R = $('ribbon'); let s0 = null, moved = false; const at = (e) => { const r = R.getBoundingClientRect(), n = measureCount(P.score); return Math.max(0, Math.min(n - 1, Math.floor(((e.clientX - r.left) / r.width) * n))); };
  R.onpointerdown = (e) => { if (!P.score) return; stopRun(true); stopPlayback(); s0 = at(e); moved = false; R.setPointerCapture(e.pointerId); P.prev = [...P.bars]; P.bars = [s0, s0]; paintSel(); const tip = `Bar ${measureLabel(P.score, s0)}`; cue(tip, 'Drag along to take in more bars'); };
  R.onpointermove = (e) => { if (s0 === null) return; const k = at(e); if (k !== s0) moved = true; P.bars = [Math.min(s0, k), Math.max(s0, k)]; paintSel(); cue(P.bars[0] === P.bars[1] ? `Bar ${measureLabel(P.score, k)}` : `Bars ${measureLabel(P.score, P.bars[0])}–${measureLabel(P.score, P.bars[1])}`, ''); };
  R.onpointerup = R.onpointercancel = () => { if (s0 === null) return; if (!moved && P.prev[0] === s0 && P.prev[1] === s0) P.bars = [0, measureCount(P.score) - 1]; s0 = null; chooseBars(P.bars); }; }
function chooseBars(b) { P.bars = b; paintSel(); const r = range(); stage.from = r.from; stage.to = r.to; stage.clearMarks(); stage.setPos(r.from); fitKeyboard(); fitSpan(); renderScore(); showHints(0); idle(); }

const helpFor = (bar) => { if (P.hint !== 'auto') return P.hint; const g = P.id ? store.mastery(P.id, P.hands)[bar]?.grade ?? 0 : 0; return g < 0.5 ? 'full' : g < 0.75 ? 'keys' : g < 0.9 ? 'delayed' : 'none'; };
function showHints(i, { stuck = false } = {}) {
  if (!P.score) return; const evs = P.follower?.evs ?? scoreEvents(P.score, { hands: P.hands, ...range() }), ev = evs[i]; if (!ev) return stage.setHints([]); const lvl = helpFor(ev.measure), out = [];
  if (lvl === 'full' || lvl === 'keys' || (lvl === 'delayed' && stuck)) { for (const n of ev.notes) out.push({ midi: n.midi, hand: n.hand, finger: lvl === 'full' ? n.finger : null, name: lvl === 'full' }); if (lvl === 'full' && evs[i + 1]) for (const n of evs[i + 1].notes) if (!ev.pitches.includes(n.midi)) out.push({ midi: n.midi, hand: n.hand, next: true }); }
  stage.setHints(out, { fifths: P.score.fifths });
  if (concert()) return; if (P.running && P.kind === 'wait') { const nm = ev.notes.map((n) => noteName(n.midi, P.score.fifths) + (n.cents ? (n.cents < 0 ? ' half-flat' : ' half-sharp') : '')).join(' + '); cue(lvl === 'none' || (lvl === 'delayed' && !stuck) ? 'Read it' : nm, `Bar ${measureLabel(P.score, ev.measure)}`); }
}

// ---------------------------------------------------- input
// ---------------------------------------------------- concert
let game = null; function resetHud() { $('hScore').textContent = '0'; $('hBest').textContent = P.score && best() ? `Best ${best().toLocaleString()}` : ''; $('hMult').textContent = '×1'; $('hStreak').textContent = '0 in a row'; $('hBar').style.width = 0; $('hud').classList.remove('enc'); stage.candles = 0; stage.encore = 0; }
function paintHud() { const now = synth.now(), e = game.inEncore(now); $('hScore').textContent = game.score.toLocaleString(); $('hMult').textContent = '×' + game.mult * (e ? 2 : 1); $('hStreak').textContent = `${game.streak} in a row`; $('hBar').style.width = (game.mult === 4 ? 100 : (game.streak % 10) * 10) + '%'; $('hud').classList.toggle('enc', e); stage.candles = game.candles; stage.encore = e ? 1 : 0; stage.kick(); }
function judge(kind, x) { if (!game) return; const now = synth.now(); if (kind === 'hit') { const r = game.hit(x.dev ?? 0, now); stage.pop(x.midi, r.grade === 'perfect' ? 'Perfect' : r.grade === 'great' ? 'Great' : r.side === 'early' ? 'Early' : 'Late', { perfect: '#ffe2a0', great: '#a6f0c0', good: '#e9d3c8' }[r.grade]); if (r.started) stage.pop(60, 'Encore! Double', '#ffd37a', true); else if (r.step) stage.pop(60, `${game.streak} in a row`, '#ff9c74', true); } else { const had = kind === 'miss' ? game.miss() : game.extra(); if (kind === 'miss') stage.pop(x.midi, 'Missed', '#b9a4a6'); if (had >= 10) stage.pop(60, `Run of ${had}`, '#d8c0b8', true); } paintHud(); }

let midi = null; const inputKind = () => (S().input === 'midi' && midi?.names.length ? 'midi' : 'mic');
const DENIED = 'The microphone is off for this page. Allow it in the browser’s address bar and press play again, or play on the keys here, a MIDI keyboard, or your computer keyboard.';
async function startMidi() { if (midi) return midi; midi = await new MidiInput({ onFrame: (f) => onFrame(f), onState: (n) => { $('midiLine').textContent = n.length ? `Connected: ${n.join(', ')}` : 'No MIDI keyboard found yet. Plug one in and it appears here.'; }, sound: () => true }).start(); return midi; }
async function tryMic(o) { try { return await new MicInput({ calibration: store.calibration, latencyMs: S().inputLatencyMs, onLevel: (l) => $('playBtn').style.setProperty('--lv', Math.min(1, l * 3).toFixed(2)), ...o }).start(); } catch (e) { console.warn(e); return null; } }
let micTold = false;

// ---------------------------------------------------- run
let loopTimer = null;
$('playBtn').onclick = () => (P.running ? stopRun(false) : startRun());
async function startRun() {
  if (!P.score || P.starting) return; clearTimeout(loopTimer); stopPlayback(); closeAll(); P.starting = true; synth.ensure(); const r = range(), tempo = tempoNow(), opts = { hands: P.hands, ...r }; stage.clearMarks(); P.view.clearColors(); P.view.cursorTo(r.from); stage.setPos(r.from, true);
  // the microphone first, so a permission prompt never eats the count-in
  if (inputKind() === 'mic' && !P.input && S().noMic !== true) { cue('Listening for your piano…'); P.input = await tryMic({ onFrame: (f) => onFrame(f) }); if (!P.input && !micTold) { micTold = true; toast(DENIED, 8000); } }
  P.starting = false; if (view !== 'practice') { P.input?.stop(); P.input = null; return; } P.log = [];
  P.kind = concert() ? 'timed' : P.mode; game = null;
  if (P.kind === 'timed') {
    const b0 = barsOf(P.score)[measureIndex(P.score, r.from)], bq = beatOf(b0.time), k = Math.min(4, Math.max(2, Math.round(b0.len / bq))), bs = (60 / tempo) * bq, t0 = synth.now() + 0.35 + k * bs; P.clicks = Array.from({ length: k }, (_, i) => ({ t: t0 - (k - i) * bs, a: i === 0 }));
    const iq = IQAAT[P.beat]; for (const bar of barsOf(P.score)) { if (bar.start + bar.len <= r.from + EPS || bar.start >= r.to - EPS) continue; const T = (q) => t0 + qnToSec(P.score, q - r.from, tempo); if (iq && Math.abs(bar.len % ((iq.time[0] * 4) / iq.time[1])) < EPS) { const L = (iq.time[0] * 4) / iq.time[1]; for (let q = 0; q < bar.len - EPS; q += L) for (const [p, s] of iq.hits) if (bar.start + q + p / 2 >= r.from - EPS) P.clicks.push({ t: T(bar.start + q + p / 2), s }); } else if (P.beat !== 'none') { const b = beatOf(bar.time); for (let q = bar.start; q < bar.start + bar.len - EPS; q += b) if (q >= r.from - EPS && q < r.to - EPS) P.clicks.push({ t: T(q), a: Math.abs(q - bar.start) < EPS }); } }
    P.follower = new TimedFollower(P.score, { ...opts, tempo, t0 }); P.follower.res.startedAt = t0; P.follower.on('hit', (x) => { stage.flash(x.midi, 'ok'); stage.mark(x.note.start, x.midi, 'hit'); judge('hit', x); }).on('missed', (x) => { stage.mark(x.note.start, x.midi, 'missed'); judge('miss', x); });
    if (concert()) { game = new Game(P.follower.res.notes.length); resetHud(); }
    P.other = S().band && P.hands !== 'both' ? P.score.notes.filter((n) => n.hand !== P.hands && n.start >= r.from - EPS && n.start < r.to - EPS).map((n) => ({ midi: n.midi, t: t0 + qnToSec(P.score, n.start - r.from, tempo), d: qnToSec(P.score, n.dur, tempo), c: n.cents ?? 0 })) : []; P.othI = 0; cue('Count-in', `${k} beats, then play`);
    startBacking(t0, r.from, r.to, tempo);
  } else {
    P.follower = new (P.kind === 'free' ? FreeFollower : WaitFollower)(P.score, opts); P.wait = synth.now(); P.follower.on('advance', ({ from: j }) => { const ev = P.follower.evs[j]; for (const n of ev.notes) { stage.flash(n.midi, 'ok'); stage.mark(n.start, n.midi, 'hit'); } const e = P.follower.evs[j + 1]; if (e) { P.view.cursorTo(e.t); stage.setPos(e.t); head(e.t); } P.wait = synth.now(); showHints(j + 1); });
  }
  P.follower.on('wrong', (w) => { stage.flash(w.played, 'wrong'); judge('extra', w); if (P.kind === 'wait' && w.expected?.length) { const d = w.expected.reduce((a, x) => (Math.abs(x - w.played) < Math.abs(a) ? x - w.played : a), 99); cue(d > 0 ? 'A little higher' : 'A little lower', `You played ${noteName(w.played, P.score.fifths)}`); } }).on('done', () => setTimeout(() => finish(), 350));
  if (!P.follower.evs.length) { P.follower = null; P.input?.stop(); P.input = null; return cue('No notes for this hand here', 'Choose other bars or both hands.'); }
  P.running = true; P.startedAt = Date.now(); $('playBtn').classList.add('on'); $('playBtn').innerHTML = '<svg><use href="#i-stop"/></svg>'; $('playBtn').setAttribute('aria-label', 'Stop'); $('head').hidden = false; head(r.from); showHints(0); tick();
}
function head(q) { const n = measureCount(P.score), m = Math.min(n - 1, measureIndex(P.score, q)), b = barsOf(P.score)[m]; $('head').style.left = ((m + Math.min(1, Math.max(0, (q - b.start) / b.len))) / n) * 100 + '%'; }
function onFrame(f) {
  const sure = f.onsets.filter((o) => o.sure !== false); for (const o of sure) if (!o.again) { if (view === 'practice') stage.press(o.midi); if (view === 'home') room?.press(o.midi, { vel: o.p ?? 0.7, dur: 0.6 }); if (view === 'read') readStage.press(o.midi); if (view === 'maqam') mqStage.flash(o.midi, 'heard'); if (view === 'piano') { testStage.flash(o.midi, 'heard'); heard(o.midi); } }
  if (P.running && P.follower) { for (const o of sure) P.log.push({ midi: o.midi, time: o.time ?? f.time, vel: f.vel ?? o.p ?? 0.6 }); P.follower.push(P.other?.length && !f.midi && !f.virtual ? { ...f, onsets: f.onsets.filter((o) => !P.other.some((x) => x.midi === o.midi && Math.abs(x.t - (o.time ?? f.time)) < 0.3)) } : f); }
  if (view === 'read') readFrame({ ...f, onsets: f.onsets }); if (lab.active) labFrame({ onsets: sure });
}
function tick() {
  if (!P.running) return; const now = synth.now();
  if (P.kind === 'timed') { while (P.othI < (P.other?.length ?? 0) && P.other[P.othI].t < now + 0.2) { const x = P.other[P.othI++]; synth.note(x.midi, x.t, x.d * 0.95, 0.5, { cents: x.c }); } if (game) paintHud(); while (P.clicks.length && P.clicks[0].t < now + 0.25) { const c = P.clicks.shift(); if (c.s) synth.stroke(c.t, c.s); else synth.click(c.t, c.a); } const pos = P.follower.positionAt(now); stage.setPos(pos, true); if (now >= P.follower.t0) { P.view.cursorTo(Math.max(pos, P.follower.from)); head(pos); const j = P.follower.evs.findIndex((e) => e.t >= pos - 0.06); if (j >= 0 && j !== P.lastJ) { P.lastJ = j; showHints(j); cue('', ''); } } if (!P.input || inputKind() === 'midi') P.follower.push({ time: now - 0.05, onsets: [], sal: new Float32Array(88) }); }
  else if (P.kind === 'wait' && now - P.wait > 2.5) { P.wait = now + 1e9; showHints(P.follower.i, { stuck: true }); }
  P.raf = requestAnimationFrame(tick);
}
function halt() { clearTimeout(loopTimer); cancelAnimationFrame(P.raf); P.running = false; P.lastJ = -1; stopBacking(); if (P.kind === 'timed') synth.stopAll(); $('playBtn').classList.remove('on'); $('playBtn').innerHTML = '<svg><use href="#i-play"/></svg>'; $('playBtn').setAttribute('aria-label', 'Start listening'); $('playBtn').style.setProperty('--lv', 0); $('head').hidden = true; if (P.input) { P.take = P.input.samples > 2000 ? P.input.take() : null; P.input.stop(); P.input = null; } else P.take = null; }
function stopRun(silent) { clearTimeout(loopTimer); if (!P.running) return; halt(); if (silent) { P.follower = null; stage.setHints([]); idle(); } else finish(true); }
async function finish(partial = false) {
  if (P.running) halt(); const f = P.follower; if (!f) return; const res = f.res; P.follower = null;
  if (partial) { const got = P.kind === 'timed' ? (x) => x.target <= synth.now() - 0.35 : (x) => x.event < (f.i ?? 0); res.notes = res.notes.filter((x) => x.status !== 'pending' || got(x)); for (const x of res.notes) if (x.status === 'pending') x.status = 'missed'; }
  stage.setHints([]); if (!res.notes.length || !res.notes.some((x) => x.status === 'hit') && !res.wrong.length) { stage.setPos(range().from); showHints(0); return cue('Nothing heard yet', P.take ? 'Move the microphone closer, or test it under Your piano.' : 'Play on the keys, or allow the microphone.'); }
  if (P.ladder && !partial && !game) return climb(res);
  if (S().loop && !partial && !game) {
    const sm = summarize(P.score, res, { mode: P.kind }); log(sm, P.kind);
    cue(`Looping · ${pct(sm.accuracy)} right`, 'Starting again from the first selected bar…');
    stage.setPos(range().from);
    loopTimer = setTimeout(() => { if (view === 'practice' && S().loop && !P.running && !$('drawer').classList.contains('on')) startRun(); }, 950);
    return;
  }
  if (game && partial) game.total = Math.max(1, res.notes.length); report(res, P.kind, { played: game });
}
function climb(res) { // the speed ladder
  const s = summarize(P.score, res, { mode: 'timed' }), clean = s.accuracy >= 0.92 && s.wrong <= Math.max(1, s.total * 0.05), rough = s.accuracy < 0.7, top = LAD.length - 1; log(s); if (clean && P.ladder.k === top) { P.ladder = null; $('ladder').checked = false; paintDock(); toast('Top of the ladder: full tempo, clean.'); return report(res, 'timed', { logged: true }); }
  P.ladder.k = Math.max(0, Math.min(top, P.ladder.k + (clean ? 1 : rough ? -1 : 0))); paintDock(); cue(clean ? 'Clean. A step faster.' : rough ? 'Back a step.' : 'Once more at this speed.', `${pct(s.accuracy)} right · next ${tempoNow()} bpm`); stage.setPos(range().from); loopTimer = setTimeout(() => { if (view === 'practice' && P.ladder && !P.running && !$('drawer').classList.contains('on')) startRun(); }, 1900);
}
function log(s, mode = P.mode) {
  const seen = s.measures.filter((g) => g.total > 0);
  if (P.id) {
    store.recordMeasures(P.id, P.hands, seen);
    // Practising one hand can seed unpractised both-hands bars, but never downgrade already mastered bars.
    if (P.hands !== 'both') {
      const curBoth = store.mastery(P.id, 'both');
      const seed = seen.filter((g) => !(curBoth[g.measure]?.grade >= g.grade * 0.6)).map((g) => ({ ...g, grade: g.grade * 0.6 }));
      if (seed.length) store.recordMeasures(P.id, 'both', seed);
    }
  }
  store.logSession({ piece: P.id ?? 'drill', title: P.score.title, mode, hands: P.hands, minutes: Math.max(0.2, (Date.now() - P.startedAt) / 60000), accuracy: s.accuracy, from: measureLabel(P.score, P.bars[0]), to: measureLabel(P.score, P.bars[1]) });
  if (P.id) paintRibbon();
}

// ---------------------------------------------------- report
let coachAbort = null, facts = null, talk = [];
async function report(res, mode, { logged = false, take = P.take, played = null } = {}) {
  $('rStars').hidden = !played; if (played) { const id = P.id ?? P.score.id, was = best(), up = played.score > was; if (up) save('best', { ...(S().best ?? {}), [id]: played.score }); $('rStars').innerHTML = Array.from({ length: 5 }, (_, i) => `<svg viewBox="0 0 24 24" class="${i < played.stars ? 'on' : ''}"><path d="m12 2 2.900 6.600 7.100.700-5.400 4.700 1.600 7L12 17.300 5.800 21l1.600-7L2 9.300l7.100-.700z"/></svg>`).join('') + `<b>${played.score.toLocaleString()}</b><span>${up && was ? `Your best yet, up from ${was.toLocaleString()}` : was ? `Best ${Math.max(was, played.score).toLocaleString()}` : 'First score on this piece'} · longest run ${played.best} · ${played.count.perfect} perfect</span>`; resetHud(); }
  P.res = res; P.resMode = mode; let s = paintReport(res, mode); $('report').classList.add('on'); $('scrim').classList.add('on'); $('report').setAttribute('aria-hidden', 'false'); $('report').scrollTop = 0; paintSession(); $('coachTxt').textContent = ''; $('coachSrc').textContent = ''; $('listenBack').hidden = !take && !P.log.length;
  if (take && (s.missed || s.wrong)) { $('rSecond').textContent = 'Listening again, more carefully…'; try { const on = engine.on && engine.info?.piano ? (await transcribeTake(wav(take.samples, take.sampleRate))).map((n) => ({ midi: n.midi, time: n.start + take.t0 })) : (await hearAll(take.samples, take.sampleRate, { a4: store.calibration.a4 })).map((o) => ({ ...o, time: o.time + take.t0 })); if (P.res !== res) return; const r = revise(res, on); s = paintReport(res, mode); $('rSecond').textContent = r.found || r.withdrawn ? `Second listen changed ${r.found + r.withdrawn} verdict${r.found + r.withdrawn === 1 ? '' : 's'} in your favour.` : 'Second listen agrees.'; } catch (e) { console.warn(e); $('rSecond').textContent = ''; } } else $('rSecond').textContent = '';
  if (!logged) log(s, mode); coachAbort?.abort(); coachAbort = new AbortController(); const sig = coachAbort.signal; talk = []; facts = takeFacts(P.score, s, { mode, hands: P.hands, tempo: tempoNow(), input: take ? 'microphone' : 'keyboard' }); $('coachTxt').textContent = 'Looking over your take…';
  try { const r = await explainTake(facts, s, (t) => { if (!sig.aborted) $('coachTxt').textContent = t; }, sig); if (sig.aborted) return; $('coachTxt').textContent = r.text; $('coachSrc').textContent = [r.note, r.by ? `Worded by ${r.by}, from the measurements above.` : ''].filter(Boolean).join(' '); talk.push({ role: 'assistant', content: r.text }); } catch { /* closed */ }
}
function paintReport(res, mode) {
  const s = summarize(P.score, res, { mode }); $('rScore').innerHTML = `${Math.round(s.accuracy * 100)}<small>%</small>`; $('rHead').textContent = s.accuracy > 0.97 && !s.wrong ? 'Clean.' : s.accuracy > 0.9 ? 'Nearly there.' : s.accuracy > 0.7 ? 'Taking shape.' : 'Slow it down.';
  const dv = res.notes.filter((r) => r.status === 'hit' && r.dev !== null).map((r) => Math.abs(r.dev)), t = mode !== 'wait' && dv.length ? ` Typically ${Math.round(median(dv) * 1000)} ms from the beat.` : ''; $('rSub').textContent = `${s.hits} of ${s.total} notes${s.wrong ? `, ${s.wrong} extra` : ''}.${t}`;
  $('rFixes').innerHTML = s.issues.slice(0, 3).map((i) => { const has = i.measure !== undefined && i.measure !== null, text = has ? i.text.replace(/^Bar \d+[:,]\s*/, '').replace(/^./, (c) => c.toUpperCase()) : i.text; return `<li><span class="barno">${has ? measureLabel(P.score, i.measure) : '♩'}</span><span>${esc(text)}</span>${has ? `<button data-loop="${i.measure}">Practise this bar</button>` : '<span></span>'}</li>`; }).join('');
  const st = (r) => (r.status === 'hit' && r.dev !== null && Math.abs(r.dev) > 0.13 ? 'late' : r.status); if (!/light|concert/.test($('pbody').dataset.view)) try { P.view.colorResults(res.notes.map((r) => ({ start: r.note.start, midi: r.midi, status: st(r) }))); } catch { /* nothing engraved */ }
  drawTake(res, mode, st); return s;
}
// Your take as a drawing: where each note belonged, and where you put it.
let takeDraw = null;
function drawTake(res, mode, st) {
  const box = $('take'), r = range(), end = Math.min(r.to, Math.max(...res.notes.map((x) => x.note.start + x.note.dur))), span = Math.max(4, end - r.from), W = Math.max(box.clientWidth || 800, span * 34), H = 196, d = Math.min(2, devicePixelRatio || 1), c = document.createElement('canvas'); c.width = W * d; c.height = H * d; c.style.cssText = `width:${W}px;height:${H}px`; box.replaceChildren(c); const g = c.getContext('2d'); g.scale(d, d);
  const anchors = res.notes.filter((x) => x.status === 'hit' && x.time !== null).map((x) => [x.time, x.note.start]).sort((a, b) => a[0] - b[0]), spq = 60 / tempoNow(); const q = (t) => { if (!anchors.length) return r.from; let i = anchors.findIndex((a) => a[0] > t); if (i < 0) i = anchors.length; const a = anchors[i - 1] ?? anchors[0], b = anchors[i]; return b && b[0] - a[0] > 0.02 ? a[1] + ((t - a[0]) / (b[0] - a[0])) * (b[1] - a[1]) : a[1] + (t - a[0]) / spq; };
  const ps = [...res.notes.map((x) => x.midi), ...res.wrong.map((w) => w.played)], lo = Math.min(...ps) - 2, hi = Math.max(...ps) + 2, X = (v) => 12 + ((v - r.from) / span) * (W - 24), Y = (m) => 22 + (1 - (m - lo) / (hi - lo)) * (H - 40), h = Math.max(5, Math.min(11, (H - 40) / (hi - lo)));
  takeDraw = (pos = null) => { g.clearRect(0, 0, W, H); g.font = '600 12px Fraunces,serif'; barsOf(P.score).forEach((b, i) => { if (b.start < r.from - EPS || b.start > end) return; g.fillStyle = 'rgba(255,240,215,.13)'; g.fillRect(X(b.start), 0, 1, H); g.fillStyle = 'rgba(255,240,215,.55)'; g.fillText(measureLabel(P.score, i) || '', X(b.start) + 4, 14); });
    for (const x of res.notes) { const s = st(x), a = X(x.note.start), w = Math.max(6, X(x.note.start + x.note.dur) - a - 2), y = Y(x.midi) - h / 2, hc = HAND[x.hand]; if (s === 'missed') { g.setLineDash([3, 3]); g.strokeStyle = '#ff6b6b'; g.lineWidth = 1.5; g.beginPath(); g.roundRect(a, y, w, h, 3); g.stroke(); g.setLineDash([]); continue; } g.fillStyle = `rgba(${hc},.26)`; g.beginPath(); g.roundRect(a, y, w, h, 3); g.fill(); const off = x.dev !== null && mode !== 'wait' ? (x.dev / spq) * ((W - 24) / span) : 0; g.fillStyle = s === 'late' ? '#f2b45c' : '#74dba0'; g.beginPath(); g.roundRect(a + off, y, Math.max(5, Math.min(w, 9)), h, 3); g.fill(); if (Math.abs(off) > 3) { g.strokeStyle = s === 'late' ? '#f2b45c' : 'rgba(116,219,160,.7)'; g.lineWidth = 1.5; g.beginPath(); g.moveTo(a, y + h / 2); g.lineTo(a + off, y + h / 2); g.stroke(); } }
    for (const w of res.wrong) { g.fillStyle = '#ff6b6b'; g.beginPath(); g.arc(X(q(w.time)), Y(w.played), h / 2 + 0.5, 0, 7); g.fill(); } if (pos !== null) { const x = X(q(pos)); g.fillStyle = '#fff'; g.fillRect(x, 0, 2, H); if (W > box.clientWidth) box.scrollLeft = x - box.clientWidth / 2; } }; takeDraw();
}
let back = null; function stopBack() { if (!back) return; back.stop?.(); cancelAnimationFrame(back.raf); back = null; $('listenBack').textContent = 'Listen back'; takeDraw?.(); }
$('listenBack').onclick = () => { if (back) return stopBack(); const ctx = synth.ensure(), t = P.take, first = Math.min(...P.res.notes.filter((x) => x.time !== null).map((x) => x.time), ...P.res.wrong.map((w) => w.time)), last = Math.max(...P.res.notes.filter((x) => x.time !== null).map((x) => x.time), first) + 1.8, c0 = ctx.currentTime + 0.1; back = {};
  if (t) { const b = ctx.createBuffer(1, t.samples.length, t.sampleRate); b.copyToChannel(t.samples, 0); let pk = 0.02; for (const v of t.samples) pk = Math.max(pk, Math.abs(v)); const s = ctx.createBufferSource(), g = ctx.createGain(); g.gain.value = 0.8 / pk; s.buffer = b; s.connect(g).connect(ctx.destination); s.start(c0, Math.max(0, first - t.t0 - 0.3)); back.t0 = first - 0.3; back.stop = () => { try { s.stop(); } catch { /* ended */ } }; } else { back.t0 = first - 0.3; for (const n of P.log) synth.note(n.midi, c0 + n.time - back.t0, 0.6, n.vel); back.stop = () => synth.stopAll(); }
  $('listenBack').textContent = 'Stop'; const me = back, loop = () => { if (back !== me) return; const pos = back.t0 + ctx.currentTime - c0; takeDraw(Math.max(first, pos)); if (pos > last) return stopBack(); back.raf = requestAnimationFrame(loop); }; loop(); };
$('againBtn').onclick = () => { closeAll(); startRun(); }; $('rFixes').onclick = (e) => { const b = e.target.closest('[data-loop]'); if (b) { closeAll(); chooseBars([+b.dataset.loop, +b.dataset.loop]); cue(`Bar ${measureLabel(P.score, +b.dataset.loop)} on its own`, 'Slow is fine.'); } };
$('askForm').onsubmit = async (e) => { e.preventDefault(); const q = $('askIn').value.trim(); if (!q || !facts) return; $('askIn').value = ''; coachAbort?.abort(); coachAbort = new AbortController(); const sig = coachAbort.signal; const keepTxt = $('coachTxt').textContent; const pre = `${keepTxt}\n\nYou: ${q}\n\n`; $('coachTxt').textContent = pre + '…'; try { const r = await ask(q, facts, talk.slice(-6), (t) => { if (!sig.aborted) $('coachTxt').textContent = pre + t; }, sig); $('coachTxt').textContent = pre + r.text; talk.push({ role: 'user', content: q }, { role: 'assistant', content: r.text }); } catch (x) { if (!sig.aborted) $('coachTxt').textContent = pre + (x?.message ?? 'No answer.'); } };

// ---------------------------------------------------- hear it
function startPlayback() {
  if (P.playing) return stopPlayback(); if (!P.score) return; stopRun(true); closeAll(); synth.ensure(); const r = range(), tempo = tempoNow(), t0 = synth.now() + 0.25, ns = P.score.notes.filter((n) => n.start >= r.from - EPS && n.start < r.to - EPS && (P.hands === 'both' || n.hand === P.hands)), evs = scoreEvents(P.score, { hands: P.hands, ...r }); let i = 0, j = -1; P.playing = true; $('hearBtn').lastElementChild.textContent = 'Stop'; cue('', ''); $('head').hidden = false;
  startBacking(t0, r.from, r.to, tempo);
  const loop = () => { if (!P.playing) return; const now = synth.now(), pos = r.from + ((now - t0) * tempo) / 60; while (i < ns.length && t0 + qnToSec(P.score, ns[i].start - r.from, tempo) < now + 0.2) { const n = ns[i++]; synth.note(n.midi, t0 + qnToSec(P.score, n.start - r.from, tempo), qnToSec(P.score, n.dur, tempo) * 0.97, n.hand === 'R' ? 0.72 : 0.5, { cents: n.cents ?? 0 }); } stage.setPos(pos, true); const at = Math.max(r.from, pos); head(at); let k = j; while (k + 1 < evs.length && evs[k + 1].t <= pos + 0.02) k++; if (k !== j) { j = k; P.view.cursorTo(evs[j].t); for (const n of evs[j].notes) stage.flash(n.midi, 'ok'); } if (i >= ns.length && pos > Math.min(r.to, scoreEnd(P.score)) + 0.6) { if (S().loop) { stopPlayback(); loopTimer = setTimeout(() => { if (view === 'practice' && S().loop && !P.running) startPlayback(); }, 350); return; } return stopPlayback(); } P.praf = requestAnimationFrame(loop); }; loop();
}
function stopPlayback() { clearTimeout(loopTimer); if (!P.playing) return; P.playing = false; cancelAnimationFrame(P.praf); stopBacking(); synth.stopAll(); $('hearBtn').lastElementChild.textContent = 'Hear it'; $('head').hidden = true; stage.setPos(range().from); P.view.cursorTo(range().from); showHints(0); idle(); }
$('hearBtn').onclick = startPlayback;
$('recFile').onchange = async () => { const f = $('recFile').files[0]; $('recFile').value = ''; if (!f || !P.score) return; closeAll(); stopRun(true); cue('Listening to your recording…'); try { const { samples, sampleRate } = await decodeFile(f), on = engine.on && engine.info?.piano ? (await transcribeTake(wav(samples, sampleRate))).map((n) => ({ midi: n.midi, time: n.start })) : await hearAll(samples, sampleRate, { a4: store.calibration.a4, onProgress: (p) => cue('Listening to your recording…', pct(p)) }); P.startedAt = Date.now() - (samples.length / sampleRate) * 1000; P.log = []; P.take = { samples, sampleRate, t0: 0 }; idle(); report(alignOffline(P.score, on, { hands: P.hands, ...range() }), 'free'); } catch (e) { cue('That recording could not be read', e.message); } };

// ============================================================ pieces and adding songs
const A = {};
let openMenu = null;
async function renderPieces() {
  const list = allPieces(), have = new Set(store.pieces.map((p) => p.meta?.song)), item = (p) => { const m = store.pieceMastery(p.id, p.bars ?? lengths.get(p.id) ?? 1e9); return `<div class="piece">${cover(p)}<div class="meta"><span>Level ${Math.max(1, Math.min(5, Math.round(p.level ?? 2)))}</span><div class="meter" title="${pct(m)} mastered"><i style="width:${Math.min(100, m * 100)}%"></i></div><button class="more" data-more="${esc(p.id)}" aria-label="More for ${esc(p.title)}" aria-expanded="${openMenu === p.id}">•••</button></div>${openMenu === p.id ? `<div class="menu" role="menu"><button data-act="arrange" data-id="${esc(p.id)}">Make it easier or harder</button><button data-act="copy" data-id="${esc(p.id)}">Copy as MusicXML</button>${p.mine ? `<button data-act="delete" data-id="${esc(p.id)}">Delete</button>` : ''}</div>` : ''}</div>`; }, part = (h, sub, a) => (a.length ? `<h2 class="sec">${h}</h2>${sub ? `<p class="soft" style="margin-top:6px;max-width:68ch">${sub}</p>` : ''}<div class="shelf">${a.join('')}</div>` : '');
  $('pieceRows').innerHTML = part('Yours', '', list.filter((p) => p.mine).map(item)) + part('From the Arab world', '', list.filter((p) => p.group === 'arab').map(item)) + part('The songbook', 'These songs are still under copyright, so their notes cannot come with the app. Pick one, add a recording you own, and Étude writes it out for two hands, quarter tones included.', SONGBOOK.filter((p) => !have.has(p.id)).map((p) => `<div class="piece">${cover(p)}<div class="meta"><span${p.years ? ` title="${esc(p.composer)} (${esc(p.years)})"` : ''}>Add your recording</span></div></div>`)) + part('Classics, as written', '', list.filter((p) => !p.mine && p.group !== 'arab').map(item));
  const missing = list.filter((p) => !p.bars && !lengths.has(p.id)); if (missing.length) { await Promise.all(missing.map((p) => barCount(p).catch(() => lengths.set(p.id, 1)))); if (view === 'pieces') renderPieces(); }
}
$('pieceRows').addEventListener('click', async (e) => { const m = e.target.closest('[data-more]'), a = e.target.closest('[data-act]'); if (m) { e.stopPropagation(); openMenu = openMenu === m.dataset.more ? null : m.dataset.more; return renderPieces(); } if (!a) return; e.stopPropagation(); const p = findPiece(a.dataset.id);
  if (a.dataset.act === 'arrange') { openMenu = null; renderPieces(); const s = await p.load(); openArranger({ ...s, xml: undefined, title: s.title.replace(/ \(level \d\)$/, '') }); $('work').scrollIntoView({ behavior: 'smooth' }); } if (a.dataset.act === 'copy') { const s = await p.load(); try { await navigator.clipboard.writeText(s.xml ?? writeMusicXML(s)); a.textContent = 'Copied'; setTimeout(() => { openMenu = null; if (view === 'pieces') renderPieces(); }, 900); } catch { a.textContent = 'Copy is blocked here'; } } if (a.dataset.act === 'delete') { if (a.dataset.sure) { await store.deletePiece(p.id); openMenu = null; renderPieces(); } else { a.dataset.sure = 1; a.textContent = 'Tap again to delete'; } } });
document.addEventListener('click', (e) => { if (openMenu && !e.target.closest('.menu') && !e.target.closest('[data-more]')) { openMenu = null; if (view === 'pieces') renderPieces(); } });
$('drop').addEventListener('click', (e) => { if (e.target !== $('importFile')) forSong = null; });
$('importFile').onchange = () => { const f = $('importFile').files[0]; $('importFile').value = ''; if (f) importFile(f); };
for (const ev of ['dragenter', 'dragover']) document.addEventListener(ev, (e) => { if (view === 'pieces') { e.preventDefault(); $('drop').classList.add('over'); } }); document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) $('drop').classList.remove('over'); }); document.addEventListener('drop', (e) => { if (view !== 'pieces') return; e.preventDefault(); $('drop').classList.remove('over'); if (e.dataTransfer.files[0]) importFile(e.dataTransfer.files[0]); });
const work = (h) => { $('work').innerHTML = `<div class="work"><div class="in">${h}</div></div>`; }, clearWork = () => { clearTimeout(A.hearT); A.playing = false; $('work').innerHTML = ''; synth.stopAll(); };
const byHand = (ns) => (isMonophonic(ns) ? ns.map((n) => ({ ...n, hand: 'R' })) : ns.map((n) => ({ ...n, hand: n.midi >= 60 ? 'R' : 'L' }))), nice = (f) => f.name.replace(/\.[^.]+$/, '').replace(/^[0-9a-f]{6,}[-_ ]+/i, '').replace(/[-_]+/g, ' ').trim() || 'New piece';
function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob), a = document.createElement('a');
  a.href = url; a.download = filename; document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
function scaleBeats(beats, factor) {
  if (!beats?.length || factor === 1) return beats ?? null;
  if (factor === 2) {
    const out = [];
    for (let i = 0; i < beats.length; i++) {
      out.push(beats[i]);
      if (i + 1 < beats.length) out.push((beats[i] + beats[i + 1]) / 2);
    }
    return out;
  }
  if (factor === 0.5) return beats.filter((_, i) => i % 2 === 0);
  return beats;
}
function buildStudioSrc(orig, { tempoMul = 1, enabled = null } = {}) {
  const scNote = (n) => ({ ...n, start: n.start * tempoMul, dur: Math.max(0.125, n.dur * tempoMul) });
  let tracks = orig.tracks ? orig.tracks.map((t, i) => ({ ...t, _origIdx: i, notes: t.notes.map(scNote) })) : null;
  if (tracks && enabled) tracks = tracks.filter((t) => enabled.has(t._origIdx));
  const notes = tracks ? tracks.flatMap((t) => t.notes).sort((a, b) => a.start - b.start) : orig.notes.map(scNote);
  const melody = !enabled && orig.melody ? orig.melody.map(scNote) : undefined;
  return {
    ...orig,
    tempo: Math.max(30, Math.min(240, Math.round(orig.tempo * tempoMul))),
    pickup: (orig.pickup ?? 0) * tempoMul,
    meters: (orig.meters ?? []).map((m) => ({ ...m, at: m.at * tempoMul })),
    keys: (orig.keys ?? []).map((k) => ({ ...k, at: k.at * tempoMul })),
    barlist: orig.barlist?.map((b) => ({ ...b, start: b.start * tempoMul, len: b.len * tempoMul })),
    notes,
    tracks: tracks?.length > 1 ? tracks : null,
    melody,
    meta: { ...(orig.meta ?? {}), beatShift: (orig.meta?.beatShift ?? 0) * tempoMul, beats: scaleBeats(orig.meta?.beats, tempoMul) },
  };
}
async function importFile(file) {
  const song = forSong; forSong = null; A.song = song; const name = song?.title ?? nice(file), ext = (file.name.split('.').pop() || '').toLowerCase(); $('work').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  try {
    if (['musicxml', 'xml', 'mxl'].includes(ext)) { const xml = ext === 'mxl' ? await readMxl(await file.arrayBuffer()) : await file.text(), { score, parts } = readMusicXML(xml); if (score.title === 'Imported score') score.title = name; const piano = parts.length === 1 && parts[0].staves >= 2; if (!piano) score.notes = byHand(score.notes); openArranger({ ...score, xml: piano && xml.length < 9e5 && !/<repeat /.test(xml) ? xml : undefined, tracks: parts.length > 1 ? parts.map((p) => ({ name: p.name, notes: p.notes.map((n) => ({ ...n })) })) : null }, { keep: piano }); }
    else if (['mid', 'midi'].includes(ext)) {
      const m = parseMidi(await file.arrayBuffer()), Q = (x) => { const a = Math.round(x * 8) / 8, b = Math.round(x * 6) / 6; return Math.abs(b - x) < Math.abs(a - x) - 0.015 ? b : a; }, tracks = m.tracks.map((t, i) => ({ name: t.name || `Track ${i + 1}`, notes: t.notes.map((n) => ({ midi: n.midi, ...(n.cents ? { cents: n.cents, raw: n.raw } : {}), start: Q(n.startTick / m.ppq), dur: Math.max(0.125, Q(n.durTick / m.ppq)), vel: n.vel })) })), all = byHand(tracks.flatMap((t) => t.notes)), at = (t) => t / m.ppq, last = (L) => [...new Map(L.map((x) => [x.tick, x])).values()].sort((a, b) => a.tick - b.tick), ts = last(m.timeSigs), ks = last(m.keySigs), t0 = ts.find((x) => x.tick === 0) ?? ts[0], k0 = ks.find((x) => x.tick === 0) ?? ks[0], q = hasQuarterTones(all);
      openArranger({ ...makeScore({ title: name, source: 'midi', tempo: 60e6 / m.tempos[0].usPerQ, time: t0 ? [t0.num, t0.den] : [4, 4], meters: ts.filter((x) => x.tick > 0).map((x) => ({ at: at(x.tick), time: [x.num, x.den] })), keys: ks.filter((x) => x.tick > 0).map((x) => ({ at: at(x.tick), fifths: x.fifths })), fifths: q ? 0 : k0 ? k0.fifths : detectKey(all).fifths, mode: k0?.minor ? 'minor' : 'major', notes: all }), tracks: tracks.length > 1 ? tracks : null }, { keep: tracks.length === 1 });
    } else askKind(file, name);
  } catch (e) { failed(name, e); }
}
function failed(name, e) { console.error(e); work(`<h2>“${esc(name)}” could not be opened</h2><p class="soft">${esc(e.message)}</p><div><button id="wClose">Close</button></div>`); $('wClose').onclick = clearWork; }
function askKind(file, name) {
  const K = engine.on && engine.info?.separation ? [['auto', 'Let Étude decide', 'Separates the instruments and works out what is there'], ['mix', 'A song or an orchestra', 'Voice, strings, winds, band: every part is followed'], ['piano', 'Only a piano', 'Read as a piano recording, note for note'], ['solo', 'One voice or instrument', 'Singing, oud, violin, nay. Hears quarter tones']] : [['piano', 'A piano, a band or an orchestra', 'Hears many notes at once'], ['solo', 'One voice or instrument', 'Singing, oud, violin, nay. Hears quarter tones']];
  work(`<h2>What is in “${esc(name)}”?</h2><div class="kinds">${K.map(([v, a, b]) => `<button data-k="${v}">${a}<span>${b}</span></button>`).join('')}</div>${engine.on && engine.info?.separation ? '' : '<p class="soft small">For songs with several instruments, Étude running on your own computer separates voice, bass, drums, guitar and piano first, which is far more accurate. <a href="#piano">How to set it up</a></p>'}<div><button class="quiet" id="wClose">Cancel</button></div>`); $('wClose').onclick = clearWork; $('work').querySelectorAll('[data-k]').forEach((b) => { b.onclick = () => transcribe(file, name, b.dataset.k); });
}
async function transcribe(file, name, kind) {
  work(`<h2>Listening to “${esc(name)}”</h2><div class="prog"><i id="trBar"></i></div><p class="soft" id="trMsg">Starting</p><p class="soft small">This happens on your device. Nothing is uploaded.</p>`); const on = (p, m) => { if (!$('trBar')) return; $('trBar').style.width = Math.round(p * 100) + '%'; if (m) $('trMsg').textContent = m; };
  try {
    if (engine.on && (engine.info.notes || engine.info.piano)) { const r = await analyseSong(file, kind, on), s = partsToScore(r.tracks, { title: name, beats: r.beats, downbeats: r.downbeats, duration: r.duration, chroma: r.chroma }); return openArranger(s, { stems: r.stems?.length ? { job: r.job, names: r.stems } : null }); }
    if (kind === 'solo') { on(0.05, 'Following the melody'); const { samples, sampleRate, duration } = await decodeFile(file, 22050), c = await melodyFromAudio(samples, sampleRate, { onProgress: (p) => on(0.05 + p * 0.85, 'Following the melody') }); return openArranger(partsToScore([{ name: 'Melody', role: 'melody', contour: c }], { title: name, duration })); }
    const { transcribeFile } = await import('./transcribe.js'), { notes, duration } = await transcribeFile(file, { onProgress: on }); openArranger(partsToScore([{ name: 'Everything', role: 'mix', notes }], { title: name, duration }));
  } catch (e) { failed(name, e); }
}

function openArranger(src, { keep = false, stems = null } = {}) {
  clearTimeout(A.hearT);
  const enabled = src.tracks ? new Set(src.tracks.map((_, i) => i)) : null;
  const backingStem = stems?.names?.includes('piano') ? '-piano' : stems?.names?.includes('vocals') ? '-vocals' : null;
  Object.assign(A, { origSrc: src, src, result: null, track: null, acc: 'auto', key: 'easy', tempoMul: 1, enabled, stems, backingStem, playing: false });
  const k = detectKey(src.notes), q = hasQuarterTones(src.notes), mq = src.meta?.maqam ? maqamById(src.meta.maqam.id) : null;
  const lvl0 = keep ? 0 : Math.max(1, Math.min(5, Math.round(src.level ?? S().level ?? 2)));
  const stemNames = { vocals: 'Voice', drums: 'Drums', bass: 'Bass', piano: 'Piano', guitar: 'Guitar', other: 'Everything else' };
  work(`<div class="row between" style="align-items:flex-start;flex-wrap:nowrap"><div style="flex:1"><input type="text" id="arrTitle" class="titlein" value="${esc(src.title)}" aria-label="Title"><p class="soft small" style="margin-top:8px">${[mq ? `Maqam ${mq.name}${q ? ', with quarter tones' : ''}` : keyName(src.fifths ?? k.fifths, k.mode), src.time.join('/')].filter(Boolean).join(' · ')} · <span id="arrBpm">${Math.round(src.tempo)}</span> bpm<span class="tempo-fix"><button type="button" id="bpmHalf" title="Halve detected tempo">½×</button><button type="button" id="bpmDouble" title="Double detected tempo">2×</button></span></p></div><button id="wClose">Cancel</button></div>
  ${stems ? `<div><p class="soft small" style="margin-bottom:8px">Listen to one part at a time</p><div class="stems">${stems.names.map((n) => `<button data-stem="${esc(n)}">${icon('hear')}${esc(stemNames[n] ?? n)}</button>`).join('')}${stems.names.includes('piano') ? '<button data-stem="-piano">Without the piano</button>' : ''}</div><audio id="stemA" hidden></audio></div>` : ''}
  ${src.tracks ? `<div class="row" style="gap:10px 24px"><div><p class="soft small" style="margin-bottom:6px">Parts in arrangement</p><div class="stem-chips" id="arrParts">${src.tracks.map((t, i) => `<label class="stem-chip"><input type="checkbox" data-part="${i}" checked><span>${esc(t.name)}</span></label>`).join('')}</div></div><label class="soft small row">The tune is in <select id="arrTrack">${src.tracks.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join('')}</select></label></div>` : ''}
  <div><div class="row between" style="margin-bottom:8px"><h3>How hard should it be?</h3>${keep ? '<button class="quiet" id="keepOrig">Keep it as written</button>' : ''}</div><div class="levels" id="arrLevels">${[1, 2, 3, 4, 5].map((l) => `<button data-l="${l}" title="${esc(LEVELS[l].desc)}">${l}<span>${esc(LEVELS[l].name)}</span></button>`).join('')}</div></div>
  <div class="row" style="gap:14px 28px"><div><p class="soft small" style="margin-bottom:6px">Accompaniment</p><div class="seg" id="arrAcc"><button data-v="auto">Best fit</button><button data-v="parts">Original parts</button><button data-v="chords">Chords</button><button data-v="drone">Drone</button></div></div>${q ? '' : '<div><p class="soft small" style="margin-bottom:6px">Key</p><div class="seg" id="arrKey"><button data-v="easy">Easiest to read</button><button data-v="orig">Original</button></div></div>'}${backingStem ? `<label class="switch small" style="gap:10px;align-self:end"><span>Keep backing track for play-along</span><input type="checkbox" id="keepBacking" checked></label>` : ''}</div>
  <div class="facts" id="arrFacts"></div><p class="soft small" id="arrWhy"></p><div class="paper" id="arrScore"><div class="empty">Arranging…</div></div>
  <div class="studio-foot"><button class="primary" id="arrSave" disabled>Save and practise</button><button id="arrHear" disabled>${icon('hear')}<span>Hear it</span></button><span class="spacer"></span><button id="arrDlMidi" disabled>${icon('dl')}MIDI</button><button id="arrDlXml" disabled>${icon('dl')}MusicXML</button></div>`);
  A.view = new ScoreView($('arrScore'), { zoom: 0.8 }); $('wClose').onclick = clearWork;
  const syncTrackSelect = () => {
    if (!src.tracks || !$('arrTrack')) return;
    const active = A.src.tracks ?? (A.enabled ? src.tracks.filter((_, i) => A.enabled.has(i)) : src.tracks);
    $('arrTrack').innerHTML = active.map((t, i) => `<option value="${i}">${esc(t.name)}</option>`).join('');
    const g = active.findIndex((t) => t.role === 'melody');
    A.track = active.length > 1 ? (g >= 0 ? g : 0) : null;
    if (A.track !== null) $('arrTrack').value = A.track;
    $('arrTrack').disabled = active.length <= 1;
  };
  const rebuildStudio = () => {
    const customFilter = A.enabled && A.origSrc.tracks && A.enabled.size < A.origSrc.tracks.length;
    A.src = buildStudioSrc(A.origSrc, { tempoMul: A.tempoMul, enabled: customFilter ? A.enabled : null });
    $('arrBpm').textContent = Math.round(A.src.tempo);
    syncTrackSelect();
    run(A.level || 2);
  };
  if (src.tracks) {
    const g = src.tracks.findIndex((t) => t.role === 'melody');
    if (g >= 0) { $('arrTrack').value = g; A.track = g; }
    $('arrTrack').onchange = () => { A.track = +$('arrTrack').value; A.src = { ...A.src, melody: undefined }; run(A.level || 2); };
    $('arrParts').addEventListener('change', (e) => {
      const cb = e.target.closest('[data-part]'); if (!cb) return;
      const idx = +cb.dataset.part;
      if (!cb.checked && A.enabled.size <= 1) { cb.checked = true; toast('Keep at least one part in the arrangement.'); return; }
      if (cb.checked) A.enabled.add(idx); else A.enabled.delete(idx);
      rebuildStudio();
    });
  }
  $('bpmHalf').onclick = () => { if (A.tempoMul <= 0.5) return; A.tempoMul /= 2; rebuildStudio(); };
  $('bpmDouble').onclick = () => { if (A.tempoMul >= 2) return; A.tempoMul *= 2; rebuildStudio(); };
  if (keep) $('keepOrig').onclick = () => run(0); $('arrLevels').onclick = (e) => { const b = e.target.closest('button'); if (b) run(+b.dataset.l); }; seg('arrAcc', 'auto', (v) => { A.acc = v; run(A.level || 2); }); if (!q) seg('arrKey', 'easy', (v) => { A.key = v; run(A.level || 2); });
  $('work').querySelectorAll('[data-stem]').forEach((b) => { b.onclick = () => { const a = $('stemA'), u = stemURL(stems.job, b.dataset.stem); if (a.dataset.u === u && !a.paused) return a.pause(); a.dataset.u = u; a.src = u; a.play(); }; });
  $('arrSave').onclick = async () => {
    const s = A.result, t = $('arrTitle').value.trim() || src.title;
    s.title = A.level ? `${t} (level ${A.level})` : t; s.id = uid();
    const saveBacking = !!(A.backingStem && $('keepBacking')?.checked);
    s.meta = { ...(s.meta ?? {}), at: Date.now(), ...(A.song ? { song: A.song.id } : {}), ...(saveBacking ? { backing: { stem: A.backingStem, bpm: Math.round(A.src.tempo), beats: A.src.meta?.beats ?? null, beatShift: A.src.meta?.beatShift ?? 0 } } : {}) };
    if (A.song) s.composer = A.song.composer;
    s.level ??= Math.round(rateScore(s).level);
    const o = JSON.parse(JSON.stringify(s)); delete o.tracks; delete o.melody;
    $('arrSave').disabled = true;
    if (saveBacking) {
      try {
        const r = await fetch(stemURL(A.stems.job, A.backingStem));
        if (r.ok) await store.saveAudio(s.id, await r.blob());
      } catch (e) { console.warn('Could not save backing track', e); }
    }
    await store.savePiece(o); clearWork(); openPractice(s.id);
  };
  const stopArrHear = () => { clearTimeout(A.hearT); synth.stopAll(); A.playing = false; const b = $('arrHear'); if (b) b.querySelector('span').textContent = 'Hear it'; };
  $('arrHear').onclick = () => {
    if (A.playing) return stopArrHear();
    const s = A.result, t0 = synth.now() + 0.15, cut = s.notes.filter((n) => qnToSec(s, n.start) < 60);
    let endSec = 0;
    for (const n of cut) {
      const st = qnToSec(s, n.start), du = qnToSec(s, n.dur);
      endSec = Math.max(endSec, st + du);
      synth.note(n.midi, t0 + st, du, n.hand === 'R' ? 0.7 : 0.48, { cents: n.cents ?? 0 });
    }
    A.playing = true; $('arrHear').querySelector('span').textContent = 'Stop';
    A.hearT = setTimeout(() => { if (A.playing) stopArrHear(); }, Math.round((endSec + 0.45) * 1000));
  };
  const slug = () => (($('arrTitle').value.trim() || src.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'etude');
  $('arrDlMidi').onclick = () => { if (!A.result) return; downloadBlob(new Blob([writeMidi(A.result)], { type: 'audio/midi' }), `${slug()}.mid`); };
  $('arrDlXml').onclick = () => { if (!A.result) return; downloadBlob(new Blob([A.result.xml ?? writeMusicXML(A.result)], { type: 'application/vnd.recordare.musicxml+xml' }), `${slug()}.musicxml`); };
  run(lvl0);
}
async function run(level) {
  A.level = level; $('arrLevels').querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.l === level))); let s; if (level === 0) { s = makeScore({ ...A.src, tracks: undefined }); s.level = Math.round(rateScore(s).level); $('arrFacts').innerHTML = `<div><b>As written</b>nothing changed</div><div><b>Level ${s.level}</b>by Étude’s estimate</div>`; $('arrWhy').textContent = ''; }
  else { save('level', level); s = arrange(A.src, { level, melodyTrack: A.track, accompaniment: A.acc, transpose: A.key === 'orig' ? 0 : 'auto' }); const m = s.meta, ton = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'][m.tonic]; if (A.src.meta?.maqam) s.meta.maqam = A.src.meta.maqam; else if (m.maqam && !m.maqam.id) delete s.meta.maqam;
    $('arrFacts').innerHTML = [[pct(m.fidelity.melodyRecall), 'of the tune kept'], m.fidelity.harmonyCoverage ? [pct(m.fidelity.harmonyCoverage), 'of the harmony kept'] : null, hasQuarterTones(s.notes) ? ['Quarter tones', 'kept'] : [keyName(s.fifths, s.mode), m.transposition ? `moved ${m.transposition > 0 ? 'up' : 'down'} ${Math.abs(m.transposition)} semitone${Math.abs(m.transposition) === 1 ? '' : 's'}` : 'original key'], m.accompaniment === 'drone' ? [`${ton} drone`, 'left hand'] : m.accompaniment === 'parts' ? ['Original parts', 'reduced to two hands'] : [m.chords.slice(0, 5).map((c) => c.name).join(' '), 'chords'], [measureCount(s), 'bars']].filter(Boolean).map(([b, t]) => `<div><b>${esc(b)}</b>${esc(t)}</div>`).join('');
    $('arrWhy').textContent = m.accompaniment === 'drone' ? `The melody moves the way a maqam does. Western chords would fight it, so the left hand holds ${ton}, the note its phrases come home to.` : m.accompaniment === 'parts' ? 'Each instant keeps the tune, the bass, then whatever tells the harmony best among the notes two hands can reach.' : ''; }
  A.result = s; $('arrSave').disabled = $('arrHear').disabled = $('arrDlMidi').disabled = $('arrDlXml').disabled = false; const n = measureCount(s); await sleep(20); try { await A.view.render(s, { zoom: 0.8, bars: n > 16 ? [0, 15] : null }); } catch (e) { console.error(e); $('arrScore').innerHTML = '<div class="empty">The preview could not be drawn, but the piece can be saved and played.</div>'; }
}

// ============================================================ maqam
const mq = { id: 'rast' }, mqStage = new Stage($('kbMaqam'), { lo: 53, hi: 84, onPress: (m) => virtual.press(m), onRelease: (m) => virtual.release(m), label: 'Keyboard tuned to the chosen maqam' });
$('wheel').innerHTML = MAQAMAT.map((m, i) => { const n = MAQAMAT.length, a0 = (i / n) * Math.PI * 2 - Math.PI / 2 - Math.PI / n, a1 = a0 + (Math.PI * 2) / n, p = (r, a) => `${(r * Math.cos(a)).toFixed(1)} ${(r * Math.sin(a)).toFixed(1)}`, am = (a0 + a1) / 2; return `<g data-m="${m.id}" tabindex="0" role="button" aria-label="${m.name}"><path d="M${p(208, a0)} A208 208 0 0 1 ${p(208, a1)} L${p(92, a1)} A92 92 0 0 0 ${p(92, a0)}z" stroke="#120c13" stroke-width="3"/><text x="${(155 * Math.cos(am)).toFixed(1)}" y="${(155 * Math.sin(am) - 3).toFixed(1)}" text-anchor="middle" font-size="${m.ar.length > 5 ? 20 : 25}" font-family="'Noto Naskh Arabic','Geeza Pro',serif">${m.ar}</text><text x="${(155 * Math.cos(am)).toFixed(1)}" y="${(155 * Math.sin(am) + 17).toFixed(1)}" text-anchor="middle" font-size="14" font-family="Inter,sans-serif" font-weight="550">${m.name}</text></g>`; }).join('') + `<g transform="scale(.8)" fill="none" stroke="#dcae62" stroke-width="2.500" pointer-events="none"><rect x="-58" y="-58" width="116" height="116"/><rect x="-58" y="-58" width="116" height="116" transform="rotate(45)"/><circle r="34"/></g>`;
$('wheel').onclick = (e) => { const g = e.target.closest('[data-m]'); if (g) { mq.id = g.dataset.m; renderMaqam(); hearMaqam(); } }; $('wheel').onkeydown = (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.target.dispatchEvent(new MouseEvent('click', { bubbles: true })); } };
function renderMaqam() {
  const m = maqamById(mq.id), sp = spellMaqam(m); $('wheel').querySelectorAll('[data-m]').forEach((g) => { const on = g.dataset.m === mq.id, x = maqamById(g.dataset.m); g.children[0].setAttribute('fill', on ? '#ff7a45' : x.pianoReady ? '#2f2431' : '#5a1b2a'); g.setAttribute('aria-pressed', String(on)); for (const t of [g.children[1], g.children[2]]) t.setAttribute('fill', on ? '#2a0d02' : '#f7ecd9'); });
  $('mqName').textContent = m.name; $('mqAr').textContent = m.ar; $('mqMood').textContent = m.mood + '.'; $('mqTuneL').hidden = m.pianoReady; const W = 620, qs = [...m.steps, 24], X = (q) => 26 + (q / 24) * (W - 52), nm = [...sp, sp[0]]; $('mqScale').setAttribute('viewBox', `0 0 ${W} 150`);
  $('mqScale').innerHTML = Array.from({ length: 25 }, (_, q) => `<line x1="${X(q)}" x2="${X(q)}" y1="${q % 2 ? 62 : 54}" y2="82" stroke="${q % 2 ? '#5f4a56' : '#8d7480'}" stroke-width="${q % 2 ? 1 : 2}"/>`).join('') + qs.slice(1).map((q, i) => { const d = q - qs[i], mid = (X(q) + X(qs[i])) / 2; return `<path d="M${X(qs[i])} 90 Q${mid} ${90 + 9 * d} ${X(q)} 90" fill="none" stroke="${d % 2 ? '#ff7a45' : '#dcae62'}" stroke-width="2.500"/><text x="${mid}" y="${106 + 4.6 * d}" text-anchor="middle" font-size="14" fill="#c5b4b1">${{ 2: '½', 3: '¾', 4: '1', 6: '1½' }[d] ?? d / 4}</text>`; }).join('') + qs.map((q, i) => `<circle cx="${X(q)}" cy="68" r="${i === 0 || i === 7 ? 9 : 7}" fill="${nm[i].q % 2 ? '#ff7a45' : '#f7ecd9'}"/><text x="${X(q)}" y="38" text-anchor="middle" font-size="19" font-weight="600" font-family="Fraunces,serif" fill="#f7ecd9">${esc(nm[i].name)}</text>`).join('');
  const ex = maqamExercise(mq.id, { hands: false }), tune = $('mqTune').checked ? tuningOf(ex.notes) : new Array(12).fill(0); mqStage.cents = tune; synth.setTuning(tune);
  const tonic = ex.notes[0].midi, degMap = new Map();
  for (const n of ex.notes) if (!degMap.has(n.midi)) degMap.set(n.midi, n);
  mqStage.setHints([...degMap.values()].map((n) => {
    const isQt = Math.abs(n.cents ?? 0) >= 25, isTon = n.midi === tonic || n.midi === tonic + 12;
    return { midi: n.midi, hand: isQt ? 'Q' : isTon ? 'T' : 'S', next: !isQt && !isTon };
  }));
  $('mqNote').textContent = m.pianoReady ? `${m.name} needs no quarter tones, so it is exact on any piano, yours included.` : `Orange degrees fall between the keys. Here the keys marked ½♭ sound a quarter tone low (gold marks the tonic). On an acoustic piano the nearest thing is ${{ rast: 'Ajam or Nahawand', suznak: 'Hijaz over Ajam', nairuz: 'Nahawand', bayati: 'Kurd', saba: 'Kurd with a lowered fourth', huzam: 'Hijaz, begun a step below' }[m.id] ?? 'its nearest neighbour'}, or crushing two neighbouring keys. Practise offers all three.`;
  if (!iqaOn) $('iqa').innerHTML = Object.entries(IQAAT).map(([k, r]) => { const n = Math.round((r.time[0] * 8) / r.time[1]) * 2; return `<button data-iq="${k}" aria-pressed="false"><span class="row between"><b>${esc(r.name)}</b><span class="soft" lang="ar">${r.ar}</span></span><span class="hits">${Array.from({ length: n }, (_, i) => `<i class="${r.hits.find((h) => h[0] * 2 === i)?.[1] ?? ''}"></i>`).join('')}</span><span class="soft small">${r.time.join('/')}</span></button>`; }).join('');
}
$('mqTune').onchange = renderMaqam;
function hearMaqam() { mq.stop?.(); synth.ensure(); const ex = maqamExercise(mq.id, { hands: false }), one = ex.notes.slice(0, 16), t0 = synth.now() + 0.1, spq = 0.42, tuned = $('mqTune').checked; const ids = one.map((n, i) => { synth.note(n.midi, t0 + n.start * spq, n.dur * spq * 1.1, 0.7, { cents: tuned ? n.cents ?? 0 : 0 }); return setTimeout(() => mqStage.flash(n.midi, 'heard'), 100 + n.start * spq * 1000 + i * 0); }); mq.stop = () => { ids.forEach(clearTimeout); if (!iqaOn) synth.stopAll(); mq.stop = null; }; }
$('mqHear').onclick = hearMaqam; $('mqPractise').onclick = () => { mq.stop?.(); openScore(makeScore({ ...maqamExercise(mq.id), id: 'maqam-' + mq.id }), { mode: 'wait', hands: 'R' }); };
let iqaOn = null; function stopIqa() { if (!iqaOn) return; clearInterval(iqaOn.t); iqaOn.el.setAttribute('aria-pressed', 'false'); iqaOn.el.querySelectorAll('.now').forEach((x) => x.classList.remove('now')); iqaOn = null; }
$('iqa').onclick = (e) => { const b = e.target.closest('[data-iq]'); if (!b) return; const same = iqaOn?.el === b; stopIqa(); if (same) return; const r = IQAAT[b.dataset.iq], e8 = 60 / 100 / 2, L = (r.time[0] * 8) / r.time[1], cells = b.querySelectorAll('.hits i'); let next = synth.now() + 0.08, i = 0; b.setAttribute('aria-pressed', 'true'); iqaOn = { el: b, t: setInterval(() => { while (next + r.hits[i][0] * e8 < synth.now() + 0.18) { const [p, k] = r.hits[i], at = next + p * e8; synth.stroke(at, k); setTimeout(() => { const c = cells[Math.round(p * 2)]; c?.classList.add('now'); setTimeout(() => c?.classList.remove('now'), 110); }, Math.max(0, (at - synth.now()) * 1000)); if (++i === r.hits.length) { i = 0; next += L * e8; } } }, 40) }; };

// ============================================================ read
const R = { mode: 'notes', card: null, at: 0, mic: null, locked: false, f: null }, readStage = new Stage($('kbdRead'), { lo: 48, hi: 84, onPress: (m) => virtual.press(m), onRelease: (m) => virtual.release(m), label: 'Keyboard for answering' }); seg('readSeg', 'notes', (v) => { R.mode = v; enterRead(); });
function enterRead() { const st = readingStats(store); $('readStats').innerHTML = [[st.answered, 'answered'], [pct(st.recentAccuracy), 'right lately'], [st.medianMs ? (st.medianMs / 1000).toFixed(1) + ' s' : '–', 'per note']].map(([b, t]) => `<div><b>${esc(b)}</b><span>${esc(t)}</span></div>`).join(''); const un = unlockedStages(store), c = un[un.length - 1], nx = STAGES[STAGES.indexOf(c) + 1]; $('stageLine').textContent = `Now learning: ${c.name}.${nx ? ` Next: ${nx.name}.` : ''}`; paintSession(); if (R.mode === 'notes') { if (!R.locked) card(); } else fragment(); }
async function card() { R.locked = false; R.card = nextCard(store, unlockedStages(store), R.card); readStage.setRange(...(R.card.clef === 'G' ? [57, 84] : [36, 64])); $('answer').textContent = 'Which note is this? Play it.'; $('answer').className = 'answer'; const c = R.card; $('flash').innerHTML = '<div class="osmd" id="cardScore"></div>'; const lib = globalThis.opensheetmusicdisplay; if (!lib) { $('flash').textContent = c.label; return; } const o = new lib.OpenSheetMusicDisplay($('cardScore'), { backend: 'svg', drawTitle: false, drawPartNames: false, drawMeasureNumbers: false, autoResize: false, drawingParameters: 'compacttight' }); await o.load(cardXML(c)); if (R.card !== c) return; o.zoom = 1.6; o.render(); R.at = performance.now(); }
function answerCard(m) { if (R.locked || !R.card) return; const c = R.card, ok = m === c.midi, ms = performance.now() - R.at; store.recordCard(c.id, ok, ms); readStage.flash(c.midi, 'ok'); if (!ok) readStage.flash(m, 'wrong'); $('answer').textContent = ok ? `${noteName(c.midi, c.fifths)}. ${(ms / 1000).toFixed(1)} seconds.` : explain(c, m); $('answer').className = 'answer ' + (ok ? 'ok' : 'bad'); R.locked = true; setTimeout(() => { R.locked = false; if (R.mode === 'notes' && view === 'read') enterRead(); }, ok ? 850 : 2600); }
$('readSkip').onclick = () => { if (R.mode !== 'notes' || !R.card || R.locked) return R.mode === 'frag' ? fragment() : null; store.recordCard(R.card.id, false, 9000); $('answer').textContent = explain(R.card, null); R.locked = true; readStage.flash(R.card.midi, 'ok'); setTimeout(() => { R.locked = false; card(); }, 2600); };
$('readMic').onclick = async () => { if (R.mic) return stopReadMic(); R.mic = await tryMic({ onFrame: (f) => onFrame(f), keep: false }); if (!R.mic) return toast(DENIED, 7000); $('readMic').textContent = 'Stop listening'; }; function stopReadMic() { R.mic?.stop(); R.mic = null; $('readMic').textContent = 'Answer with my piano'; }
function readFrame(f) { if (R.mode === 'notes') { const o = f.onsets.find((x) => x.sure !== false || x.midi === R.card?.midi); if (o) answerCard(o.midi); } else R.f?.push(f); }
async function fragment() { const p = current(), s = await p.load(), n = measureCount(s), weak = store.weakMeasures(p.id, n, 4).map((w) => w.measure), a = Math.min(weak.length && Math.random() < 0.6 ? weak[Math.floor(Math.random() * weak.length)] : Math.floor(Math.random() * Math.max(1, n - 1)), Math.max(0, n - 2)), b = Math.min(n - 1, a + 1), qa = measureStart(s, a), qb = b + 1 >= n ? scoreEnd(s) + 1 : measureStart(s, b + 1); $('flash').innerHTML = '<div class="frag-wrap" id="fragScore"></div>'; const v = new ScoreView($('fragScore'), { zoom: 1 }); $('answer').className = 'answer'; $('answer').textContent = `${p.title}, bars ${measureLabel(s, a)}–${measureLabel(s, b)}. No help this time.`; const ps = s.notes.filter((x) => x.start >= qa - EPS && x.start < qb - EPS).map((x) => x.midi); readStage.setRange(Math.max(21, Math.min(48, ...ps) - 1), Math.min(108, Math.max(76, ...ps) + 1)); try { await v.render(s, { bars: [a, b] }); v.cursorTo(qa); } catch (e) { $('flash').textContent = e.message; } const f = (R.f = new WaitFollower(s, { hands: S().hands, from: qa, to: qb })); f.on('advance', ({ from }) => { for (const m of f.evs[from].pitches) readStage.flash(m, 'ok'); const e = f.evs[from + 1]; if (e) v.cursorTo(e.t); }).on('wrong', (w) => readStage.flash(w.played, 'wrong')).on('done', (res) => { const sm = summarize(s, res, { mode: 'wait' }); store.recordMeasures(p.id, S().hands, sm.measures); $('answer').textContent = `${pct(sm.accuracy)} right${sm.wrong ? `, ${sm.wrong} extra` : ''}. Next one coming.`; $('answer').className = 'answer ok'; setTimeout(() => R.mode === 'frag' && view === 'read' && fragment(), 2600); }); }

// ============================================================ progress
async function renderProgress() {
  const st = store.streak(), days = store.minutesByDay(14), goal = S().goalMinutes, mx = Math.max(goal, ...days.map((d) => d.minutes)), rs = readingStats(store); $('streak').textContent = st.current; $('streakSub').textContent = `${st.practicedToday ? 'You played today.' : 'Not yet today.'} Longest: ${st.best}.`; $('dayBars').innerHTML = days.map((d) => `<i class="${d.minutes >= goal ? 'goal' : d.minutes > 0 ? 'some' : ''}" style="height:${Math.max(3, (d.minutes / mx) * 100)}%" title="${Math.round(d.minutes)} minutes"></i>`).join(''); $('dayLbl').innerHTML = days.map((d) => `<span>${new Date(d.day).toLocaleDateString(undefined, { weekday: 'narrow' })}</span>`).join(''); $('readBig').textContent = pct(rs.recentAccuracy); $('readSub').textContent = rs.answered ? `over ${rs.answered} cards${rs.medianMs ? `, ${(rs.medianMs / 1000).toFixed(1)} s each` : ''}` : 'No note cards yet.';
  const rows = []; for (const p of allPieces()) { const m = store.state.mastery[p.id]?.both; if (!m) continue; const n = await barCount(p); rows.push(`<div style="margin-top:22px"><div class="row between"><b>${esc(p.title)}</b><span class="soft">${pct(store.pieceMastery(p.id, n))}</span></div><div class="strip">${Array.from({ length: n }, (_, i) => `<i style="${gradeColor(m[i]?.grade) ? 'background:' + gradeColor(m[i]?.grade) : ''}" title="Bar ${i + 1}"></i>`).join('')}</div></div>`); } if (view !== 'progress') return; $('masteryList').innerHTML = rows.join('') || '<p class="note">Play a piece and its bars appear here, one square each.</p>'; $('storeKind').textContent = `Saved in ${store.backend.kind}.`;
}
$('copyBackup').onclick = async () => { const t = store.exportJSON(); $('backupText').value = t; try { await navigator.clipboard.writeText(t); toast('Backup copied'); } catch { toast('Select the text below and copy it'); } }; $('restoreBackup').onclick = async () => { try { await store.importJSON($('backupText').value); toast('Restored'); renderProgress(); } catch (e) { toast(e.message); } };

// ============================================================ your piano
const testStage = new Stage($('kbTest'), { lo: 21, hi: 108, onPress: (m) => virtual.press(m), onRelease: (m) => virtual.release(m) }); { const o = Array.from({ length: 88 }, (_, i) => `<option value="${i + 21}">${noteName(i + 21)}</option>`).join(''); for (const id of ['lowKey', 'highKey', 'camLeft', 'camRight']) $(id).innerHTML = o; $('camLeft').value = 48; $('camRight').value = 72; }
const cents = (a) => { const c = 1200 * Math.log2(a / 440); return Math.abs(c) < 3 ? 'right at concert pitch' : `${Math.abs(c).toFixed(0)} cents ${c < 0 ? 'below' : 'above'} concert pitch${Math.abs(c) > 15 ? ', normal for an older piano' : ''}`; };
async function renderPiano() {
  const c = store.calibration, s = S(); $('n1').classList.toggle('done', !!c.a4); $('n2').classList.toggle('done', !!s.latDone); $('resTune').textContent = c.a4 ? `A = ${c.a4.toFixed(1)} Hz, ${cents(c.a4)}. Étude listens at your pitch.` : 'Hold the A above middle C for three seconds.'; $('resLat').textContent = s.latDone ? `${s.inputLatencyMs} ms between playing and hearing. Taken off every timing.` : 'With the speakers on, Étude plays five knocks and listens for them. Needed only for Keep time.'; $('lowKey').value = s.lowKey; $('highKey').value = s.highKey; $('stopSel').value = s.stop ?? 'piano'; $('inputSel').value = s.input ?? 'mic'; $('goal').value = s.goalMinutes;
  const E = engine.info; $('engLine').textContent = engine.on ? `The local engine is running${E.gpu ? ` on your ${E.gpu}` : ' on the processor'}. Songs are separated and transcribed here, and nothing leaves this computer.` : 'Étude’s own ear, the melody tracker and Basic Pitch run in this page already. Running Étude from your computer adds larger models for full songs and orchestras, and a coach that needs no internet.';
  $('eng').innerHTML = [['Étude ear', 'Hears your keys as you play', true], ['Quarter-tone melody tracker', 'Voice, oud, violin, nay', true], ['Basic Pitch', 'Many notes at once, any instrument', true], ['Demucs', 'Separates voice, bass, drums, guitar, piano', !!E?.separation], ['Transkun', 'Piano recordings, and a second listen to your takes', !!E?.piano], ['PESTO / CREPE', 'Sub-cent vocals, leads & basses in full songs', !!E?.pitch], ['Beat This!', 'Beats, downbeats & meter from real audio', !!E?.beats], ['Language model', E?.llm?.models?.length ? E.llm.model : 'The coach, through Ollama', !!E?.llm?.models?.length]].map(([a, b, y]) => `<div class="${y ? 'yes' : engine.on ? 'no' : ''}"><b>${a}</b>${esc(b)}</div>`).join('');
  $('engHow').innerHTML = engine.on ? (E.llm?.models?.length > 1 ? `<div class="form"><label>Coach model<select id="llmSel">${E.llm.models.map((m) => `<option ${m === E.llm.model ? 'selected' : ''}>${esc(m)}</option>`).join('')}</select></label></div>` : '') : '<details><summary>Run it on your computer</summary><p class="soft">Download the Étude project, then in its folder:</p><pre>start.bat          (Windows)\n./start.sh         (Mac, Linux)</pre><p class="soft small" style="margin-top:10px">The first start installs what your computer can use. For the coach, install Ollama and run: ollama pull qwen3:8b</p></details>'; if ($('llmSel')) $('llmSel').onchange = async () => { E.llm.model = $('llmSel').value; await fetch('api/model', { method: 'POST', headers: { 'X-Etude': '1' }, body: E.llm.model }).catch(() => {}); };
}
$('stopSel').onchange = () => { save('stop', $('stopSel').value); synth.setStop($('stopSel').value); room?.setStop($('stopSel').value); synth.note(60, synth.now() + 0.4, 1, 0.7); }; $('lowKey').onchange = $('highKey').onchange = () => { const a = +$('lowKey').value, b = +$('highKey').value; if (b - a >= 24) { save('lowKey', a); save('highKey', b); fitKeyboard(); testStage.setRange(a, b); } else toast('A keyboard needs at least two octaves.'); }; $('goal').onchange = () => { save('goalMinutes', Math.max(5, Math.min(180, +$('goal').value || 15))); planFor = null; };
$('inputSel').onchange = async () => { save('input', $('inputSel').value); if ($('inputSel').value === 'midi') try { await startMidi(); } catch (e) { $('midiLine').textContent = e.message || 'MIDI is not allowed on this page.'; } };
async function record(sec) { const chunks = []; const m = await openMic((x) => chunks.push(x.slice())); await sleep(sec * 1000); m.stop(); const o = new Float32Array(chunks.reduce((a, c) => a + c.length, 0)); let i = 0; for (const c of chunks) { o.set(c, i); i += c.length; } return { samples: o, sampleRate: m.sampleRate }; }
const blocked = (e) => e.name === 'NotAllowedError' || e.message === 'blocked' || e.name === 'NotFoundError';
async function calTune(file) { try { let a; if (file) a = await decodeFile(file); else { $('resTune').textContent = 'Listening. Play the A above middle C now and hold it.'; a = await record(3.4); } const { samples: x, sampleRate: sr } = a; let pk = 0, at = 0; for (let i = 0; i < x.length; i += 128) if (Math.abs(x[i]) > pk) { pk = Math.abs(x[i]); at = i; } const fr = []; for (let i = at + sr * 0.2; i + 16384 < Math.min(x.length, at + sr * 2.6); i += sr * 0.1) fr.push(x.subarray(Math.floor(i), Math.floor(i) + 16384)); const a4 = fr.length ? estimateA4(fr, sr, 69) : null; if (!a4 || Math.abs(1200 * Math.log2(a4 / 440)) > 88) throw new Error('No clear A was heard. Try again, a little louder.'); store.setCalibration({ a4 }); renderPiano(); } catch (e) { $('resTune').textContent = blocked(e) ? DENIED : e.message; } }
async function calLatency() { try { $('resLat').textContent = 'Listening for five knocks…'; const got = []; let t0 = null, sr = 0; const m = await openMic((x, t) => { t0 ??= t; got.push(x.slice()); }); sr = m.sampleRate; await sleep(500); const at = Array.from({ length: 5 }, (_, i) => synth.now() + 0.3 + i * 0.5); at.forEach((t) => synth.click(t, true)); await sleep(3300); m.stop(); const x = new Float32Array(got.reduce((a, c) => a + c.length, 0)); let k = 0; for (const c of got) { x.set(c, k); k += c.length; } const env = (i) => { let s = 0; for (let j = 0; j < 96; j++) s += Math.abs(x[i + j] ?? 0); return s / 96; }; let floor = 0; for (let i = 0; i < sr * 0.4; i += 96) floor = Math.max(floor, env(i)); const d = []; for (const t of at) { const a = Math.round((t - t0) * sr); let best = 0; for (let i = a; i < a + sr * 0.42; i += 24) best = Math.max(best, env(i)); if (best < floor * 3 || best < 0.002) continue; for (let i = a; i < a + sr * 0.42; i += 24) if (env(i) > best * 0.4) { d.push((i - a) / sr); break; } } if (d.length < 3) throw new Error('The knocks were not heard. Turn the speakers up, or skip this step.'); save('inputLatencyMs', Math.round(median(d) * 1000)); save('latDone', true); renderPiano(); } catch (e) { $('resLat').textContent = blocked(e) ? DENIED : e.message; } }
const T = { mic: null, seen: [] }; const heard = (m) => { if (!T.mic && S().input !== 'midi') return; T.seen = [...T.seen, noteName(m)].slice(-10); $('liveNotes').textContent = T.seen.join('  '); };
async function startTest() { if (T.mic) return stopTest(); T.mic = await tryMic({ onFrame: (f) => onFrame(f), keep: false }); if (!T.mic) { $('liveNotes').textContent = DENIED; return; } document.querySelector('[data-cal=test]').textContent = 'Stop'; $('liveNotes').textContent = 'Play something…'; } function stopTest() { T.mic?.stop(); T.mic = null; T.seen = []; const b = document.querySelector('[data-cal=test]'); if (b) b.textContent = 'Start listening'; }
document.querySelectorAll('[data-cal]').forEach((b) => { b.onclick = () => ({ tune: () => calTune(), lat: calLatency, test: startTest })[b.dataset.cal](); }); $('calFile').onchange = () => { if ($('calFile').files[0]) calTune($('calFile').files[0]); $('calFile').value = ''; };
const lab = { active: false, cam: null, mic: null, ptr: 0 }; function stopCamera() { if (!lab.active) return; lab.cam?.stop(); lab.mic?.stop(); lab.active = false; $('camStart').textContent = 'Start camera'; $('camBox').hidden = true; }
$('camStart').onclick = async () => { if (lab.active) return stopCamera(); const { CameraLab } = await import('./camera.js'); $('camBox').hidden = false; lab.cam = new CameraLab({ video: $('camVideo'), canvas: $('camCanvas'), onStatus: (t) => { $('camStatus').textContent = t; } }); try { await lab.cam.start(); lab.mic = await tryMic({ onFrame: (f) => onFrame(f), keep: false }); lab.active = true; $('camStart').textContent = 'Stop camera'; } catch (e) { $('camBox').hidden = true; $('camStatus').textContent = /NotAllowed|blocked|not available|Permission/i.test(e.message + e.name) ? 'The camera is not allowed on this page.' : e.message; } };
$('camBox').onclick = (e) => { if (!lab.cam) return; const r = $('camVideo').getBoundingClientRect(); lab.cam.click((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height, +$('camLeft').value, +$('camRight').value); };
function labFrame(f) { for (const o of f.onsets) { const w = lab.cam?.fingerFor(o.midi); let n = null; if (P.score) for (let k = lab.ptr; k < P.score.notes.length; k++) if (P.score.notes[k].midi === o.midi) { n = P.score.notes[k]; lab.ptr = k + 1; break; } const s = document.createElement('span'); s.className = w && n?.finger && (w.finger !== n.finger || w.hand !== n.hand) ? 'bad' : ''; s.textContent = `${noteName(o.midi)}: ${w ? `${w.hand === 'R' ? 'right' : 'left'} ${w.finger}` : 'no hand seen'}${n?.finger ? ` (score ${n.finger})` : ''}`; $('fingerLog').prepend(s); while ($('fingerLog').children.length > 24) $('fingerLog').lastChild.remove(); } }

// ============================================================ begin
function applySettings() { synth.stop = S().stop ?? 'piano'; testStage.setRange(S().lowKey, S().highKey); } applySettings(); addEventListener('pointerdown', () => synth.ensure(), { once: true });
if (S().input === 'midi') startMidi().catch(() => {}); findEngine().then((e) => { if (e && view === 'piano') renderPiano(); }); route();
window.etude = { store, P, stage, synth, onFrame, get room() { return room; }, openScore, engine, sess, virtual, fromQ24, coachVoice, resample };
