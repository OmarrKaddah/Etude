// The stage: a keyboard you can play with the music falling onto it as light.
// One canvas. Right hand is ember, left hand is sky; a key glows in the colour of the hand
// that should play it, throws sparks when it is right, and goes dull red when it is not.
import { isBlack, noteName } from './music.js';

export const HAND = { R: [255, 122, 69], L: [86, 170, 255], Q: [255, 122, 69], T: [220, 174, 98], S: [152, 198, 240] };
const OK = [120, 230, 160], BAD = [235, 60, 70], IVORY = [255, 236, 205];
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;
const ease = (a, b, k) => a + (b - a) * k;
const still = matchMedia('(prefers-reduced-motion: reduce)');

export class Stage {
  // fall: share of the height given to falling notes (0 = keyboard only)
  constructor(el, { lo = 21, hi = 108, fall = 0, onPress = null, onRelease = null, label = 'Piano keyboard' } = {}) {
    this.el = el; this.onPress = onPress; this.onRelease = onRelease; this.fall = fall;
    this.c = document.createElement('canvas'); this.c.className = 'stage-canvas'; this.c.setAttribute('role', 'img'); this.c.setAttribute('aria-label', label); el.append(this.c);
    this.g = this.c.getContext('2d'); this.notes = []; this.bars = []; this.pos = 0; this.shown = 0; this.span = 6; this.hints = new Map(); this.keys = new Map(); this.sparks = []; this.names = true; this.cents = new Array(12).fill(0);
    this.setRange(lo, hi);
    new ResizeObserver(() => this.size()).observe(el);
    new IntersectionObserver((e) => { this.vis = e[e.length - 1].isIntersecting; this.kick(); }).observe(this.c);
    const down = new Map();
    const at = (e) => { const r = this.c.getBoundingClientRect(); return this.hit(e.clientX - r.left, e.clientY - r.top); };
    this.c.addEventListener('pointerdown', (e) => { const m = at(e); if (m === null) return; e.preventDefault(); try { this.c.setPointerCapture(e.pointerId); } catch { /* synthetic event */ } down.set(e.pointerId, m); this.press(m); this.onPress?.(m); });
    this.c.addEventListener('pointermove', (e) => { if (!down.has(e.pointerId)) { this.c.style.cursor = at(e) === null ? 'default' : 'pointer'; return; } const m = at(e), p = down.get(e.pointerId); if (m !== null && m !== p) { this.onRelease?.(p); down.set(e.pointerId, m); this.press(m); this.onPress?.(m); } }); // glissando
    const up = (e) => { if (down.has(e.pointerId)) { this.onRelease?.(down.get(e.pointerId)); down.delete(e.pointerId); } };
    this.c.addEventListener('pointerup', up); this.c.addEventListener('pointercancel', up);
  }
  setRange(lo, hi) {
    while (isBlack(lo)) lo--; while (isBlack(hi)) hi++;
    this.lo = lo; this.hi = hi; this.whites = []; for (let m = lo; m <= hi; m++) if (!isBlack(m)) this.whites.push(m);
    this.wi = new Map(this.whites.map((m, i) => [m, i])); this.base = null; this.size();
  }
  setFall(f) { this.fall = f; this.base = null; this.size(); }
  // notes: score notes; bars: [{start, len, label}]
  setMusic(notes, bars = [], { from = 0, to = Infinity } = {}) { this.notes = notes.map((n) => ({ ...n, st: null })); this.bars = bars; this.from = from; this.to = to; this.kick(); }
  setPos(qn, jump = false) { this.pos = qn; if (jump || still.matches) this.shown = qn; this.kick(); }
  mark(start, midi, st) { for (const n of this.notes) if (Math.abs(n.start - start) < 0.02 && n.midi === midi) n.st = st; }
  clearMarks() { for (const n of this.notes) n.st = null; this.kick(); }
  setHints(hints, { fifths = 0 } = {}) { this.hints = new Map(); for (const h of hints) if (!this.hints.has(h.midi) || !h.next) this.hints.set(h.midi, { ...h, text: h.name && !h.next ? noteName(h.midi, fifths, false) : '' }); this.kick(); }
  press(midi) { const k = this.key(midi); k.v = 1; k.t = performance.now(); this.kick(); }
  key(m) { if (!this.keys.has(m)) this.keys.set(m, { v: 0, glow: 0, c: IVORY, t: 0 }); return this.keys.get(m); }
  flash(midi, kind = 'heard') {
    const k = this.key(midi), h = this.hints.get(midi)?.hand; k.v = 1; k.glow = 1; k.t = performance.now(); k.c = kind === 'wrong' ? BAD : kind === 'ok' ? HAND[h] ?? OK : IVORY;
    if (kind === 'ok' && !still.matches && this.H) { const r = this.rect(midi), n = this.fall ? 16 : 6; if (r) for (let i = 0; i < n; i++) this.sparks.push({ x: r.x + r.w * Math.random(), y: this.ky, vx: (Math.random() - 0.5) * 90, vy: -60 - Math.random() * 190, a: 1, c: k.c, s: 1 + Math.random() * 1.6 }); }
    this.kick();
  }
  size() {
    const r = this.el.getBoundingClientRect(); if (!r.width || !r.height) return;
    const d = Math.min(devicePixelRatio || 1, 2); this.W = r.width; this.H = r.height; this.d = d; this.c.width = Math.round(r.width * d); this.c.height = Math.round(r.height * d);
    this.kh = this.fall ? Math.min(this.H * (1 - this.fall), Math.max(84, (this.W / this.whites.length) * 5.6)) : this.H; this.ky = this.H - this.kh; this.base = null; this.kick();
  }
  rect(m) {
    const w = this.W / this.whites.length; if (m < this.lo || m > this.hi) return null;
    if (!isBlack(m)) return { x: this.wi.get(m) * w, w, y: this.ky, h: this.kh };
    const i = this.wi.get(m - 1), off = { 1: -0.08, 3: 0.08, 6: -0.1, 8: 0, 10: 0.1 }[m % 12] ?? 0, bw = w * 0.58; return { x: (i + 1 + off) * w - bw / 2, w: bw, y: this.ky, h: this.kh * 0.62 };
  }
  hit(x, y) { if (y < this.ky) return null; for (let m = this.lo; m <= this.hi; m++) if (isBlack(m)) { const r = this.rect(m); if (x >= r.x && x <= r.x + r.w && y <= r.y + r.h) return m; } return this.whites[Math.min(this.whites.length - 1, Math.max(0, Math.floor(x / (this.W / this.whites.length))))]; }

  // ------------------------------------------------------------ drawing
  kick() { if (!this.raf && this.vis !== false) this.raf = requestAnimationFrame((t) => { this.raf = 0; this.draw(t); }); }
  _keys() { // the still keyboard, drawn once
    const c = document.createElement('canvas'); c.width = this.c.width; c.height = Math.round(this.kh * this.d); const g = c.getContext('2d'); g.scale(this.d, this.d); g.translate(0, -this.ky);
    g.fillStyle = '#0a0606'; g.fillRect(0, this.ky, this.W, this.kh);
    for (const m of this.whites) this._white(g, m, 0, null, 0);
    for (let m = this.lo; m <= this.hi; m++) if (isBlack(m)) this._black(g, m, 0, null, 0);
    return c;
  }
  _white(g, m, down, col, a) {
    const r = this.rect(m), y = r.y + down * 3, lip = Math.max(5, this.kh * 0.055), h = r.h - lip;
    const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, down ? '#a99f8d' : '#c9bfae'); gr.addColorStop(0.08, down ? '#d9d0bd' : '#efe8d9'); gr.addColorStop(0.85, down ? '#e6dcc8' : '#fbf6ea'); gr.addColorStop(1, '#fffdf6');
    g.fillStyle = gr; g.beginPath(); g.roundRect(r.x + 0.6, y, r.w - 1.2, h, [0, 0, 3, 3]); g.fill();
    g.fillStyle = down ? '#9c907a' : '#cabfa8'; g.beginPath(); g.roundRect(r.x + 0.6, y + h - 1, r.w - 1.2, lip - down * 3, [0, 0, 4, 4]); g.fill();
    g.fillStyle = 'rgba(60,40,20,.16)'; g.fillRect(r.x + r.w - 2, y, 1.4, h);
    if (col && a > 0) { const c = g.createLinearGradient(0, y, 0, y + h); c.addColorStop(0, rgba(col, a * 0.65)); c.addColorStop(1, rgba(col, a)); g.fillStyle = c; g.beginPath(); g.roundRect(r.x + 0.6, y, r.w - 1.2, h, [0, 0, 3, 3]); g.fill(); }
  }
  _black(g, m, down, col, a) {
    const r = this.rect(m), y = r.y, h = r.h + down * 2; g.fillStyle = 'rgba(0,0,0,.38)'; g.beginPath(); g.roundRect(r.x + 2, y, r.w + 1.5, h + 3 - down * 3, [0, 0, 4, 4]); g.fill();
    g.fillStyle = '#0b0909'; g.beginPath(); g.roundRect(r.x, y, r.w, h, [0, 0, 3, 3]); g.fill();
    const t = g.createLinearGradient(0, y, 0, y + h); t.addColorStop(0, '#241f1f'); t.addColorStop(0.8, '#383232'); t.addColorStop(0.9, '#5d5553'); t.addColorStop(1, '#171313');
    const bev = r.w * 0.14; g.fillStyle = t; g.beginPath(); g.roundRect(r.x + bev, y, r.w - 2 * bev, h - h * (0.09 - down * 0.04), [0, 0, 3, 3]); g.fill();
    if (col && a > 0) { g.fillStyle = rgba(col, a * 0.92); g.beginPath(); g.roundRect(r.x + bev * 0.6, y, r.w - 1.2 * bev, h - h * 0.06, [0, 0, 3, 3]); g.fill(); }
  }
  draw(now) {
    if (!this.W) return; const g = this.g, dt = Math.min(0.05, (now - (this.last ?? now)) / 1000); this.last = now; let busy = false;
    if (Math.abs(this.pos - this.shown) > 0.002) { const far = this.pos - this.shown; this.shown = Math.abs(far) > 8 ? this.pos : ease(this.shown, this.pos, 1 - Math.exp(-dt * 16)); busy = true; } else this.shown = this.pos;
    g.setTransform(this.d, 0, 0, this.d, 0, 0); g.clearRect(0, 0, this.W, this.H);
    if (this.fall) { if (this.road) this._road(g, now); else this._light(g); }
    this.base ??= this._keys(); g.drawImage(this.base, 0, 0, this.base.width, this.base.height, 0, this.ky, this.W, this.kh);
    const pulse = 0.82 + 0.18 * Math.sin(now / 260);
    const live = []; for (let m = this.lo; m <= this.hi; m++) { const k = this.keys.get(m), h = this.hints.get(m); if ((k && (k.v > 0.01 || k.glow > 0.01)) || h) live.push([m, k, h]); }
    const paint = (black) => { for (const [m, k, h] of live) if (isBlack(m) === black) {
      const col = k?.glow > 0.05 ? k.c : h ? HAND[h.hand] : null, a = k?.glow > 0.05 ? Math.max(k.glow * 0.95, h && !h.next ? 0.85 : 0) : h ? (h.next ? 0.24 : 0.86 * pulse) : 0;
      (black ? this._black : this._white).call(this, g, m, k?.v ?? 0, col, a);
    } };
    // whites, then every black again so a lit white never covers its neighbour
    paint(false); if (live.some(([m]) => !isBlack(m))) { const near = new Set(); for (const [m] of live) if (!isBlack(m)) for (const n of [m - 1, m + 1]) if (isBlack(n) && n >= this.lo && n <= this.hi) near.add(n); for (const n of near) this._black(g, n, 0, null, 0); } paint(true);
    g.textAlign = 'center';
    for (const [m, , h] of live) if (h && !h.next) {
      const r = this.rect(m), b = isBlack(m), s = Math.min(15, Math.max(9.5, r.w * (b ? 0.72 : 0.5))); g.fillStyle = '#fff'; let y = r.y + r.h - (b ? r.h * 0.16 : this.kh * 0.055 + 9);
      if (h.text) { g.font = `600 ${s}px Inter,sans-serif`; g.fillText(h.text, r.x + r.w / 2, y); y -= s * 1.35; }
      if (h.finger) { g.font = `700 ${s * 1.15}px Fraunces,serif`; g.fillText(h.finger, r.x + r.w / 2, y); }
    }
    if (this.fall === 0 || this.names) { // C marks and retuned keys
      const w = this.W / this.whites.length; g.font = `500 ${Math.min(11, w * 0.42)}px Inter,sans-serif`; g.fillStyle = 'rgba(90,70,50,.55)';
      for (const m of this.whites) if (m % 12 === 0 && w > 13 && !this.hints.has(m)) g.fillText('C' + (m / 12 - 1), this.rect(m).x + w / 2, this.ky + this.kh - this.kh * 0.055 - 6);
      for (let m = this.lo; m <= this.hi; m++) { const c = this.cents[m % 12]; if (c) { const r = this.rect(m), y = r.y + r.h - (isBlack(m) ? 8 : this.kh * 0.055 + 22); g.fillStyle = '#b3261e'; g.beginPath(); g.arc(r.x + r.w / 2, y - 3, Math.min(8, r.w * 0.36), 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = `600 ${Math.min(9.5, r.w * 0.42)}px Inter,sans-serif`; g.fillText(c < 0 ? '½♭' : '½♯', r.x + r.w / 2, y); } }
    }
    // felt and the line of light where notes land
    g.fillStyle = '#7d1522'; g.fillRect(0, this.ky - 2, this.W, 4);
    const sh = g.createLinearGradient(0, this.ky + 2, 0, this.ky + 14); sh.addColorStop(0, 'rgba(0,0,0,.5)'); sh.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = sh; g.fillRect(0, this.ky + 2, this.W, 12);
    if (this.fall) { g.globalCompositeOperation = 'lighter'; for (const [m, k] of live) if (k?.glow > 0.03) { const r = this.rect(m), H = this.ky * 0.75, b = g.createLinearGradient(0, this.ky, 0, this.ky - H); b.addColorStop(0, rgba(k.c, 0.5 * k.glow)); b.addColorStop(1, rgba(k.c, 0)); g.fillStyle = b; g.beginPath(); g.moveTo(r.x, this.ky); g.lineTo(r.x + r.w, this.ky); g.lineTo(r.x + r.w * 1.35, this.ky - H); g.lineTo(r.x - r.w * 0.35, this.ky - H); g.fill(); } g.globalCompositeOperation = 'source-over'; }
    if (this.sparks.length) { g.globalCompositeOperation = 'lighter'; for (const s of this.sparks) { s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 190 * dt; s.a -= dt * 1.5; if (s.a > 0) { g.fillStyle = rgba(s.c, s.a); g.beginPath(); g.arc(s.x, s.y, s.s, 0, 7); g.fill(); } } this.sparks = this.sparks.filter((s) => s.a > 0); g.globalCompositeOperation = 'source-over'; busy = true; }
    for (const k of this.keys.values()) { if (k.v > 0 && now - k.t > 130) { k.v = Math.max(0, k.v - dt * 7); busy = true; } else if (k.v > 0) busy = true; if (k.glow > 0) { k.glow = Math.max(0, k.glow - dt * 2.1); busy = true; } }
    if (this.hints.size && !still.matches) busy = true;
    if (busy) this.kick();
  }
  // ------------------------------------------------------------ the road (Concert view)
  // The same notes on a plane running to a vanishing point. d = distance ahead in quarter
  // notes; everything shrinks by 1/(1 + k·d) towards the horizon, as a real road would.
  proj(x, d) { const s = 1 / (1 + (Math.max(-0.35, d) / this.span) * 3.4), hy = this.ky * 0.06, cx = this.W / 2; return [cx + (x - cx) * s, hy + (this.ky - hy) * s, s]; }
  _quad(g, x0, x1, d0, d1) { const a = this.proj(x0, d0), b = this.proj(x1, d0), c = this.proj(x1, d1), e = this.proj(x0, d1); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(c[0], c[1]); g.lineTo(e[0], e[1]); g.closePath(); }
  _road(g, now) {
    const p = this.shown, W = this.W, far = this.span * 1.6, w = W / this.whites.length, enc = this.encore ?? 0; g.save(); g.beginPath(); g.rect(0, 0, W, this.ky); g.clip();
    const sky = g.createRadialGradient(W / 2, this.ky * 0.05, 4, W / 2, this.ky * 0.05, W * 0.55); sky.addColorStop(0, enc ? 'rgba(255,196,110,.75)' : 'rgba(255,150,90,.34)'); sky.addColorStop(0.35, enc ? 'rgba(220,90,50,.34)' : 'rgba(143,29,44,.26)'); sky.addColorStop(1, 'rgba(15,10,16,0)'); g.fillStyle = sky; g.fillRect(0, 0, W, this.ky);
    const bed = g.createLinearGradient(0, 0, 0, this.ky); bed.addColorStop(0, 'rgba(34,20,28,.2)'); bed.addColorStop(1, 'rgba(38,24,33,.96)'); g.fillStyle = bed; this._quad(g, 0, W, -0.35, far); g.fill();
    for (let m = this.lo; m <= this.hi; m++) if (isBlack(m)) { const r = this.rect(m); g.fillStyle = 'rgba(0,0,0,.26)'; this._quad(g, r.x, r.x + r.w, -0.35, far); g.fill(); }
    // lanes this passage uses glow faintly, so the eye knows where to look
    const used = new Map(); for (const n of this.notes) if (!n.dim && n.start > p - 0.2 && n.start < p + far && n.start >= this.from - 1e-3 && n.start < this.to) used.set(n.midi, n.hand); for (const [m, h] of used) { const r = this.rect(m); if (!r) continue; const l = g.createLinearGradient(0, this.ky, 0, this.ky * 0.1); l.addColorStop(0, rgba(HAND[h], 0.2)); l.addColorStop(1, rgba(HAND[h], 0)); g.fillStyle = l; this._quad(g, r.x, r.x + r.w, -0.35, far); g.fill(); }
    g.lineWidth = 1; for (const m of this.whites) if (m % 12 === 0 || m % 12 === 5) { const x = this.wi.get(m) * w, a = this.proj(x, -0.35), b = this.proj(x, far); g.strokeStyle = m % 12 === 0 ? 'rgba(255,235,205,.2)' : 'rgba(255,235,205,.08)'; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); }
    for (const b of this.bars) { const beats = Math.max(1, Math.round(b.len ?? 0)); for (let k = 0; k < beats; k++) { const d = b.start + k - p; if (d < -0.35 || d > far) continue; const a = this.proj(0, d), c = this.proj(W, d); g.strokeStyle = `rgba(255,235,205,${(k ? 0.09 : 0.34) * a[2]})`; g.lineWidth = k ? 1 : 2.4 * a[2] + 0.4; g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(c[0], c[1]); g.stroke(); if (!k && a[2] > 0.3) { g.fillStyle = `rgba(255,235,205,${0.6 * a[2]})`; g.font = `600 ${11 + 6 * a[2]}px Fraunces,serif`; g.textAlign = 'right'; g.fillText(b.label, a[0] - 8, a[1] + 4); } } }
    // candles along both edges, one pair per beat of road, lit as the player earns them
    for (let i = 0; i < 12; i++) { const d = ((i + 1) / 12) * this.span * 1.1, on = i < (this.candles ?? 0) || enc; for (const sd of [-1, 1]) { const [x, y, s] = this.proj(sd < 0 ? -w * 0.5 : W + w * 0.5, d - (d - 0) * 0); if (x < -20 || x > W + 20) continue; const h = 40 * s; g.fillStyle = on ? '#f6e6c6' : '#4a3b42'; g.fillRect(x - 3 * s, y - h, 6 * s, h); if (on) { const f = 0.85 + 0.15 * Math.sin(now / 90 + i * 2 + sd), R = 34 * s * f, gl = g.createRadialGradient(x, y - h - 7 * s, 0, x, y - h - 7 * s, R); gl.addColorStop(0, 'rgba(255,244,200,1)'); gl.addColorStop(0.22, 'rgba(255,180,90,.75)'); gl.addColorStop(1, 'rgba(255,120,40,0)'); g.fillStyle = gl; g.beginPath(); g.arc(x, y - h - 7 * s, R, 0, 7); g.fill(); } } }
    const vis = this.notes.filter((n) => n.start < p + far && n.start + n.dur > p - 0.3 && n.start >= this.from - 1e-3 && n.start < this.to - 1e-3).sort((a, b) => b.start - a.start);
    for (const n of vis) {
      const r = this.rect(n.midi); if (!r) continue; const d = n.start - p, gone = n.st === 'missed', hit = n.st === 'hit', c = gone ? [110, 90, 100] : enc && !n.dim ? n.hand === 'R' ? [255, 190, 90] : [150, 215, 255] : HAND[n.hand] ?? HAND.R, x0 = r.x + r.w * 0.08, x1 = r.x + r.w * 0.92, al = n.dim ? 0.16 : Math.min(1, (far - d) / (far * 0.3)) * (gone ? 0.5 : 1);
      if (n.dur > 0.4 && d + n.dur > 0) { const mx = (x0 + x1) / 2, tw = r.w * 0.2; g.fillStyle = rgba(c, al * (hit ? 0.95 : 0.45)); if (hit) { g.shadowColor = rgba(c, 1); g.shadowBlur = 16; } this._quad(g, mx - tw, mx + tw, Math.max(0, d), d + n.dur - 0.12); g.fill(); g.shadowBlur = 0; }
      if (hit || d < -0.3) continue; const th = Math.min(0.24, n.dur * 0.7) * (this.span / 5), a = this.proj(x0, d), H = Math.max(3, r.w * 0.24 * a[2]); // a solid tile: side, then a lit top
      g.fillStyle = rgba(c.map((v) => v * 0.38), al); const b = this.proj(x1, d); g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.lineTo(b[0], b[1] - H); g.lineTo(a[0], a[1] - H); g.closePath(); g.fill();
      if (!n.dim && !gone && d < 1.2) { g.shadowColor = rgba(c, 0.9); g.shadowBlur = 20 * (1.2 - Math.max(0, d)); } const e = this.proj(x1, d + th), f = this.proj(x0, d + th), top = g.createLinearGradient(0, f[1] - H, 0, a[1] - H); top.addColorStop(0, rgba(c, al)); top.addColorStop(1, rgba(c.map((v) => Math.min(255, v + 70)), al)); g.fillStyle = top; g.beginPath(); g.moveTo(a[0], a[1] - H); g.lineTo(b[0], b[1] - H); g.lineTo(e[0], e[1] - H); g.lineTo(f[0], f[1] - H); g.closePath(); g.fill(); g.shadowBlur = 0;
      const sz = (b[0] - a[0]) * 0.5; if (sz > 8 && !n.dim && !gone) { g.fillStyle = 'rgba(28,10,6,.88)'; g.font = `750 ${Math.min(17, sz)}px Inter,sans-serif`; g.textAlign = 'center'; const t = n.cents ? (n.cents < 0 ? '½♭' : '½♯') : n.finger; if (t) g.fillText(t, (a[0] + b[0]) / 2, (a[1] + f[1]) / 2 - H + Math.min(17, sz) * 0.36); }
    }
    // the line where notes are due, with a socket over each key in play
    g.strokeStyle = 'rgba(255,240,215,.85)'; g.lineWidth = 2; g.beginPath(); g.moveTo(0, this.ky - 3); g.lineTo(W, this.ky - 3); g.stroke(); for (const [m, h] of used) { const r = this.rect(m), k = this.keys.get(m); if (!r) continue; g.strokeStyle = rgba(HAND[h], 0.55 + 0.45 * (k?.v ?? 0)); g.lineWidth = 2.5; g.beginPath(); g.roundRect(r.x + r.w * 0.08, this.ky - 13, r.w * 0.84, 9, 4); g.stroke(); }
    g.restore();
    for (const q of (this.pops ??= [])) { const a = 1 - (now - q.t) / 620; if (a <= 0) continue; g.globalAlpha = a; g.fillStyle = q.c; g.textAlign = 'center'; g.font = `700 ${q.big ? 34 : 19}px Fraunces,serif`; g.fillText(q.s, q.x, this.ky - 34 - (1 - a) * 44); g.globalAlpha = 1; } this.pops = this.pops.filter((q) => now - q.t < 620); if (this.pops.length || (this.candles ?? 0) || enc) this.kick();
  }
  pop(midi, s, c, big = false) { const r = this.rect(midi) ?? { x: this.W / 2, w: 0 }; (this.pops ??= []).push({ x: big ? this.W / 2 : Math.max(44, Math.min(this.W - 44, r.x + r.w / 2)), s, c, big, t: performance.now() }); this.kick(); }
  _light(g) {
    const px = this.ky / this.span, p = this.shown, top = p + this.span + 0.5, W = this.W; g.save(); g.beginPath(); g.rect(0, 0, W, this.ky); g.clip();
    const w = W / this.whites.length; g.fillStyle = 'rgba(255,255,255,.022)'; for (let m = this.lo; m <= this.hi; m++) if (isBlack(m)) { const r = this.rect(m); g.fillRect(r.x, 0, r.w, this.ky); }
    g.fillStyle = 'rgba(255,255,255,.07)'; for (const m of this.whites) if (m % 12 === 0) g.fillRect(this.wi.get(m) * w - 0.5, 0, 1, this.ky);
    g.font = '600 12px Fraunces,serif'; g.textAlign = 'left';
    for (const b of this.bars) { if (b.start < p - 0.5 || b.start > top) continue; const y = this.ky - (b.start - p) * px; g.fillStyle = 'rgba(255,240,215,.14)'; g.fillRect(0, y - 0.5, W, 1); g.fillStyle = 'rgba(255,240,215,.42)'; g.fillText(b.label, 6, y - 5); }
    for (const n of this.notes) {
      if (n.start > top || n.start + n.dur < p - 0.4) continue; const r = this.rect(n.midi); if (!r) continue;
      const y1 = this.ky - (n.start - p) * px, y0 = this.ky - (n.start + n.dur - p) * px + 3, h = Math.max(7, y1 - y0), out = n.start < this.from - 1e-3 || n.start >= this.to - 1e-3 || n.dim, c = n.st === 'missed' || n.st === 'wrong' ? BAD : HAND[n.hand] ?? HAND.R, x = r.x + (isBlack(n.midi) ? 0.5 : r.w * 0.1), bw = isBlack(n.midi) ? r.w - 1 : r.w * 0.8, a = out ? 0.14 : n.st === 'hit' ? 1 : 0.9, near = !out && y1 > this.ky - 4 && y0 < this.ky;
      if (!out) { g.shadowColor = rgba(c, near ? 0.95 : 0.4); g.shadowBlur = near ? 22 : 9; }
      const gr = g.createLinearGradient(0, y0, 0, y1); gr.addColorStop(0, rgba(c, a * 0.42)); gr.addColorStop(1, rgba(near ? c.map((v) => Math.min(255, v + 50)) : c, a)); g.fillStyle = gr; g.beginPath(); g.roundRect(x, y1 - h, bw, h, Math.min(6, bw / 3)); g.fill(); g.shadowBlur = 0;
      if (!out) { g.fillStyle = 'rgba(255,255,255,.75)'; g.beginPath(); g.roundRect(x + 2, y1 - 3, bw - 4, 2, 1); g.fill(); }
      const txt = n.cents ? (n.cents < 0 ? '½♭' : '½♯') : n.finger; if (txt && h > 17 && bw > 9 && !out) { g.fillStyle = n.cents ? '#fff' : 'rgba(20,8,4,.82)'; g.font = `700 ${Math.min(13, bw * 0.75)}px Inter,sans-serif`; g.textAlign = 'center'; g.fillText(txt, x + bw / 2, y1 - 7); g.textAlign = 'left'; g.font = '600 12px Fraunces,serif'; }
    }
    const f = g.createLinearGradient(0, 0, 0, this.ky * 0.4); f.addColorStop(0, 'rgba(15,10,16,1)'); f.addColorStop(1, 'rgba(15,10,16,0)'); g.fillStyle = f; g.fillRect(0, 0, W, this.ky * 0.4); g.restore();
  }
}
