// Audio -> notes with Spotify's Basic Pitch (Apache-2.0), run in the browser with
// TensorFlow.js. Both are vendored (web/vendor) and loaded only when needed.
import { decodeFile } from './audio-input.js';

let lib = null;
async function load() {
  if (!lib) lib = await import('../vendor/basic-pitch.js');
  return lib;
}

// The weights ship as base64 inside a JSON file (static hosts and Claude's artifact
// host serve .json everywhere, raw .bin not always), then load from memory.
async function loadModel(tf) {
  const base = new URL('../vendor/basic-pitch-model/', import.meta.url);
  const [mj, wj] = await Promise.all([fetch(new URL('model.json', base)).then((r) => r.json()), fetch(new URL('weights.json', base)).then((r) => r.json())]);
  const bin = Uint8Array.from(atob(wj.data), (c) => c.charCodeAt(0)).buffer;
  return tf.loadGraphModel(tf.io.fromMemory({
    modelTopology: mj.modelTopology, format: mj.format, generatedBy: mj.generatedBy, convertedBy: mj.convertedBy,
    signature: mj.signature, userDefinedMetadata: mj.userDefinedMetadata, modelInitializer: mj.modelInitializer,
    weightSpecs: mj.weightsManifest.flatMap((g) => g.weights), weightData: bin,
  }));
}

export async function transcribeFile(file, { onProgress = () => {}, onsetThresh = 0.5, frameThresh = 0.3, minNoteLen = 11 } = {}) {
  onProgress(0, 'Decoding audio');
  const { samples, duration } = await decodeFile(file, 22050);
  onProgress(0.02, 'Loading the transcription model');
  const bp = await load();
  const model = new bp.BasicPitch(loadModel(bp.tf));
  const frames = [], onsets = [], contours = [];
  await model.evaluateModel(samples, (f, o, c) => { frames.push(...f); onsets.push(...o); contours.push(...c); }, (p) => onProgress(0.05 + 0.9 * p, 'Listening to the recording'));
  onProgress(0.97, 'Extracting notes');
  const events = bp.outputToNotesPoly(frames, onsets, onsetThresh, frameThresh, minNoteLen);
  const timed = bp.noteFramesToTime(bp.addPitchBendsToNoteEvents(contours, events));
  const notes = timed
    .map((n) => {
      let midi = n.pitchMidi, cents = 0;
      if (n.pitchBends?.length >= 4) {
        const core = n.pitchBends.slice(Math.floor(n.pitchBends.length * 0.2), Math.ceil(n.pitchBends.length * 0.8));
        const med = [...core].sort((a, b) => a - b)[core.length >> 1] * (100 / 3); // Basic Pitch bends are in 1/3 semitone bins
        if (Math.abs(med) >= 35 && Math.abs(med) <= 65) cents = med < 0 ? -50 : 50;
      }
      return { midi, ...(cents ? { cents } : {}), start: n.startTimeSeconds, dur: n.durationSeconds, vel: Math.max(20, Math.min(127, Math.round(n.amplitude * 127))) };
    })
    .filter((n) => n.midi >= 21 && n.midi <= 108)
    .sort((a, b) => a.start - b.start);
  onProgress(1, 'Done');
  return { notes, duration };
}
