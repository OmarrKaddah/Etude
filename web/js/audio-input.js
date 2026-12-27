// Everything Étude can hear you with: a microphone in front of a real piano, a MIDI
// keyboard, the keys on screen or the computer keyboard, and recordings made elsewhere.
import { AudioPipeline } from './follower.js';
import { synth } from './synth.js';

export const micConstraints = { audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 } };

// Opens the microphone and streams raw samples: cb(Float32Array, ctxTimeOfFirstSample)
export async function openMic(cb) {
  const ctx = synth.ensure();
  if (!navigator.mediaDevices?.getUserMedia) throw Object.assign(new Error('blocked'), { name: 'NotAllowedError' });
  const stream = await navigator.mediaDevices.getUserMedia(micConstraints), src = ctx.createMediaStreamSource(stream);
  let node, close;
  try {
    await ctx.audioWorklet.addModule(new URL('./capture-worklet.js', import.meta.url));
    node = new AudioWorkletNode(ctx, 'etude-capture', { numberOfOutputs: 0, channelCount: 1, channelCountMode: 'explicit' });
    node.port.onmessage = ({ data }) => cb(data.x, data.t); src.connect(node); close = () => { node.port.onmessage = null; };
  } catch { // very old browsers
    node = ctx.createScriptProcessor(1024, 1, 1); const mute = ctx.createGain(); mute.gain.value = 0;
    node.onaudioprocess = (e) => cb(new Float32Array(e.inputBuffer.getChannelData(0)), e.playbackTime - 1024 / ctx.sampleRate); src.connect(node); node.connect(mute).connect(ctx.destination); close = () => { node.onaudioprocess = null; node.disconnect(); };
  }
  return { sampleRate: ctx.sampleRate, stop() { close(); try { src.disconnect(); } catch { /* gone */ } stream.getTracks().forEach((t) => t.stop()); } };
}

export class MicInput {
  constructor({ calibration = {}, latencyMs = 0, onFrame, onLevel, keep = true }) { Object.assign(this, { cal: calibration, latency: latencyMs / 1000, onFrame, onLevel, keep }); this.chunks = []; this.samples = 0; this.engine = 'network'; }
  async start() {
    const ctx = synth.ensure();
    const level = (x) => { let p = 0; for (const v of x) p = Math.max(p, Math.abs(v)); this.onLevel?.(p); };
    let worker = null, pipe = null, ring = null;
    const classic = () => { // no worker or model: the spectral listener
      this.engine = 'spectral'; pipe = new AudioPipeline({ sampleRate: ctx.sampleRate, fftSize: 8192, calibration: this.cal }); ring = new Float32Array(8192);
    };
    try {
      worker = this.worker = new Worker(new URL('./ear-worker.js', import.meta.url), { type: 'module' });
      worker.onmessage = ({ data }) => { if (data.error) { console.warn('ear:', data.error); worker = null; classic(); } else if (!data.ready) this.onFrame?.({ ...data, time: data.time - this.latency, onsets: data.onsets.map((o) => ({ ...o, time: o.time - this.latency })), network: true }); };
      worker.onerror = (e) => { console.warn('ear worker', e.message); worker = null; classic(); };
      worker.postMessage({ init: { sampleRate: ctx.sampleRate, a4: this.cal.a4 ?? 440 } });
    } catch { classic(); }
    let since = 0;
    this.mic = await openMic((x, t) => {
      level(x); if (this.keep && this.samples < ctx.sampleRate * 900) { if (!this.chunks.length) this.t0 = t; this.chunks.push(x.slice()); this.samples += x.length; }
      if (worker) worker.postMessage({ x, t }, [x.buffer]);
      else if (pipe) { ring.copyWithin(0, x.length); ring.set(x, ring.length - x.length); since += x.length; if (since >= ctx.sampleRate * 0.02) { since = 0; this.onFrame?.(pipe.process(ring, t + x.length / ctx.sampleRate - this.latency)); } }
    });
    return this;
  }
  // what was recorded, for playing back and for the second listen
  take() { const s = new Float32Array(this.samples); let o = 0; for (const c of this.chunks) { s.set(c, o); o += c.length; } return { samples: s, sampleRate: synth.ctx.sampleRate, t0: (this.t0 ?? 0) - this.latency }; }
  stop() { this.mic?.stop(); this.worker?.terminate(); }
}

// Decode any audio (or video) file the browser understands to mono samples.
export async function decodeFile(file, targetRate = null) {
  const buf = await synth.ensure().decodeAudioData(await file.arrayBuffer());
  let mono = new Float32Array(buf.length), rate = buf.sampleRate;
  for (let c = 0; c < buf.numberOfChannels; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) mono[i] += d[i] / buf.numberOfChannels; }
  if (targetRate && targetRate !== rate) { mono = await resample(mono, rate, targetRate); rate = targetRate; }
  return { samples: mono, sampleRate: rate, duration: mono.length / rate };
}
export async function resample(x, from, to) {
  if (from === to) return x; const off = new OfflineAudioContext(1, Math.ceil((x.length * to) / from), to), b = off.createBuffer(1, x.length, from); b.copyToChannel(x, 0);
  const s = off.createBufferSource(); s.buffer = b; s.connect(off.destination); s.start(); return (await off.startRendering()).getChannelData(0);
}

const sureNote = (midi, t, extra) => ({ time: t, onsets: [{ midi, time: t, p: 1, sure: true, strength: 3 }], active: [midi], attack: true, sal: new Float32Array(88), rising: () => 0, ...extra });

// A MIDI keyboard: no guessing at all.
export class MidiInput {
  constructor({ onFrame, onState, sound = () => false }) { this.onFrame = onFrame; this.onState = onState; this.sound = sound; this.held = new Map(); this.names = []; }
  async start() {
    if (!navigator.requestMIDIAccess) throw new Error('This browser has no MIDI support. Chrome, Edge and Firefox do.');
    const a = this.access = await navigator.requestMIDIAccess(); const bind = () => { this.names = []; for (const i of a.inputs.values()) { this.names.push(i.name); i.onmidimessage = (e) => this.msg(e.data); } this.onState?.(this.names); }; a.onstatechange = bind; bind(); return this;
  }
  msg([st, d1, d2]) {
    const type = st & 0xf0; if (type === 0x90 && d2 > 0) { const t = synth.now(); if (this.sound()) this.held.set(d1, synth.note(d1, t, 12, d2 / 127)); this.onFrame?.(sureNote(d1, t, { midi: true, vel: d2 / 127 })); }
    else if (type === 0x80 || type === 0x90) { synth.release(this.held.get(d1)); this.held.delete(d1); }
  }
  stop() { for (const i of this.access?.inputs.values() ?? []) i.onmidimessage = null; if (this.access) this.access.onstatechange = null; }
}

// Clicks on the drawn keyboards and the computer keyboard.
const KEYMAP = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16 };
export class VirtualInput {
  constructor({ onFrame, octave = 4 }) {
    this.onFrame = onFrame; this.octave = octave; this.held = new Map(); const down = new Map();
    this.kd = (e) => {
      if (e.repeat || e.metaKey || e.ctrlKey || e.altKey || /input|textarea|select/i.test(document.activeElement?.tagName ?? '') && document.activeElement.type !== 'range') return;
      if (e.code === 'KeyZ') this.octave = Math.max(1, this.octave - 1); else if (e.code === 'KeyX') this.octave = Math.min(7, this.octave + 1);
      else if (e.code in KEYMAP) { e.preventDefault(); const m = (this.octave + 1) * 12 + KEYMAP[e.code]; down.set(e.code, m); this.press(m); }
    };
    this.ku = (e) => { if (down.has(e.code)) { this.release(down.get(e.code)); down.delete(e.code); } };
  }
  attach() { addEventListener('keydown', this.kd); addEventListener('keyup', this.ku); return this; }
  press(midi, vel = 0.65) { const t = synth.now(); synth.release(this.held.get(midi)); this.held.set(midi, synth.note(midi, t, 8, vel)); this.onFrame?.(sureNote(midi, t, { virtual: true, vel })); }
  release(midi) { synth.release(this.held.get(midi), 0.12); this.held.delete(midi); }
}
