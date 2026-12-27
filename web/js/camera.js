// Experimental: which finger played each note, from a camera above the keyboard.
//
// MediaPipe Hand Landmarker gives 21 points per hand per video frame. The keyboard is
// calibrated by clicking the left edge of the lowest visible white key and the right
// edge of the highest one; white-key positions in between are linear in x (a camera
// looking straight down). When the audio side reports an onset, the fingertip closest
// to that key's centre (and furthest "down" in the image, toward the keys) is taken as
// the finger that played it.

import { isBlack } from './music.js';

const MP = 'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14';
const MODEL = 'https://storage.googleapis.com/mediapipe-models/hand_landmarker/hand_landmarker/float16/1/hand_landmarker.task';
const TIPS = [4, 8, 12, 16, 20];

export class CameraLab {
  constructor({ video, canvas, onStatus }) {
    this.video = video; this.canvas = canvas; this.onStatus = onStatus ?? (() => {});
    this.last = null; this.cal = null; this.clicks = [];
    this.history = [];
  }

  async start() {
    if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is not available in this browser frame.');
    this.onStatus('Starting camera…');
    this.stream = await navigator.mediaDevices.getUserMedia({ video: { width: { ideal: 1280 }, height: { ideal: 720 } } });
    this.video.srcObject = this.stream;
    await this.video.play();
    this.onStatus('Loading hand tracking model…');
    const vision = await import(/* @vite-ignore */ `${MP}/vision_bundle.mjs`);
    const files = await vision.FilesetResolver.forVisionTasks(`${MP}/wasm`);
    this.hl = await vision.HandLandmarker.createFromOptions(files, { baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' }, numHands: 2, runningMode: 'VIDEO' });
    this.onStatus('Tracking. Click the left edge of your lowest visible white key.');
    this.running = true;
    const loop = () => {
      if (!this.running) return;
      if (this.video.readyState >= 2) {
        const res = this.hl.detectForVideo(this.video, performance.now());
        this.last = { t: performance.now(), hands: (res.landmarks ?? []).map((lm, i) => ({ lm, label: res.handednesses?.[i]?.[0]?.categoryName })) };
        this.history.push(this.last); if (this.history.length > 30) this.history.shift();
        this.draw();
      }
      requestAnimationFrame(loop);
    };
    loop();
  }

  stop() { this.running = false; this.stream?.getTracks().forEach((t) => t.stop()); }

  // calibration: two clicks with their key numbers
  click(xNorm, yNorm, midiLeft, midiRight) {
    this.clicks.push({ x: xNorm, y: yNorm });
    if (this.clicks.length === 1) this.onStatus('Now click the right edge of your highest visible white key.');
    if (this.clicks.length >= 2) {
      const [a, b] = this.clicks;
      const whites = [];
      for (let m = midiLeft; m <= midiRight; m++) if (!isBlack(m)) whites.push(m);
      this.cal = { x0: a.x, x1: b.x, yKeys: (a.y + b.y) / 2, whites };
      this.clicks = [];
      this.onStatus(`Calibrated ${whites.length} white keys. Play — each note is labelled with the finger that played it.`);
    }
  }

  keyX(midi) {
    const { x0, x1, whites } = this.cal;
    const w = (x1 - x0) / whites.length;
    if (!isBlack(midi)) { const i = whites.indexOf(midi); return i < 0 ? null : x0 + (i + 0.5) * w; }
    const i = whites.indexOf(midi - 1); return i < 0 ? null : x0 + (i + 1) * w;
  }

  // Which hand/finger is on `midi` right now?
  fingerFor(midi) {
    if (!this.cal || !this.last?.hands.length) return null;
    const kx = this.keyX(midi);
    if (kx === null) return null;
    let best = null;
    // order hands left-to-right by wrist x: leftmost = left hand (camera not mirrored)
    const hands = [...this.last.hands].sort((a, b) => a.lm[0].x - b.lm[0].x);
    hands.forEach((h, hi) => {
      TIPS.forEach((tip, fi) => {
        const p = h.lm[tip];
        const dx = Math.abs(p.x - kx);
        const down = p.y - h.lm[tip - 2].y; // fingertip below its middle joint = pressing
        const score = dx * 3 - Math.max(0, down) * 2;
        if (!best || score < best.score) best = { score, hand: hands.length === 2 ? (hi === 0 ? 'L' : 'R') : (h.label === 'Left' ? 'R' : 'L'), finger: fi + 1, dx };
      });
    });
    return best && best.dx < 0.06 ? best : null;
  }

  draw() {
    const c = this.canvas, v = this.video;
    if (c.width !== v.videoWidth) { c.width = v.videoWidth; c.height = v.videoHeight; }
    const g = c.getContext('2d');
    g.clearRect(0, 0, c.width, c.height);
    for (const h of this.last?.hands ?? []) {
      g.fillStyle = '#c8102e';
      for (const [i, p] of h.lm.entries()) { g.beginPath(); g.arc(p.x * c.width, p.y * c.height, TIPS.includes(i) ? 6 : 3, 0, 7); g.fill(); }
      g.fillStyle = '#fff'; g.font = '600 18px system-ui';
      TIPS.forEach((t, fi) => g.fillText(String(fi + 1), h.lm[t].x * c.width + 8, h.lm[t].y * c.height - 8));
    }
    if (this.cal) {
      g.strokeStyle = 'rgba(18,122,122,.85)'; g.lineWidth = 1;
      const { x0, x1, yKeys, whites } = this.cal;
      const w = (x1 - x0) / whites.length;
      for (let i = 0; i <= whites.length; i++) { const x = (x0 + i * w) * c.width; g.beginPath(); g.moveTo(x, yKeys * c.height - 30); g.lineTo(x, yKeys * c.height + 30); g.stroke(); }
    }
  }
}
