// MusicXML library -> JSON notes for the training-data generator.
// usage: node dump_scores.mjs <folder of .mxl files> <out.json>
import fs from 'node:fs'; import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { readMusicXML } from '../../web/js/musicxml.js'; import { readMxl } from '../../web/js/zip.js';
const [dir, out] = process.argv.slice(2);
// pieces used by the benchmark never appear in training
const HELD = /minuet|elise|prelude_i_|846|gymnop|twinkle|ode_to_joy|entertainer|no\._4_in_e|a_minorchopin/i;
const res = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.mxl') && !HELD.test(x))) {
  try {
    const b = fs.readFileSync(path.join(dir, f));
    const { score: s } = readMusicXML(await readMxl(b.buffer.slice(b.byteOffset, b.byteOffset + b.length)), { DOMParserImpl: DOMParser });
    res.push({ name: f, tempo: s.tempo, notes: s.notes.map((n) => [n.midi, +n.start.toFixed(4), +n.dur.toFixed(4), n.hand === 'R' ? 1 : 0]) });
  } catch (e) { console.error(f, e.message); }
}
fs.writeFileSync(out, JSON.stringify(res)); console.log(res.length, 'scores', res.reduce((a, s) => a + s.notes.length, 0), 'notes');
