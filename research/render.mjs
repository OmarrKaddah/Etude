// Renders scores with real recorded piano samples (Salamander Grand, CC BY 3.0) and
// then degrades them the way a phone or laptop on an old upright would: room reverb,
// background noise, a thin microphone, a piano tuned flat with uneven unisons.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const CACHE = path.join(ROOT, 'research', '.cache');
export const SR = 44100;
const NAMES = { C: 0, 'D#': 3, 'F#': 6, A: 9 };
const layers = new Map();

// A second held-out piano: any folder of <midi>.mp3 one-shots, e.g. FluidR3's grand.
function loadFolder(dir) {
  if (layers.has(dir)) return layers.get(dir);
  mkdirSync(CACHE, { recursive: true }); const out = [], tag = path.basename(dir);
  for (let m = 21; m <= 108; m += 2) { const f = path.join(dir, `${m}.mp3`); if (!existsSync(f)) continue; const c = path.join(CACHE, `${tag}-${m}.f32`); if (!existsSync(c)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', f, '-ac', '1', '-ar', String(SR), '-f', 'f32le', c]); const b = readFileSync(c), d = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength)); let pk = 1e-9; for (const x of d) pk = Math.max(pk, Math.abs(x)); let s = 0; while (s < d.length && Math.abs(d[s]) < pk * 0.02) s++; out.push({ midi: m, d: d.subarray(Math.max(0, s - 40)).map((x) => (x / pk) * 0.3) }); }
  layers.set(dir, out); return out;
}
function loadLayer(v) {
  if (layers.has(v)) return layers.get(v);
  mkdirSync(CACHE, { recursive: true });
  const dir = path.join(ROOT, 'node_modules', '@audio-samples', `piano-mp3-velocity${v}`, 'audio');
  const out = [];
  for (let o = 0; o <= 8; o++) for (const [n, pc] of Object.entries(NAMES)) {
    const f = path.join(dir, `${n}${o}v${v}.mp3`);
    if (!existsSync(f)) continue;
    const c = path.join(CACHE, `${n.replace('#', 's')}${o}v${v}.f32`);
    if (!existsSync(c)) execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', f, '-ac', '1', '-ar', String(SR), '-f', 'f32le', c]);
    const b = readFileSync(c);
    const d = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    // trim the lead-in so an onset is where the hammer hits
    let pk = 0; for (const x of d) pk = Math.max(pk, Math.abs(x));
    let s = 0; while (s < d.length && Math.abs(d[s]) < pk * 0.02) s++;
    out.push({ midi: (o + 1) * 12 + pc, d: d.subarray(Math.max(0, s - 40)) });
  }
  layers.set(v, out);
  return out;
}

export function rng(seed) { let a = seed >>> 0; return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; }; }

// notes: [{midi, time, dur, vel 0..1}] in seconds
export function renderNotes(notes, { cents = 0, spread = 0, pedal = false, seed = 1, tail = 1.2, folder = null } = {}) {
  const r = rng(seed);
  const end = Math.max(...notes.map((n) => n.time + n.dur)) + tail;
  const out = new Float32Array(Math.ceil(end * SR));
  const off = new Map();
  for (const n of notes) {
    const v = n.vel ?? 0.6;
    const L = folder ? loadFolder(folder) : loadLayer(v < 0.45 ? 4 : v < 0.75 ? 8 : 12);
    let best = L[0]; for (const s of L) if (Math.abs(s.midi - n.midi) < Math.abs(best.midi - n.midi)) best = s;
    if (!off.has(n.midi)) off.set(n.midi, (r() - 0.5) * 2 * spread);
    const rate = 2 ** ((n.midi - best.midi + (cents + off.get(n.midi)) / 100) / 12);
    const start = Math.round(n.time * SR), g = 0.35 + 0.65 * v;
    const relAt = Math.round((n.dur + (pedal ? 0.6 : 0)) * SR), rel = Math.exp(-1 / (0.07 * SR));
    let env = 1;
    for (let i = 0; start + i < out.length; i++) {
      const p = i * rate, k = p | 0;
      if (k + 1 >= best.d.length) break;
      if (i > relAt) { env *= rel; if (env < 1e-4) break; }
      out[start + i] += (best.d[k] + (best.d[k + 1] - best.d[k]) * (p - k)) * g * env;
    }
  }
  return out;
}

export function degrade(x, { rt60 = 0, wet = 0.35, snr = Infinity, thin = false, seed = 7 } = {}) {
  const r = rng(seed);
  let y = Float32Array.from(x);
  if (rt60 > 0) {
    // Schroeder reverb: enough to smear onsets like a tiled living room
    const combs = [0.0297, 0.0371, 0.0411, 0.0437].map((t) => ({ n: Math.round(t * SR), g: 10 ** ((-3 * t) / rt60) }));
    const wetSig = new Float32Array(y.length);
    for (const c of combs) { const b = new Float32Array(c.n); let i = 0; for (let k = 0; k < y.length; k++) { const o = b[i]; wetSig[k] += o / 4; b[i] = y[k] + o * c.g; i = (i + 1) % c.n; } }
    for (const [t, g] of [[0.005, 0.7], [0.0017, 0.7]]) { const n = Math.round(t * SR), b = new Float32Array(n); let i = 0; for (let k = 0; k < y.length; k++) { const o = b[i], v = wetSig[k] + o * g; b[i] = v; wetSig[k] = o - v * g; i = (i + 1) % n; } }
    for (let k = 0; k < y.length; k++) y[k] = y[k] * (1 - wet * 0.4) + wetSig[k] * wet;
  }
  if (thin) { // one-pole high-pass at 130 Hz, low-pass at 7 kHz
    const a = Math.exp((-2 * Math.PI * 130) / SR), b = 1 - Math.exp((-2 * Math.PI * 7000) / SR);
    let lp = 0, px = 0, hp = 0;
    for (let k = 0; k < y.length; k++) { hp = a * (hp + y[k] - px); px = y[k]; lp += b * (hp - lp); y[k] = lp; }
  }
  let pk = 1e-9; for (const v of y) pk = Math.max(pk, Math.abs(v));
  for (let k = 0; k < y.length; k++) y[k] *= 0.4 / pk;
  if (snr < Infinity) {
    let e = 0; for (const v of y) e += v * v; const rms = Math.sqrt(e / y.length), g = rms * 10 ** (-snr / 20);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let k = 0; k < y.length; k++) { const w = r() * 2 - 1; b0 = 0.997 * b0 + 0.029591 * w; b1 = 0.985 * b1 + 0.032534 * w; b2 = 0.95 * b2 + 0.048056 * w; y[k] += (b0 + b1 + b2 + 0.05 * w) * g * 6; }
  }
  return y;
}

export function writeWav(file, x, sr = SR) {
  const b = Buffer.alloc(44 + x.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + x.length * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(sr, 24); b.writeUInt32LE(sr * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(x.length * 2, 40);
  for (let i = 0; i < x.length; i++) b.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(x[i] * 32767))), 44 + i * 2);
  writeFileSync(file, b);
}

// Play a score like a person: tempo, small timing jitter, voiced melody.
export function perform(score, { tempo = score.tempo, jitter = 0.012, seed = 3, from = 0, to = Infinity, lead = 0.6 } = {}) {
  const r = rng(seed), g = () => (r() + r() + r() - 1.5) * 1.15;
  return score.notes.filter((n) => n.start >= from - 1e-4 && n.start < to - 1e-4).map((n) => ({
    midi: n.midi, time: lead + ((n.start - from) * 60) / tempo + g() * jitter,
    dur: Math.max(0.08, (n.dur * 60) / tempo * 0.95), vel: Math.max(0.2, Math.min(0.95, (n.hand === 'R' ? 0.66 : 0.48) + g() * 0.08)), hand: n.hand, start: n.start,
  })).sort((a, b) => a.time - b.time);
}
