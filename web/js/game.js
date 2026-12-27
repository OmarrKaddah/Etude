// Concert scoring. The follower says what was played and how far from the beat; this turns it
// into something worth chasing. Pure arithmetic, no drawing, so it can be tested.
//   judged by distance from the beat: perfect <= 50 ms, great <= 100 ms, good inside the window
//   every 10 notes in a row raise the multiplier, up to x4; a miss or an extra note ends the run
//   perfect and great notes light candles; all twelve lit start an encore: double for 8 s
export const CANDLES = 12, PER_CANDLE = 3, ENCORE = 8;
const VAL = { perfect: 100, great: 75, good: 40 }, W = { perfect: 1, great: 0.85, good: 0.6 };
export class Game {
  constructor(total) { this.total = total; this.score = 0; this.streak = 0; this.best = 0; this.lit = 0; this.encore = -1; this.weight = 0; this.count = { perfect: 0, great: 0, good: 0, miss: 0, extra: 0 }; }
  get mult() { return Math.min(4, 1 + Math.floor(this.streak / 10)); }
  inEncore(t) { return t < this.encore; }
  get candles() { return Math.floor(this.lit / PER_CANDLE); }
  hit(dev, t) {
    const a = Math.abs(dev), g = a <= 0.05 ? 'perfect' : a <= 0.1 ? 'great' : 'good'; this.count[g]++; const mult = this.mult; this.streak++; this.best = Math.max(this.best, this.streak); this.weight += W[g];
    const pts = VAL[g] * mult * (this.inEncore(t) ? 2 : 1); this.score += pts; let started = false;
    if (g !== 'good' && !this.inEncore(t) && ++this.lit >= CANDLES * PER_CANDLE) { this.lit = 0; this.encore = t + ENCORE; started = true; }
    return { grade: g, pts, side: a <= 0.05 ? '' : dev < 0 ? 'early' : 'late', step: this.streak % 10 === 0 && this.streak <= 30, started };
  }
  miss() { const had = this.streak; this.streak = 0; this.count.miss++; return had; }
  extra() { const had = this.streak; this.streak = 0; this.count.extra++; return had; }
  get stars() { const x = this.total ? this.weight / this.total - 0.01 * this.count.extra : 0; return x >= 0.95 ? 5 : x >= 0.85 ? 4 : x >= 0.7 ? 3 : x >= 0.5 ? 2 : x > 0.2 ? 1 : 0; }
}
