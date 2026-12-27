// Persistence + learning models (measure mastery, spaced review, reading SRS, streaks).
//
// Storage: inside Claude the page asks for the `db` capability and keeps one private
// document per user (plus one per saved piece). Anywhere else (GitHub Pages, a local
// server) it falls back to localStorage. Both sides keep the same JSON shape, and the
// Progress view exports/imports it as a file-free JSON copy.

const LS_KEY = 'etude.v1';
const DAY = 86400000;

export const defaultState = () => ({
  version: 1,
  createdAt: Date.now(),
  sessions: [], // {at, piece, mode, hands, minutes, accuracy, from, to}
  mastery: {}, // pieceId -> {R:{m: {grade, due, interval, n}}, L:{...}, both:{...}}
  reading: { cards: {}, history: [] }, // cardId -> {box, due, seen, right, ms}
  calibration: { stop: 'piano', profiles: {} }, // stop -> {a4, B, templates:[{midi,amps}], at}
  settings: { hint: 'auto', mode: 'wait', hands: 'both', lowKey: 21, highKey: 108, inputLatencyMs: 0, goalMinutes: 15 },
  lastPiece: null,
});

class LocalBackend {
  async load() {
    try { const raw = localStorage.getItem(LS_KEY); return raw ? JSON.parse(raw) : null; } catch { return null; }
  }
  async save(state) { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); return true; } catch { return false; } }
  async loadPieces() { try { return JSON.parse(localStorage.getItem(LS_KEY + '.pieces') || '[]'); } catch { return []; } }
  async savePiece(p) { const all = (await this.loadPieces()).filter((x) => x.id !== p.id); all.push(p); try { localStorage.setItem(LS_KEY + '.pieces', JSON.stringify(all)); } catch { /* quota */ } }
  async deletePiece(id) { const all = (await this.loadPieces()).filter((x) => x.id !== id); try { localStorage.setItem(LS_KEY + '.pieces', JSON.stringify(all)); } catch { /* ignore */ } }
  get kind() { return 'this browser'; }
}

class ClaudeBackend {
  constructor(db, uid) { this.db = db; this.uid = uid; }
  get base() { return 'data/users/' + this.uid; }
  async load() {
    const snap = await this.db.doc(this.base + '/state').get();
    return snap.exists ? JSON.parse(JSON.stringify(snap.data())) : null;
  }
  async save(state) { await this.db.doc(this.base + '/state').set(JSON.parse(JSON.stringify(state))); return true; }
  async loadPieces() {
    const snap = await this.db.collection(this.base + '/lists/pieces').get();
    return snap.docs.map((d) => JSON.parse(JSON.stringify(d.data())));
  }
  async savePiece(p) { await this.db.doc(this.base + '/lists/pieces/' + p.id).set(JSON.parse(JSON.stringify(p))); }
  async deletePiece(id) { await this.db.doc(this.base + '/lists/pieces/' + id).delete(); }
  get kind() { return 'your Claude account'; }
}

export class Store {
  constructor() { this.backend = new LocalBackend(); this.state = defaultState(); this.pieces = []; this._t = null; this.onchange = null; }

  async init() {
    const local = await this.backend.load();
    if (local) this.state = { ...defaultState(), ...local, settings: { ...defaultState().settings, ...(local.settings ?? {}) } };
    this.pieces = await this.backend.loadPieces();
    // try upgrading to the Claude db in the background (null when not hosted there)
    this.upgrade();
    return this;
  }

  async upgrade() {
    try {
      const use = globalThis.claude?.use;
      if (!use) return;
      const timeout = new Promise((r) => setTimeout(() => r(null), 12000));
      const [db, user] = await Promise.race([Promise.all([use('db'), use('user')]), timeout.then(() => [null, null])]);
      if (!db || !user) return;
      const uid = await user.id();
      if (!uid) return;
      const cb = new ClaudeBackend(db, uid);
      const remote = await cb.load();
      const remotePieces = await cb.loadPieces();
      if (remote && (remote.sessions?.length ?? 0) >= (this.state.sessions.length ?? 0)) {
        this.state = { ...defaultState(), ...remote, settings: { ...defaultState().settings, ...(remote.settings ?? {}) } };
      } else await cb.save(this.state);
      const ids = new Set(remotePieces.map((p) => p.id));
      for (const p of this.pieces) if (!ids.has(p.id)) await cb.savePiece(p);
      this.pieces = [...remotePieces, ...this.pieces.filter((p) => !ids.has(p.id))];
      this.backend = cb;
      this.onchange?.('backend');
    } catch (e) { console.warn('db unavailable, staying local', e); }
  }

  save() {
    clearTimeout(this._t);
    this._t = setTimeout(() => { this.backend.save(this.state).catch((e) => console.warn(e)); new LocalBackend().save(this.state); }, 400);
  }
  async savePiece(p) { this.pieces = [...this.pieces.filter((x) => x.id !== p.id), p]; await this.backend.savePiece(p).catch((e) => console.warn(e)); }
  async deletePiece(id) { this.pieces = this.pieces.filter((x) => x.id !== id); await this.backend.deletePiece(id).catch(() => {}); }

  // -------------------------------------------------- sessions, streaks, minutes
  logSession(s) {
    this.state.sessions.push({ at: Date.now(), ...s });
    if (this.state.sessions.length > 600) this.state.sessions = this.state.sessions.slice(-600);
    this.save();
  }
  minutesByDay(days = 14) {
    const out = [];
    const today = startOfDay(Date.now());
    for (let i = days - 1; i >= 0; i--) {
      const d0 = today - i * DAY, d1 = d0 + DAY;
      const mins = this.state.sessions.filter((s) => s.at >= d0 && s.at < d1).reduce((a, s) => a + (s.minutes ?? 0), 0);
      out.push({ day: d0, minutes: mins });
    }
    return out;
  }
  streak() {
    const days = new Set(this.state.sessions.map((s) => startOfDay(s.at)));
    let d = startOfDay(Date.now());
    if (!days.has(d)) d -= DAY; // today not practiced yet doesn't break the streak
    let n = 0;
    while (days.has(d)) { n++; d -= DAY; }
    const best = (() => { const sorted = [...days].sort((a, b) => a - b); let b = 0, c = 0, prev = null; for (const x of sorted) { c = prev !== null && x - prev === DAY ? c + 1 : 1; b = Math.max(b, c); prev = x; } return b; })();
    return { current: n, best, practicedToday: days.has(startOfDay(Date.now())) };
  }

  // -------------------------------------------------- measure mastery
  // grade ∈ [0,1] from a run. Mastery is an exponential moving average; spaced review
  // doubles the interval after a strong run and resets it after a weak one.
  recordMeasures(pieceId, hands, measures) {
    const pm = (this.state.mastery[pieceId] ??= {});
    const hm = (pm[hands] ??= {});
    const now = Date.now();
    for (const g of measures) {
      const cur = hm[g.measure] ?? { grade: 0, n: 0, interval: 0, due: now };
      const alpha = cur.n === 0 ? 0.6 : 0.35;
      cur.grade = cur.grade + alpha * (g.grade - cur.grade);
      cur.n++;
      cur.interval = g.grade >= 0.9 ? Math.max(1, cur.interval * 2 || 1) : g.grade >= 0.7 ? Math.max(1, cur.interval) : 0;
      cur.due = now + cur.interval * DAY;
      cur.last = now;
      hm[g.measure] = cur;
    }
    this.save();
  }
  mastery(pieceId, hands = 'both') { return this.state.mastery[pieceId]?.[hands] ?? {}; }
  pieceMastery(pieceId, nMeasures) {
    const m = this.mastery(pieceId, 'both');
    let s = 0; for (let i = 0; i < nMeasures; i++) s += m[i]?.grade ?? 0;
    return nMeasures ? s / nMeasures : 0;
  }
  weakMeasures(pieceId, nMeasures, k = 3) {
    const m = this.mastery(pieceId, 'both');
    const now = Date.now();
    const arr = [];
    for (let i = 0; i < nMeasures; i++) {
      const x = m[i];
      const pr = x ? (1 - x.grade) + (x.due <= now ? 0.3 : 0) : 0.5;
      arr.push({ measure: i, priority: pr, grade: x?.grade ?? null });
    }
    return arr.filter((x) => x.grade !== null).sort((a, b) => b.priority - a.priority).slice(0, k);
  }

  // -------------------------------------------------- reading SRS (Leitner)
  readingCard(id) { return this.state.reading.cards[id]; }
  recordCard(id, correct, ms) {
    const intervals = [0, 0.5, 1, 3, 7, 16];
    const c = this.state.reading.cards[id] ?? { box: 0, due: 0, seen: 0, right: 0, ms: null };
    c.seen++;
    if (correct) { c.right++; c.box = Math.min(5, c.box + 1); } else c.box = Math.max(0, c.box - 2);
    c.due = Date.now() + intervals[c.box] * DAY;
    c.ms = c.ms === null ? ms : 0.7 * c.ms + 0.3 * ms;
    this.state.reading.cards[id] = c;
    this.state.reading.history.push({ at: Date.now(), id, correct, ms });
    if (this.state.reading.history.length > 3000) this.state.reading.history = this.state.reading.history.slice(-3000);
    this.save();
  }

  // -------------------------------------------------- calibration
  get calibration() { const c = this.state.calibration; return c.profiles[c.stop] ?? {}; }
  setCalibration(patch) { const c = this.state.calibration; c.profiles[c.stop] = { ...(c.profiles[c.stop] ?? {}), ...patch, at: Date.now() }; this.save(); }

  exportJSON() { return JSON.stringify({ state: this.state, pieces: this.pieces }, null, 1); }
  async importJSON(text) {
    const d = JSON.parse(text);
    if (!d.state || !d.state.sessions) throw new Error('Not an Étude backup');
    this.state = { ...defaultState(), ...d.state };
    for (const p of d.pieces ?? []) await this.savePiece(p);
    this.save();
  }
}

export function startOfDay(t) { const d = new Date(t); d.setHours(0, 0, 0, 0); return d.getTime(); }
