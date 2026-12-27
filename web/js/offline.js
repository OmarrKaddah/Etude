// Hearing a whole recording at leisure, in a worker-free loop that yields to the page.
import { Ear, loadEar } from './ear.js';
import { analyzeBuffer } from './follower.js';
export async function hearAll(samples, sampleRate, { a4 = 440, onProgress, thr = 0.4 } = {}) {
  let model; try { model = await loadEar(); } catch { return analyzeBuffer(samples, sampleRate, { a4 }, { onProgress }); }
  const ear = new Ear(model, { sampleRate, a4: a4 ?? 440, lo: thr, hi: thr }), N = Math.round(sampleRate * 0.5), out = [];
  for (let i = 0; i < samples.length; i += N) { for (const f of ear.push(samples.subarray(i, i + N))) for (const o of f.onsets) if (!o.again) out.push(o); onProgress?.(Math.min(1, i / samples.length)); await new Promise((r) => setTimeout(r, 0)); }
  return out;
}
