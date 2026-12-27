// Minimal ZIP reader for compressed MusicXML (.mxl): stored and deflated entries.
export async function unzip(buffer) {
  const d = new DataView(buffer);
  let eocd = -1;
  for (let i = d.byteLength - 22; i >= Math.max(0, d.byteLength - 65557); i--) if (d.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  if (eocd < 0) throw new Error('Not a zip file');
  const n = d.getUint16(eocd + 10, true);
  let p = d.getUint32(eocd + 16, true);
  const files = {};
  const dec = new TextDecoder();
  for (let k = 0; k < n; k++) {
    if (d.getUint32(p, true) !== 0x02014b50) break;
    const method = d.getUint16(p + 10, true);
    const csize = d.getUint32(p + 20, true);
    const nameLen = d.getUint16(p + 28, true), extraLen = d.getUint16(p + 30, true), commLen = d.getUint16(p + 32, true);
    const local = d.getUint32(p + 42, true);
    const name = dec.decode(new Uint8Array(buffer, p + 46, nameLen));
    const lNameLen = d.getUint16(local + 26, true), lExtra = d.getUint16(local + 28, true);
    const data = new Uint8Array(buffer, local + 30 + lNameLen + lExtra, csize);
    files[name] = { method, data };
    p += 46 + nameLen + extraLen + commLen;
  }
  return {
    names: Object.keys(files),
    async text(name) {
      const f = files[name];
      if (!f) throw new Error('Missing ' + name);
      if (f.method === 0) return dec.decode(f.data);
      if (f.method !== 8) throw new Error('Unsupported zip compression');
      const ds = new DecompressionStream('deflate-raw');
      const out = await new Response(new Blob([f.data]).stream().pipeThrough(ds)).arrayBuffer();
      return dec.decode(out);
    },
  };
}

export async function readMxl(buffer) {
  const z = await unzip(buffer);
  let root = null;
  if (z.names.includes('META-INF/container.xml')) {
    const c = await z.text('META-INF/container.xml');
    root = /full-path="([^"]+)"/.exec(c)?.[1];
  }
  root ??= z.names.find((n) => /\.(musicxml|xml)$/i.test(n) && !n.startsWith('META-INF'));
  if (!root) throw new Error('No score inside the .mxl file');
  return z.text(root);
}
