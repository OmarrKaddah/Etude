// Talks to the local engine (companion/server.py) when the app is served by it. On claude.ai
// or a plain static host there is no engine and every caller falls back to what the browser
// can do alone.
const LOCAL = /^(localhost|127\.0\.0\.1|\[::1\]|192\.168\.|10\.)/.test(globalThis.location?.hostname ?? '');
export const engine = { on: false, info: null };
export async function findEngine() {
  if (!LOCAL) return null;
  try { const r = await fetch('api/health', { signal: AbortSignal.timeout(6000) }); if (!r.ok || !/json/.test(r.headers.get('content-type') ?? '')) return null; engine.info = await r.json(); engine.on = true; return engine.info; } catch { return null; }
}
async function ok(r) { if (r.ok) return r; let m = r.statusText; try { m = (await r.json()).error ?? m; } catch { /* not json */ } throw new Error(m); }
export async function analyseSong(file, kind, onProgress) {
  const { job } = await (await ok(await fetch('api/song?kind=' + encodeURIComponent(kind), { method: 'POST', headers: { 'X-Etude': '1' }, body: file }))).json();
  for (;;) {
    await new Promise((r) => setTimeout(r, 500)); const s = await (await ok(await fetch('api/job/' + job))).json();
    if (s.error) throw new Error(s.error); onProgress(s.progress, s.message); if (s.result) return { ...s.result, job };
  }
}
export const stemURL = (job, name) => `api/stem/${job}/${encodeURIComponent(name)}`;
export async function transcribeTake(wav) { return (await (await ok(await fetch('api/take', { method: 'POST', headers: { 'X-Etude': '1' }, body: wav }))).json()).notes; }
export async function chat(messages, { onText, signal, model } = {}) {
  const r = await ok(await fetch('api/chat', { method: 'POST', headers: { 'X-Etude': '1', 'Content-Type': 'application/json' }, body: JSON.stringify({ messages, model }), signal })); const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '', out = '';
  for (;;) { const { done, value } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); const L = buf.split('\n'); buf = L.pop(); for (const l of L) if (l.trim()) { const j = JSON.parse(l); if (j.error) throw new Error(j.error); out += j.message?.content ?? ''; onText?.(out.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trimStart()); } }
  return out.replace(/<think>[\s\S]*?(<\/think>|$)/g, '').trim();
}
export function wav(samples, sr) { const b = new DataView(new ArrayBuffer(44 + samples.length * 2)), s = (o, t) => [...t].forEach((c, i) => b.setUint8(o + i, c.charCodeAt(0))); s(0, 'RIFF'); b.setUint32(4, 36 + samples.length * 2, true); s(8, 'WAVEfmt '); b.setUint32(16, 16, true); b.setUint16(20, 1, true); b.setUint16(22, 1, true); b.setUint32(24, sr, true); b.setUint32(28, sr * 2, true); b.setUint16(32, 2, true); b.setUint16(34, 16, true); s(36, 'data'); b.setUint32(40, samples.length * 2, true); for (let i = 0; i < samples.length; i++) b.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true); return new Blob([b], { type: 'audio/wav' }); }
