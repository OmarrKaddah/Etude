// Runs the ear away from the interface, so drawing never costs a note.
import { Ear, loadEar } from './ear.js';
let ear = null; const queue = [];
const feed = ({ x, t }) => { const at = t - ear.total / 22050; ear.shift = ear.shift === undefined ? at : ear.shift + 0.02 * (at - ear.shift); for (const f of ear.push(x)) { const s = ear.shift; postMessage({ time: f.time + s, onsets: f.onsets.map((o) => ({ ...o, time: o.time + s })), snd: f.snd }); } };
onmessage = async ({ data }) => {
  if (data.init) { try { ear = new Ear(await loadEar(), data.init); postMessage({ ready: true }); queue.splice(0).forEach(feed); } catch (e) { postMessage({ error: String(e.message ?? e) }); } return; }
  if (ear) feed(data); else if (queue.length < 200) queue.push(data);
};
