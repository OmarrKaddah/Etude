// The instrument: an upright piano with a harmonium inside, by candlelight. Drawn from
// scratch in three.js; every key moves and sounds, and the three stop knobs change the voice.
import * as T from '../vendor/three.module.min.js';
import { isBlack } from './music.js';

const EMBER = 0xff7a45, SKY = 0x56aaff;
function canvas(w, h, draw) { const c = document.createElement('canvas'); c.width = w; c.height = h; draw(c.getContext('2d'), w, h); const t = new T.CanvasTexture(c); t.colorSpace = T.SRGBColorSpace; t.anisotropy = 4; return t; }
function seeded(n) { let s = n; return () => (s = (s * 16807) % 2147483647) / 2147483647; }
const woodTex = (a, b, seed) => canvas(512, 512, (g, w, h) => {
  const r = seeded(seed); g.fillStyle = a; g.fillRect(0, 0, w, h);
  for (let i = 0; i < 520; i++) { const x = r() * w, l = 0.5 + r() * 2.4; g.strokeStyle = r() < 0.5 ? b : 'rgba(255,196,140,.12)'; g.globalAlpha = 0.05 + r() * 0.28; g.lineWidth = l; g.beginPath(); g.moveTo(x, 0); const k = 8 + r() * 26, ph = r() * 6; for (let y = 0; y <= h; y += 16) g.lineTo(x + Math.sin(y / 90 + ph) * k * 0.5 + Math.sin(y / 31 + ph) * 2, y); g.stroke(); }
  g.globalAlpha = 0.25; for (let i = 0; i < 5; i++) { const x = r() * w, y = r() * h; for (let k = 0; k < 12; k++) { g.strokeStyle = b; g.lineWidth = 1.4; g.beginPath(); g.ellipse(x, y, 5 + k * 5, 18 + k * 15, 0, 0, 7); g.stroke(); } }
});

export class Instrument3D {
  constructor(el, { onKey, onKeyUp, onStop, onSheet } = {}) {
    this.el = el; this.cb = { onKey, onKeyUp, onStop, onSheet };
    const r = this.r = new T.WebGLRenderer({ antialias: true, alpha: false, powerPreference: 'high-performance' });
    r.setPixelRatio(Math.min(devicePixelRatio || 1, 1.75)); r.toneMapping = T.ACESFilmicToneMapping; r.toneMappingExposure = 1.12; r.shadowMap.enabled = true; r.shadowMap.type = T.PCFSoftShadowMap; el.append(r.domElement);
    r.domElement.setAttribute('role', 'img'); r.domElement.setAttribute('aria-label', 'A candlelit upright piano-organ you can play with the mouse, touch or computer keyboard');
    this.s = new T.Scene(); this.s.background = new T.Color(0x100a10); this.s.fog = new T.Fog(0x100a10, 26, 58);
    this.cam = new T.PerspectiveCamera(30, 1, 0.5, 120); this.look = new T.Vector3(0, 7.6, 0); this.par = { x: 0, y: 0, tx: 0, ty: 0 };
    this.still = matchMedia('(prefers-reduced-motion: reduce)').matches; this.keys = new Map(); this.pick = []; this.rib = []; this.active = false; this.t = 0;
    this._env(); this._room(); this._body(); this._keys(); this._stops(); this._candles(); this._dust(); this._ribbons(); this._events();
    new ResizeObserver(() => this.size()).observe(el); this.size();
    new IntersectionObserver((e) => { this.vis = e[e.length - 1].isIntersecting; this.kick(); }).observe(el);
    document.addEventListener('visibilitychange', () => this.kick());
  }
  _env() { // soft boxes for the lacquer to reflect
    const s = new T.Scene(), add = (c, i, w, h, x, y, z) => { const m = new T.Mesh(new T.PlaneGeometry(w, h), new T.MeshBasicMaterial({ color: new T.Color(c).multiplyScalar(i), side: T.DoubleSide })); m.position.set(x, y, z); m.lookAt(0, 0, 0); s.add(m); };
    s.background = new T.Color(0x0b080c); add(0xffb070, 5, 3, 5, -7, 3, 5); add(0xffc890, 3, 2, 4, 7, 2, 4); add(0x5b78c8, 1.8, 9, 3, 0, 9, 3); add(0xff9050, 0.8, 12, 1.2, 0, -5, 6); add(0x8890c0, 0.7, 2, 9, -10, 0, -3);
    const p = new T.PMREMGenerator(this.r); this.s.environment = p.fromScene(s, 0.03).texture; this.s.environmentIntensity = 0.75; p.dispose();
  }
  _room() {
    const S = this.s, wood = woodTex('#2a1812', '#120906', 11); wood.wrapS = wood.wrapT = T.RepeatWrapping; wood.repeat.set(3, 9); wood.rotation = Math.PI / 2;
    const floor = new T.Mesh(new T.PlaneGeometry(90, 60), new T.MeshStandardMaterial({ map: wood, roughness: 0.42, metalness: 0, color: 0xa08a80 })); floor.rotation.x = -Math.PI / 2; floor.receiveShadow = true; S.add(floor);
    const wallT = canvas(1024, 512, (g, w, h) => { const c = g.createLinearGradient(0, 0, 0, h); c.addColorStop(0, '#2b2036'); c.addColorStop(1, '#3a2636'); g.fillStyle = c; g.fillRect(0, 0, w, h); const r = seeded(5); for (let i = 0; i < 9000; i++) { g.fillStyle = `rgba(${r() < 0.5 ? '255,210,200' : '0,0,10'},${r() * 0.035})`; g.fillRect(r() * w, r() * h, 1 + r() * 3, 1 + r() * 3); }
      // damask, barely there: eight-fold stars in rows
      g.strokeStyle = 'rgba(230,180,140,.06)'; g.lineWidth = 1.4; for (let y = 0; y < 9; y++) for (let x = 0; x < 17; x++) { const cx = x * 64 + (y % 2) * 32, cy = y * 64; for (const a of [0, Math.PI / 4]) { g.save(); g.translate(cx, cy); g.rotate(a); g.strokeRect(-15, -15, 30, 30); g.restore(); } g.beginPath(); g.arc(cx, cy, 6, 0, 7); g.stroke(); } });
    const wall = new T.Mesh(new T.PlaneGeometry(90, 34), new T.MeshStandardMaterial({ map: wallT, roughness: 0.95 })); wall.position.set(0, 17, -4.6); wall.receiveShadow = true; S.add(wall);
    const dado = new T.Mesh(new T.BoxGeometry(90, 0.5, 0.25), new T.MeshStandardMaterial({ color: 0x1d1014, roughness: 0.5 })); dado.position.set(0, 1, -4.45); S.add(dado);
    const rugT = canvas(1024, 512, (g, w, h) => { g.fillStyle = '#4d1420'; g.fillRect(0, 0, w, h); const b = (m, c, l) => { g.strokeStyle = c; g.lineWidth = l; g.strokeRect(m, m, w - 2 * m, h - 2 * m); }; b(12, '#c79a5b', 6); b(30, '#1f2547', 22); b(50, '#c79a5b', 3); g.fillStyle = '#c79a5b'; for (let x = 40; x < w; x += 36) for (const y of [30, h - 30]) { g.save(); g.translate(x, y); g.rotate(Math.PI / 4); g.fillRect(-5, -5, 10, 10); g.restore(); } for (let k = 0; k < 7; k++) { g.save(); g.translate(w / 2, h / 2); g.strokeStyle = k % 2 ? '#c79a5b' : '#2b3260'; g.lineWidth = 7 - k * 0.6; for (const a of [0, Math.PI / 4]) { g.save(); g.rotate(a); const s = 260 - k * 34; g.strokeRect(-s / 2, -s / 2, s, s); g.restore(); } g.restore(); } });
    const rug = new T.Mesh(new T.PlaneGeometry(21, 10), new T.MeshStandardMaterial({ map: rugT, roughness: 1 })); rug.rotation.x = -Math.PI / 2; rug.position.set(0, 0.02, 4.5); rug.receiveShadow = true; S.add(rug);
    const key = new T.SpotLight(0xffdcb8, 560, 60, 0.6, 0.75, 1.75); key.position.set(-9, 23, 17); key.target.position.set(0, 6, 0); key.castShadow = true; key.shadow.mapSize.set(1024, 1024); key.shadow.bias = -0.0006; key.shadow.radius = 5; S.add(key, key.target);
    const rim = new T.DirectionalLight(0x6f86d8, 0.75); rim.position.set(12, 12, 7); S.add(rim); S.add(new T.HemisphereLight(0x6a6484, 0x3a2016, 1.15));
  }
  _mat() {
    const t1 = woodTex('#46301f', '#1c110a', 3), t2 = woodTex('#553a24', '#24150b', 8); for (const t of [t1, t2]) { t.wrapS = t.wrapT = T.RepeatWrapping; }
    const lac = (map, color = 0xffffff) => new T.MeshPhysicalMaterial({ map, color, roughness: 0.38, clearcoat: 1, clearcoatRoughness: 0.12, metalness: 0 });
    return { wood: lac(t1), burl: lac(t2, 0xffe6d4), dark: lac(t1, 0x7a6058), brass: new T.MeshStandardMaterial({ color: 0xd9a650, metalness: 1, roughness: 0.24 }), ivory: new T.MeshPhysicalMaterial({ color: 0xf6eddb, roughness: 0.32, clearcoat: 0.6, clearcoatRoughness: 0.2 }), ebony: new T.MeshPhysicalMaterial({ color: 0x141011, roughness: 0.3, clearcoat: 0.8, clearcoatRoughness: 0.18 }), felt: new T.MeshStandardMaterial({ color: 0x8f1d2c, roughness: 1 }), wax: new T.MeshStandardMaterial({ color: 0xf6ecd8, roughness: 0.6, emissive: 0xff9a50, emissiveIntensity: 0.18 }) };
  }
  _body() {
    const M = this.M = this._mat(), G = this.g = new T.Group(); this.s.add(G);
    const box = (w, h, d, m, x, y, z, bev = 0.06) => { const sh = new T.Shape(), a = w / 2 - bev, b = h / 2 - bev; sh.moveTo(-a, -b - bev); sh.lineTo(a, -b - bev); sh.quadraticCurveTo(a + bev, -b - bev, a + bev, -b); sh.lineTo(a + bev, b); sh.quadraticCurveTo(a + bev, b + bev, a, b + bev); sh.lineTo(-a, b + bev); sh.quadraticCurveTo(-a - bev, b + bev, -a - bev, b); sh.lineTo(-a - bev, -b); sh.quadraticCurveTo(-a - bev, -b - bev, -a, -b - bev); const g = new T.ExtrudeGeometry(sh, { depth: Math.max(0.01, d - 2 * bev), bevelEnabled: true, bevelThickness: bev, bevelSize: 0, bevelSegments: 1, curveSegments: 3 }); g.translate(0, 0, -d / 2 + bev); const uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * 0.12 + x * 0.05, uv.getY(i) * 0.09 + y * 0.03); const q = new T.Mesh(g, m); q.position.set(x, y, z); q.castShadow = q.receiveShadow = true; G.add(q); return q; };
    this.box = box; const W = 13.9;
    box(W + 0.9, 0.5, 3.5, M.dark, 0, 0.35, -1.6); box(W, 5.6, 0.3, M.wood, 0, 3.3, -0.35); box(W, 5.9, 0.3, M.wood, 0, 10.1, -0.5); box(W + 1.1, 0.34, 3.9, M.wood, 0, 13.2, -1.75, 0.1); box(W + 0.7, 0.18, 3.6, M.dark, 0, 12.95, -1.75);
    for (const x of [-1, 1]) { box(0.55, 12.7, 3.2, M.wood, x * (W / 2 + 0.05), 6.5, -1.85); box(0.62, 1.5, 2.9, M.wood, x * (W / 2 + 0.02), 6.85, 0.95, 0.14);
      const pts = [[0, 0], [0.5, 0], [0.5, 0.35], [0.28, 0.5], [0.22, 0.9], [0.4, 1.3], [0.44, 2.2], [0.3, 3.6], [0.2, 4.6], [0.34, 4.8], [0.34, 5], [0.24, 5.1], [0.42, 5.4], [0.42, 5.7]].map(([a, b]) => new T.Vector2(a, b)); const leg = new T.Mesh(new T.LatheGeometry(pts, 24), M.dark); leg.position.set(x * (W / 2 - 0.15), 0.35, 1.85); leg.castShadow = true; G.add(leg); box(1, 0.4, 5, M.dark, x * (W / 2 - 0.1), 0.2, 0.4); }
    // carved frames: upper panel in three fields, the middle one arched
    const frame = (x, y, w, h, arch) => { const s = new T.Shape(); const p = (k) => { const a = w / 2 - k, b = h / 2 - k; const q = new T.Path(); q.moveTo(-a, -b); q.lineTo(a, -b); if (arch) { q.lineTo(a, b * 0.35); q.bezierCurveTo(a, b * 1.05, a * 0.35, b * 0.9, 0, b); q.bezierCurveTo(-a * 0.35, b * 0.9, -a, b * 1.05, -a, b * 0.35); } else { q.lineTo(a, b); q.lineTo(-a, b); } q.lineTo(-a, -b); return q; }; s.curves = p(0).curves; s.holes.push(p(0.13)); const m = new T.Mesh(new T.ExtrudeGeometry(s, { depth: 0.07, bevelEnabled: true, bevelSize: 0.04, bevelThickness: 0.05, bevelSegments: 2, curveSegments: 14 }), M.burl); m.position.set(x, y, -0.33); m.castShadow = m.receiveShadow = true; G.add(m); };
    frame(0, 10.55, 5.7, 3.9, true); frame(-4.85, 10.55, 3.3, 3.9, true); frame(4.85, 10.55, 3.3, 3.9, true); frame(-3.35, 3.4, 6, 3.7); frame(3.35, 3.4, 6, 3.7);
    for (const x of [-0.55, 0.55]) { const k = new T.Mesh(new T.SphereGeometry(0.14, 16, 12), M.brass); k.position.set(x, 3.5, -0.05); G.add(k); }
    box(W, 0.75, 3, M.wood, 0, 6.05, 1.05, 0.1); box(W - 0.5, 0.26, 0.22, M.dark, 0, 6.6, 2.42); const fb = box(W - 0.5, 1.75, 0.16, M.dark, 0, 7.85, 0.12); fb.rotation.x = -0.24; const felt = new T.Mesh(new T.BoxGeometry(12.5, 0.05, 0.12), M.felt); felt.position.set(0, 7.02, 0.42); G.add(felt);
    const name = canvas(1024, 160, (g, w, h) => { g.clearRect(0, 0, w, h); g.fillStyle = '#e0b060'; g.font = 'italic 600 112px Fraunces, Georgia, serif'; g.textAlign = 'center'; g.fillText('Étude', w / 2, 116); }); const pl = new T.Mesh(new T.PlaneGeometry(3.6, 0.56), new T.MeshStandardMaterial({ map: name, transparent: true, metalness: 0.7, roughness: 0.35, emissive: 0x6b4516, emissiveIntensity: 0.4 })); pl.position.set(0, 7.98, 0.2); pl.rotation.x = -0.24; G.add(pl);
    // desk and sheets
    box(6.6, 0.14, 0.62, M.dark, 0, 9.02, 0.12); this.sheets = [-1.36, 1.36].map((x, i) => { const m = new T.Mesh(new T.PlaneGeometry(2.6, 3.4, 8, 1), new T.MeshStandardMaterial({ color: 0xf4ead4, roughness: 0.85, side: T.DoubleSide, emissive: 0x3a2412, emissiveIntensity: 0.35 })); const p = m.geometry.attributes.position; for (let k = 0; k < p.count; k++) { const u = (p.getX(k) * (i ? 1 : -1) + 1.3) / 2.6; p.setZ(k, 0.16 * Math.sin(u * Math.PI * 0.55)); } m.geometry.computeVertexNormals(); m.position.set(x, 10.78, 0.14); m.rotation.x = -0.17; m.castShadow = true; m.userData.sheet = true; G.add(m); this.pick.push(m); return m; });
    // two piano pedals between the harmonium's treadles
    for (const x of [-0.75, 0.75]) { const p = box(0.5, 0.14, 1.5, M.brass, x, 0.75, 0.75, 0.06); p.rotation.x = 0.1; }
    for (const x of [-2.6, 2.6]) { const p = box(2, 0.16, 1.7, M.dark, x, 0.95, 0.65); p.rotation.x = 0.35; const f = new T.Mesh(new T.BoxGeometry(1.8, 0.03, 1.5), M.felt); f.position.set(x, 1.05, 0.68); f.rotation.x = 0.35; G.add(f); }
  }
  setSheet(title, composer = '') {
    this.sheets.forEach((m, i) => { m.material.map?.dispose(); m.material.map = canvas(512, 670, (g, w, h) => {
      g.fillStyle = '#f8efda'; g.fillRect(0, 0, w, h); const r = seeded(title.length * 77 + i + 3); g.fillStyle = '#221a22'; g.textAlign = 'center'; let top = 70;
      if (!i) { let s = 40; do g.font = `600 ${s}px Fraunces,Georgia,serif`; while (g.measureText(title).width > w - 70 && (s -= 2) > 16); g.fillText(title, w / 2, 74); g.font = 'italic 21px Fraunces,Georgia,serif'; g.fillText(composer.slice(0, 44), w / 2, 106); top = 160; }
      g.strokeStyle = '#4a3f45'; for (let y = top; y < h - 70; y += 124) { for (const o of [0, 58]) for (let k = 0; k < 5; k++) { g.lineWidth = 1; g.beginPath(); g.moveTo(34, y + o + k * 8); g.lineTo(w - 34, y + o + k * 8); g.stroke(); } g.lineWidth = 2; for (const x of [34, 180, 330, w - 34]) { g.beginPath(); g.moveTo(x, y); g.lineTo(x, y + 90); g.stroke(); } let p = 16; for (let x = 60; x < w - 46; x += 19 + r() * 12) { p = Math.max(-4, Math.min(34, p + (r() - 0.5) * 18)); for (const o of r() < 0.5 ? [0] : [0, 58]) { g.beginPath(); g.ellipse(x, y + o + p, 5.4, 4, -0.4, 0, 7); g.fill(); g.lineWidth = 1.6; g.beginPath(); g.moveTo(x + 5, y + o + p); g.lineTo(x + 5, y + o + p - 27); g.stroke(); } } }
    }); m.material.needsUpdate = true; }); this.kick();
  }
  _keys() {
    const ww = 0.235, W = [], G = this.g; for (let m = 21; m <= 108; m++) if (!isBlack(m)) W.push(m); const x0 = -(W.length * ww) / 2;
    const wg = new T.BoxGeometry(ww - 0.012, 0.2, 1.52), bg = new T.BoxGeometry(0.125, 0.22, 0.96); wg.translate(0, 0, 0.76); bg.translate(0, 0, 0.48); const p = bg.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > 0) { p.setX(i, p.getX(i) * 0.78); if (p.getZ(i) > 0.5) p.setZ(i, p.getZ(i) - 0.09); } bg.computeVertexNormals();
    let i = 0; for (let m = 21; m <= 108; m++) {
      const b = isBlack(m), k = new T.Mesh(b ? bg : wg, (b ? this.M.ebony : this.M.ivory).clone()); const x = b ? x0 + i * ww : x0 + (i + 0.5) * ww; if (!b) i++;
      k.position.set(x, b ? 7.0 : 6.86, 0.55); k.castShadow = b; k.receiveShadow = true; k.userData.midi = m; G.add(k); this.pick.push(k); this.keys.set(m, { mesh: k, y: k.position.y, v: 0, tv: 0, glow: 0, x, base: k.material.color.clone() });
    }
  }
  _stops() {
    this.stops = {}; const L = { harpsichord: ['Cembalo', -2.75], piano: ['Piano', 2.35], harmonium: ['Flöte 4′', 3.35] }; let first = true; void first;
    for (const [id, [txt, x]] of Object.entries(L)) {
      const g = new T.Group(), face = canvas(256, 256, (c, w) => { c.fillStyle = '#f5ecd8'; c.beginPath(); c.arc(w / 2, w / 2, w / 2, 0, 7); c.fill(); c.strokeStyle = '#8f1d2c'; c.lineWidth = 7; c.beginPath(); c.arc(w / 2, w / 2, w / 2 - 14, 0, 7); c.stroke(); c.fillStyle = '#2a1512'; c.textAlign = 'center'; c.font = `600 ${txt.length > 6 ? 46 : 58}px Fraunces,Georgia,serif`; c.fillText(txt, w / 2, w / 2 + 18); });
      const stem = new T.Mesh(new T.CylinderGeometry(0.1, 0.1, 1, 12), this.M.dark); stem.rotation.x = Math.PI / 2; const kn = new T.Mesh(new T.CylinderGeometry(0.33, 0.27, 0.26, 28), this.M.ebony); kn.rotation.x = Math.PI / 2; kn.position.z = 0.5; const f = new T.Mesh(new T.CircleGeometry(0.31, 32), new T.MeshStandardMaterial({ map: face, roughness: 0.45, emissive: 0xffa050, emissiveMap: face, emissiveIntensity: 0 })); f.position.z = 0.635;
      g.add(stem, kn, f); g.position.set(x < 0 ? -5.5 : x + 2.2, 8.02, -0.05); g.rotation.x = -0.24; for (const o of [kn, f]) { o.userData.stop = id; this.pick.push(o); } kn.castShadow = true; this.g.add(g); this.stops[id] = { g, f, z: g.position.z, out: 0, tout: 0 };
    }
    this.setStop('piano');
  }
  setStop(id) { for (const [k, s] of Object.entries(this.stops)) { s.tout = k === id ? 0.3 : 0; s.f.material.emissiveIntensity = k === id ? 0.35 : 0; } this.kick(); }
  _candles() {
    this.flames = []; const tex = canvas(64, 128, (g) => { const r = g.createRadialGradient(32, 84, 2, 32, 74, 50); r.addColorStop(0, '#fff'); r.addColorStop(0.25, '#ffe9a8'); r.addColorStop(0.55, 'rgba(255,150,50,.75)'); r.addColorStop(1, 'rgba(255,90,20,0)'); g.fillStyle = r; g.beginPath(); g.moveTo(32, 4); g.bezierCurveTo(52, 50, 58, 78, 50, 104); g.bezierCurveTo(44, 124, 20, 124, 14, 104); g.bezierCurveTo(6, 78, 12, 50, 32, 4); g.fill(); });
    const halo = this.halo = canvas(128, 128, (g) => { const r = g.createRadialGradient(64, 64, 0, 64, 64, 64); r.addColorStop(0, 'rgba(255,190,110,.65)'); r.addColorStop(0.35, 'rgba(255,140,70,.18)'); r.addColorStop(1, 'rgba(255,120,60,0)'); g.fillStyle = r; g.fillRect(0, 0, 128, 128); });
    for (const x of [-1, 1]) {
      const curve = new T.CatmullRomCurve3([[0, 0, -0.2], [0, -0.25, 0.5], [x * 0.35, -0.3, 1.1], [x * 0.55, 0.15, 1.3]].map((p) => new T.Vector3(...p))); const arm = new T.Mesh(new T.TubeGeometry(curve, 24, 0.055, 8), this.M.brass); const base = new T.Mesh(new T.CylinderGeometry(0.34, 0.34, 0.08, 24), this.M.brass); base.rotation.x = Math.PI / 2; base.position.z = -0.2; const cup = new T.Mesh(new T.CylinderGeometry(0.3, 0.12, 0.18, 20), this.M.brass); cup.position.set(x * 0.55, 0.22, 1.3); const wax = new T.Mesh(new T.CylinderGeometry(0.13, 0.14, 1.25, 16), this.M.wax); wax.position.set(x * 0.55, 0.9, 1.3); wax.castShadow = false;
      const g = new T.Group(); g.add(arm, base, cup, wax); g.position.set(x * 4.75, 9.3, -0.1); this.g.add(g); const at = new T.Vector3(x * 5.3, 11.05, 1.2);
      const fl = new T.Sprite(new T.SpriteMaterial({ map: tex, blending: T.AdditiveBlending, depthWrite: false })); fl.scale.set(0.34, 0.68, 1); fl.position.copy(at); const ha = new T.Sprite(new T.SpriteMaterial({ map: halo, blending: T.AdditiveBlending, depthWrite: false })); ha.scale.set(5, 5, 1); ha.position.copy(at); const li = new T.PointLight(0xffa862, 20, 22, 1.7); li.position.copy(at).add(new T.Vector3(0, 0.1, 0.7)); this.g.add(fl, ha, li); this.flames.push({ fl, ha, li, ph: x * 3, base: at.clone() });
    }
  }
  _dust() { const n = 160, p = new Float32Array(n * 3), r = seeded(9); for (let i = 0; i < n; i++) { p[i * 3] = (r() - 0.5) * 26; p[i * 3 + 1] = r() * 16; p[i * 3 + 2] = r() * 9; } const g = new T.BufferGeometry(); g.setAttribute('position', new T.BufferAttribute(p, 3)); this.dust = new T.Points(g, new T.PointsMaterial({ size: 0.055, color: 0xffc890, transparent: true, opacity: 0.5, blending: T.AdditiveBlending, depthWrite: false, map: this.halo })); this.s.add(this.dust); }
  _ribbons() {
    const t = canvas(32, 256, (g) => { const v = g.createLinearGradient(0, 0, 0, 256); v.addColorStop(0, 'rgba(255,255,255,0)'); v.addColorStop(0.75, 'rgba(255,255,255,.55)'); v.addColorStop(1, 'rgba(255,255,255,1)'); g.fillStyle = v; g.fillRect(0, 0, 32, 256); g.globalCompositeOperation = 'destination-in'; const h = g.createLinearGradient(0, 0, 32, 0); h.addColorStop(0, 'rgba(0,0,0,0)'); h.addColorStop(0.5, '#000'); h.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = h; g.fillRect(0, 0, 32, 256); });
    const geo = new T.PlaneGeometry(0.34, 1); geo.translate(0, 0.5, 0); for (let i = 0; i < 36; i++) { const m = new T.Mesh(geo, new T.MeshBasicMaterial({ map: t, transparent: true, opacity: 0, blending: T.AdditiveBlending, depthWrite: false, side: T.DoubleSide })); m.visible = false; this.g.add(m); this.rib.push({ m, a: 0 }); } this.ri = 0;
    this.glowL = new T.PointLight(0xffa060, 0, 9, 1.6); this.glowL.position.set(0, 8, 2); this.g.add(this.glowL);
  }
  press(midi, { hand = 'R', dur = 0.5, vel = 0.7 } = {}) {
    const k = this.keys.get(midi); if (!k) return; const c = hand === 'L' ? SKY : EMBER; k.tv = 1; k.until = this.t + Math.min(dur, 6); k.glow = 0.6 + vel * 0.5; k.mesh.material.emissive.setHex(c);
    if (!this.still) { const r = this.rib[this.ri++ % this.rib.length]; r.m.position.set(k.x, 7.05, isBlack(midi) ? 1.0 : 1.55); r.m.material.color.setHex(c); r.m.visible = true; r.a = 0.5 + vel * 0.4; r.h = 0.2; r.v = 2.2 + vel * 2.6; }
    this.glowL.color.setHex(c); this.glowL.position.x += (k.x - this.glowL.position.x) * 0.5; this.glowI = Math.min(14, (this.glowI ?? 0) + 6 * vel); this.kick();
  }
  release(midi) { const k = this.keys.get(midi); if (k) k.until = this.t; }
  _events() {
    const ray = new T.Raycaster(), v = new T.Vector2(), d = this.r.domElement, held = new Map();
    const at = (e) => { const r = d.getBoundingClientRect(); v.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1); ray.setFromCamera(v, this.cam); return ray.intersectObjects(this.pick, false)[0]?.object.userData ?? null; };
    d.addEventListener('pointerdown', (e) => { const u = at(e); if (!u) return; if (u.stop) { this.setStop(u.stop); this.cb.onStop?.(u.stop); } else if (u.sheet) this.cb.onSheet?.(); else if (u.midi) { e.preventDefault(); held.set(e.pointerId, u.midi); this.cb.onKey?.(u.midi); } });
    addEventListener('pointermove', (e) => { this.par.tx = (e.clientX / innerWidth) * 2 - 1; this.par.ty = (e.clientY / innerHeight) * 2 - 1; if (e.target !== d) return; const u = at(e); d.style.cursor = u ? 'pointer' : 'default'; if (held.has(e.pointerId) && u?.midi && u.midi !== held.get(e.pointerId)) { this.cb.onKeyUp?.(held.get(e.pointerId)); held.set(e.pointerId, u.midi); this.cb.onKey?.(u.midi); } }, { passive: true });
    const up = (e) => { if (held.has(e.pointerId)) { this.cb.onKeyUp?.(held.get(e.pointerId)); held.delete(e.pointerId); } }; addEventListener('pointerup', up); addEventListener('pointercancel', up);
  }
  size() {
    const w = this.el.clientWidth, h = this.el.clientHeight; if (!w || !h) return; this.r.setSize(w, h); const a = w / h; this.cam.aspect = a; this.wide = a > 1.25;
    // on a wide screen the instrument stands to the right of the words; on a phone it fills the width
    this.dist = this.wide ? 28.5 : Math.min(48, 24 / Math.max(0.42, a) ** 0.72); this.look.y = this.wide ? 7.3 : 7.4; if (this.wide) this.cam.setViewOffset(w, h, -w * 0.21, h * 0.015, w, h); else this.cam.clearViewOffset(); this.cam.updateProjectionMatrix(); this.kick();
  }
  setActive(on) { this.active = on; this.kick(); }
  kick() { if (!this.raf && this.active && this.vis !== false && !document.hidden) this.raf = requestAnimationFrame((t) => { this.raf = 0; this.draw(t); }); }
  draw(now) {
    const dt = Math.min(0.05, (now - (this.last ?? now)) / 1000); this.last = now; this.t += dt; const t = this.t, p = this.par; p.x += (p.tx - p.x) * Math.min(1, dt * 2.5); p.y += (p.ty - p.y) * Math.min(1, dt * 2.5);
    const sway = this.still ? 0 : Math.sin(t * 0.13) * 0.05, az = (this.wide ? -0.42 : -0.12) + (this.still ? 0 : p.x * 0.16) + sway, el = (this.wide ? 0.3 : 0.4) - (this.still ? 0 : p.y * 0.07), D = this.dist; this.cam.position.set(Math.sin(az) * D * Math.cos(el), this.look.y + Math.sin(el) * D, Math.cos(az) * D * Math.cos(el)); this.cam.lookAt(this.look);
    for (const k of this.keys.values()) { if (k.tv && t >= k.until) k.tv = 0; if (k.v !== k.tv || k.glow > 0.004) { k.v += (k.tv - k.v) * Math.min(1, dt * 26); if (Math.abs(k.v - k.tv) < 0.01) k.v = k.tv; k.mesh.rotation.x = k.v * 0.055; k.mesh.position.y = k.y - k.v * 0.012; k.glow = Math.max(0, k.glow - dt * (k.tv ? 0.35 : 2.2)); k.mesh.material.emissiveIntensity = k.glow * 0.55; k.mesh.material.color.copy(k.base).lerp(k.mesh.material.emissive, Math.min(0.85, k.glow)); } }
    for (const r of this.rib) if (r.m.visible) { r.h += r.v * dt; r.v *= 1 - dt * 0.9; r.a -= dt * 0.42; r.m.scale.y = r.h; r.m.position.y += dt * 0.5; r.m.material.opacity = Math.max(0, r.a); if (r.a <= 0) r.m.visible = false; }
    this.glowI = (this.glowI ?? 0) * (1 - dt * 2.2); this.glowL.intensity = this.glowI;
    for (const s of Object.values(this.stops)) { s.out += (s.tout - s.out) * Math.min(1, dt * 9); s.g.position.z = s.z + s.out; }
    if (!this.still) for (const f of this.flames) { const n = 0.86 + 0.09 * Math.sin(t * 9 + f.ph) + 0.06 * Math.sin(t * 23.7 + f.ph * 2) + 0.05 * Math.sin(t * 3.1 + f.ph); f.li.intensity = 20 * n; f.fl.scale.set(0.34 * (1.05 - (n - 0.86)), 0.68 * (0.7 + n * 0.35), 1); f.fl.position.x = f.base.x + Math.sin(t * 2.3 + f.ph) * 0.025; f.ha.material.opacity = n; }
    if (!this.still) { const q = this.dust.geometry.attributes.position; for (let i = 0; i < q.count; i++) { q.setY(i, (q.getY(i) + dt * (0.07 + (i % 7) * 0.02)) % 16); q.setX(i, q.getX(i) + Math.sin(t * 0.3 + i) * dt * 0.09); } q.needsUpdate = true; }
    this.r.render(this.s, this.cam); this.frames = (this.frames ?? 0) + 1;
    if (!this.still || this.glowI > 0.05 || [...this.keys.values()].some((k) => k.v || k.glow)) this.kick();
  }
}
