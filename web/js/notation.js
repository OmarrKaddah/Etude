// Sheet music via OpenSheetMusicDisplay: render, cursor, result colouring, bar boxes.

import { writeMusicXML } from './musicxml.js';
import { makeScore, measureStart, measureCount, barTime, scoreEnd, EPS, bars } from './score.js';

// The part of a score between two bars, re-based to start at 0. Long pieces are
// engraved a section at a time: drawing hundreds of bars at once freezes the page.
export function sliceScore(score, fromBar, toBar) {
  const n = measureCount(score);
  const a = Math.max(0, fromBar), b = Math.min(n - 1, toBar);
  const qa = measureStart(score, a), qb = b + 1 >= n ? scoreEnd(score) + 1 : measureStart(score, b + 1);
  const notes = score.notes.filter((x) => x.start >= qa - EPS && x.start < qb - EPS).map((x) => ({ ...x, start: x.start - qa, dur: Math.min(x.dur, qb - x.start) }));
  const meters = (score.meters ?? []).filter((m) => m.at > qa + EPS && m.at < qb - EPS).map((m) => ({ at: m.at - qa, time: m.time }));
  const keys = (score.keys ?? []).filter((k) => k.at > qa + EPS && k.at < qb - EPS).map((k) => ({ at: k.at - qa, fifths: k.fifths }));
  const fifths = [score.fifths, ...(score.keys ?? []).filter((k) => k.at <= qa + EPS).map((k) => k.fifths)].pop();
  return { score: makeScore({ ...score, id: score.id, notes, meters, keys, fifths, time: barTime(score, a), xml: undefined, barlist: score.barlist?.slice(a, b + 1).map((x) => ({ ...x, start: x.start - qa })), pickup: a === 0 ? score.pickup : 0 }), offset: qa, firstNumber: score.pickup > EPS ? a : a + 1 };
}

// OSMD's halfTone is MIDI - 12 in v1.9; the offset is verified against the score at runtime.
let HALFTONE_OFFSET = 12;

export class ScoreView {
  constructor(el, { zoom = 1 } = {}) { this.el = el; this.zoom = zoom; this.osmd = null; this.score = null; this.curQn = -1; this.offset = 0; }

  get ready() { return !!this.osmd; }
  sameSource(full) { return !!(this.osmd && this.orig && full.xml && this.src === full.xml); }

  // bars: [from, to] (inclusive bar indices) to engrave only part of the score
  async render(full, { zoom = this.zoom, bars = null } = {}) {
    const lib = globalThis.opensheetmusicdisplay;
    if (!lib) throw new Error('Sheet-music renderer did not load (no network?)');
    let score = full, firstNumber = null;
    this.offset = 0;
    const orig = !!full.xml, num = (b) => b + (full.pickup > EPS ? 0 : 1);
    if (this.sameSource(full)) { // same engraving, another passage: no need to parse it again
      this.bars = bars; this.score = full; const last = measureCount(full) - 1;
      this.osmd.setOptions({ drawFromMeasureNumber: num(bars ? bars[0] : 0), drawUpToMeasureNumber: num(bars ? bars[1] : last) });
      this.osmd.zoom = zoom; this.osmd.render(); this.osmd.cursor.show(); this.osmd.cursor.reset(); this.curQn = this._at(); this.el.scrollTop = 0; return this;
    }
    this.src = full.xml ?? null;
    if (bars && !orig) { const sl = sliceScore(full, bars[0], bars[1]); score = sl.score; this.offset = sl.offset; firstNumber = sl.firstNumber; }
    this.bars = bars; this.orig = orig;
    this.score = score;
    this.el.innerHTML = '';
    this.osmd = new lib.OpenSheetMusicDisplay(this.el, {
      autoResize: false, backend: 'svg', drawTitle: false, drawSubtitle: false, drawComposer: false, drawLyricist: false,
      drawPartNames: false, drawPartAbbreviations: false, drawMeasureNumbers: true, followCursor: false, autoBeam: true,
      coloringEnabled: true, drawingParameters: 'compacttight', drawFingerings: true,
      ...(orig && bars ? { drawFromMeasureNumber: num(bars[0]), drawUpToMeasureNumber: num(bars[1]) } : {}),
      cursorsOptions: [{ type: 0, color: '#ff6a3d', alpha: 0.3, follow: false }],
    });
    try {
      const er = this.osmd.EngravingRules;
      er.FingeringPositionPolyphonic = 0;
      er.RenderMeasureNumbersOnlyAtSystemStart = true;
      er.MeasureNumberLabelHeight = 1.45;
      er.MeasureNumberLabelOffset = 2.6;
      er.FingeringPaddingY = 0.55;
      er.PageBottomMargin = 3.5;
      if (bars && bars[1] - bars[0] <= 2) er.StretchLastSystemLine = true;
    } catch { /* ignore */ }
    await this.osmd.load(orig ? full.xml : writeMusicXML(score, { firstNumber }));
    this.osmd.zoom = zoom;
    this.osmd.render();
    this.osmd.cursor.show(); this.osmd.cursor.reset();
    this.curQn = this._at(); this.el.scrollTop = 0;
    this.calibrateHalfTone();
    return this;
  }

  calibrateHalfTone() {
    try {
      const first = this.score.notes[0];
      const cands = this.allNotes().filter((n) => Math.abs(n.qn - first.start) < 1e-3);
      for (const n of cands) {
        const off = first.midi - (n.midi - HALFTONE_OFFSET);
        if ([0, 12, 24, 36, 48].includes(off)) { HALFTONE_OFFSET = off; break; }
      }
    } catch { /* ignore */ }
  }

  // collect into array (generators with nested callbacks need a buffer)
  allNotes() {
    const out = [];
    for (const sm of this.osmd.Sheet.SourceMeasures) {
      const mStart = sm.AbsoluteTimestamp.RealValue * 4;
      for (const cont of sm.VerticalSourceStaffEntryContainers) {
        const qn = mStart + cont.Timestamp.RealValue * 4;
        cont.StaffEntries.forEach((se, staffIdx) => {
          if (!se) return;
          for (const ve of se.VoiceEntries) for (const note of ve.Notes) {
            if (!note.Pitch) continue;
            const tiedCont = !!(note.NoteTie && note.NoteTie.StartNote !== note);
            out.push({ note, qn, staffIdx, midi: note.halfTone + HALFTONE_OFFSET, tiedCont });
          }
        });
      }
    }
    return out;
  }

  _at() { const t = this.osmd.cursor.Iterator?.currentTimeStamp; return t ? t.RealValue * 4 : 0; }
  cursorTo(qnAbs) {
    if (!this.osmd) return;
    const qn = qnAbs - this.offset, c = this.osmd.cursor;
    if (Math.abs(qn - this.curQn) < 1e-4) return;
    if (qn < this.curQn - 1e-6) { c.reset(); this.curQn = this._at(); }
    // stay on the last note that has started, not the next one
    let guard = 0;
    while (!c.Iterator.EndReached && this.curQn < qn - 1e-4 && guard++ < 5000) { const it = c.Iterator.clone(); it.moveToNext(); const nx = it.EndReached || !it.currentTimeStamp ? Infinity : it.currentTimeStamp.RealValue * 4; if (nx > qn + 1e-3) break; c.next(); this.curQn = nx; }
    c.update?.();
    // keep the line being played in the upper half of the page
    const e = c.cursorElement, box = this.el; if (!e || box.scrollHeight <= box.clientHeight + 4) return;
    const y = e.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop, h = e.getBoundingClientRect().height, want = Math.max(0, y - Math.max(8, (box.clientHeight - h) / 3));
    if (y < box.scrollTop + 4 || y + h > box.scrollTop + box.clientHeight - 4) box.scrollTop = want;
  }

  // colour noteheads by result: results = [{start, midi, hand, status}]
  colorResults(results) {
    if (!this.osmd) return;
    const notes = this.allNotes();
    const key = (qn, midi) => `${qn.toFixed(3)}:${midi}`;
    const map = new Map(results.map((r) => [key(r.start - this.offset, r.midi), r.status]));
    for (const n of notes) {
      const st = map.get(key(n.qn, n.midi));
      n.note.NoteheadColor = st === 'hit' ? '#1c7f4c' : st === 'missed' ? '#c8102e' : st === 'late' ? '#b36b00' : undefined;
    }
    const qn = this.curQn, top = this.el.scrollTop;
    this.osmd.render(); this.osmd.cursor.reset(); this.curQn = this._at(); this.cursorTo(qn + this.offset); this.el.scrollTop = top; this.coloured = true;
  }
  clearColors() { if (!this.osmd || !this.coloured) return; this.coloured = false; for (const n of this.allNotes()) n.note.NoteheadColor = undefined; this.osmd.render(); this.osmd.cursor.reset(); this.curQn = this._at(); }

  // pixel boxes of each bar (both staves), relative to the container
  measureBoxes() {
    if (!this.osmd?.GraphicSheet) return [];
    const unit = 10 * this.osmd.zoom;
    const svg = this.el.querySelector('svg');
    const offX = svg ? svg.getBoundingClientRect().left - this.el.getBoundingClientRect().left : 0;
    const offY = svg ? svg.getBoundingClientRect().top - this.el.getBoundingClientRect().top + this.el.scrollTop : 0;
    return this.osmd.GraphicSheet.MeasureList.map((staves, i) => {
      const ms = staves.filter(Boolean);
      if (!ms.length) return null;
      const top = ms[0].PositionAndShape, bot = ms[ms.length - 1].PositionAndShape;
      const x = top.AbsolutePosition.x * unit, y = (top.AbsolutePosition.y + top.BorderTop) * unit;
      const w = top.Size.width * unit, h = (bot.AbsolutePosition.y + bot.BorderBottom) * unit - y;
      return { measure: i, x: x + offX, y: y + offY, w, h };
    }).filter(Boolean);
  }
}
