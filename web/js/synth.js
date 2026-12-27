// The instrument you hear. Three stops, like the piano-organ this app was made for:
//   piano       – recorded Salamander Grand (Alexander Holm, CC BY 3.0), one sample per
//                 minor third, softened by a filter for quiet notes
//   harpsichord – FluidR3 samples (Frank Wen, MIT)
//   harmonium   – free reeds, synthesised: two slightly detuned ranks, a 4' flute, bellows
// Every note can carry a cents offset, so quarter tones sound where they should.
import { midiToFreq } from './music.js';

const PIANO = [21, 24, 27, 30, 33, 36, 39, 42, 45, 48, 51, 54, 57, 60, 63, 66, 69, 72, 75, 78, 81, 84, 87, 90, 93, 96, 99, 102, 105, 108];
const HARPS = Array.from({ length: 13 }, (_, i) => 36 + 5 * i);
export const STOPS = { piano: 'Piano', harmonium: 'Harmonium', harpsichord: 'Harpsichord' };

export class Synth {
  constructor() { this.ctx = null; this.master = null; this.voices = new Set(); this.stop = 'piano'; this.tuning = new Array(12).fill(0); this.bufs = { piano: new Map(), harpsichord: new Map() }; this.listeners = new Set(); }
  ensure() {
    if (!this.ctx) {
      const AC = globalThis.AudioContext || globalThis.webkitAudioContext;
      this.ctx = new AC({ latencyHint: 'interactive' });
      const c = this.ctx;
      this.master = c.createGain(); this.master.gain.value = 0.9;
      this.dry = c.createGain(); this.wet = c.createGain(); this.wet.gain.value = 0.22;
      const comp = c.createDynamicsCompressor(); comp.threshold.value = -14; comp.ratio.value = 3;
      const rev = c.createConvolver(), n = Math.round(c.sampleRate * 1.9), ir = c.createBuffer(2, n, c.sampleRate);
      for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); let lp = 0; for (let i = 0; i < n; i++) { const t = i / c.sampleRate, a = 0.5 * Math.exp(-3 * t) + 0.12; lp += a * ((Math.random() * 2 - 1) - lp); d[i] = lp * Math.exp(-3.4 * t) * (t < 0.012 ? 0 : 1); } }
      rev.buffer = ir;
      this.master.connect(this.dry).connect(comp); this.master.connect(rev).connect(this.wet).connect(comp); comp.connect(c.destination);
      this.clicks = c.createGain(); this.clicks.gain.value = 0.7; this.clicks.connect(c.destination);
      this.load('piano');
    }
    if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
    return this.ctx;
  }
  now() { return this.ensure().currentTime; }
  async load(stop, listOverride = null) {
    const full = stop === 'piano' ? PIANO : stop === 'harpsichord' ? HARPS : [], map = this.bufs[stop];
    if (!map) return;
    if (!listOverride && map.busy) return map.busy;
    const list = listOverride ?? (stop === 'piano' ? full.filter((m) => m >= 33 && m <= 90) : full);
    // middle of the keyboard first, in small batches so static hosts do not reject a burst of 30 fetches
    const queue = [...list].filter((m) => !map.has(m)).sort((a, b) => Math.abs(a - 62) - Math.abs(b - 62));
    const worker = async () => {
      while (queue.length) {
        const m = queue.shift();
        try {
          const r = await fetch(new URL(`../sounds/${stop}/${m}.mp3`, import.meta.url));
          if (r.ok) map.set(m, await this.ctx.decodeAudioData(await r.arrayBuffer()));
        } catch { /* the additive voice covers it */ }
      }
    };
    const p = Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker));
    if (!listOverride) map.busy = p;
    return p;
  }
  setStop(s) { this.stop = s; this.ensure(); this.load(s); }
  setTuning(t) { this.tuning = t ?? new Array(12).fill(0); }
  onNote(fn) { this.listeners.add(fn); return () => this.listeners.delete(fn); }

  note(midi, when, dur, vel = 0.7, { cents = null, stop = this.stop } = {}) {
    const ctx = this.ensure(), t0 = Math.max(when, ctx.currentTime), c = cents ?? this.tuning[((midi % 12) + 12) % 12];
    const g = ctx.createGain(); g.connect(this.master);
    const v = { g, nodes: [], t0 }; this.voices.add(v);
    const end = (node) => { node.onended = () => { this.voices.delete(v); g.disconnect(); }; };
    if (stop === 'harmonium') {
      const f = midiToFreq(midi) * 2 ** (c / 1200);
      this.reed ??= ctx.createPeriodicWave(new Float32Array(13), Float32Array.from([0, 1, 0.62, 0.55, 0.32, 0.3, 0.2, 0.16, 0.1, 0.09, 0.05, 0.04, 0.03]));
      const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = 2600; lp.connect(g);
      for (const [r, d, a] of [[1, -3, 0.5], [1, 4, 0.4], [2, 0, 0.18]]) { const o = ctx.createOscillator(), og = ctx.createGain(); if (r === 1) o.setPeriodicWave(this.reed); o.frequency.value = f * r; o.detune.value = d; og.gain.value = a; o.connect(og).connect(lp); o.start(t0); o.stop(t0 + dur + 0.4); v.nodes.push(o); }
      const a = 0.16 * (0.5 + vel * 0.5); g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(a, t0 + 0.07); g.gain.setValueAtTime(a, t0 + Math.max(0.08, dur)); g.gain.linearRampToValueAtTime(0, t0 + Math.max(0.08, dur) + 0.12); end(v.nodes[0]);
    } else {
      const map = this.bufs[stop];
      if (stop === 'piano' && (midi < 33 || midi > 90)) {
        const nearest = PIANO.reduce((a, b) => (Math.abs(b - midi) < Math.abs(a - midi) ? b : a), 60);
        if (!map.has(nearest) && !this._loadingExt?.has(nearest)) { (this._loadingExt ??= new Set()).add(nearest); this.load('piano', [nearest]); }
      }
      let best = null; if (map?.size) for (const k of map.keys()) if (best === null || Math.abs(k - midi) < Math.abs(best - midi)) best = k;
      if (best !== null && Math.abs(best - midi) <= 8) {
        const s = ctx.createBufferSource(); s.buffer = map.get(best); s.playbackRate.value = 2 ** ((midi - best + c / 100) / 12);
        const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.Q.value = 0.2; lp.frequency.value = stop === 'piano' ? 900 + 15000 * vel ** 2.2 : 14000; s.connect(lp).connect(g); s.start(t0); v.nodes.push(s);
        const a = stop === 'piano' ? 1.5 * vel ** 1.4 : 0.5; g.gain.setValueAtTime(a, t0); g.gain.setValueAtTime(a, t0 + dur); g.gain.setTargetAtTime(0, t0 + dur, midi > 88 ? 0.6 : 0.09); s.stop(t0 + dur + 0.8); end(s);
      } else { // while samples load: stiff-string partials
        const f = midiToFreq(midi) * 2 ** (c / 1200), dec = 0.9 + (108 - midi) / 30;
        g.gain.setValueAtTime(0, t0); g.gain.linearRampToValueAtTime(0.1 * vel, t0 + 0.005); g.gain.exponentialRampToValueAtTime(0.02 * vel, t0 + Math.max(0.05, Math.min(dur, dec))); g.gain.setTargetAtTime(0.0001, t0 + dur, 0.08);
        for (let h = 1; h <= 5; h++) { const o = ctx.createOscillator(), og = ctx.createGain(); og.gain.value = [1, 0.45, 0.22, 0.12, 0.06][h - 1]; o.frequency.value = h * f * Math.sqrt(1 + 3e-4 * h * h); o.connect(og).connect(g); o.start(t0); o.stop(t0 + dur + 0.6); v.nodes.push(o); }
        end(v.nodes[0]);
      }
    }
    const lead = (t0 - ctx.currentTime) * 1000;
    if (this.listeners.size && lead < 60) for (const f of this.listeners) f(midi, vel, dur);
    return v;
  }
  release(v, tail = 0.09) { if (!v || !this.ctx) return; const t = this.ctx.currentTime; try { v.g.gain.cancelScheduledValues(t); v.g.gain.setTargetAtTime(0, t, tail); for (const n of v.nodes) n.stop(t + tail * 8); } catch { /* already over */ } }

  // Metronome: a short filtered knock. It has no pitch, so the microphone never takes it for a note.
  _knock(when, fc, len, amp, q = 1.2) {
    const ctx = this.ensure(); if (!this.noise) { this.noise = ctx.createBuffer(1, ctx.sampleRate * 0.3, ctx.sampleRate); const d = this.noise.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
    const s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain(); s.buffer = this.noise; f.type = 'bandpass'; f.frequency.value = fc; f.Q.value = q;
    const t = Math.max(when, ctx.currentTime); g.gain.setValueAtTime(amp, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len); s.connect(f).connect(g).connect(this.clicks); s.start(t, Math.random() * 0.1, len + 0.02);
    const v = { g, nodes: [s] }; this.voices.add(v); s.onended = () => this.voices.delete(v);
  }
  click(when, accent = false) { this._knock(when, accent ? 3400 : 2300, 0.045, accent ? 1.5 : 0.8); }
  stroke(when, k) { if (k === 'D') { this._knock(when, 95, 0.22, 5, 2.5); this._knock(when, 700, 0.03, 0.6); } else this._knock(when, k === 'T' ? 3000 : 2400, k === 'T' ? 0.06 : 0.035, k === 'T' ? 1.6 : 0.7, 0.8); }

  stopAll() { for (const v of [...this.voices]) this.release(v, 0.02); this.voices.clear(); }
}
export const synth = new Synth();
