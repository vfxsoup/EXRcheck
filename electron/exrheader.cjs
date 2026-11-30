// Fast EXR header reader (first 64 KB): the attributes the quick check needs, plus every string attribute.
const fs = require('fs');

function readExrHeader(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(65536);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    if (buf.readUInt32LE(0) !== 20000630) return null;
    let o = 8;
    const attrs = {};
    const cstr = () => { const e = buf.indexOf(0, o); const s = buf.toString('latin1', o, e); o = e + 1; return s; };
    while (o < n) {
      const name = cstr();
      if (!name) break;
      const type = cstr();
      const size = buf.readInt32LE(o); o += 4;
      const v = buf.subarray(o, o + size);
      let val;
      try {
        switch (type) {
          case 'int': val = v.readInt32LE(0); break;
          case 'float': val = +v.readFloatLE(0).toFixed(6); break;
          case 'double': val = v.readDoubleLE(0); break;
          case 'string': val = v.toString('utf8'); break;
          case 'box2i': val = `[${v.readInt32LE(0)}, ${v.readInt32LE(4)}] – [${v.readInt32LE(8)}, ${v.readInt32LE(12)}]`; break;
          case 'v2f': val = `${v.readFloatLE(0)}, ${v.readFloatLE(4)}`; break;
          case 'v2i': val = `${v.readInt32LE(0)}, ${v.readInt32LE(4)}`; break;
          case 'compression': val = ['none', 'rle', 'zips', 'zip', 'piz', 'pxr24', 'b44', 'b44a', 'dwaa', 'dwab'][v[0]] || v[0]; break;
          case 'lineOrder': val = ['increasing Y', 'decreasing Y', 'random Y'][v[0]]; break;
          case 'rational': val = `${v.readInt32LE(0)}/${v.readUInt32LE(4)}`; break;
          case 'timecode': { const t = v.readUInt32LE(0); const bcd = (x) => ((x >> 4) & 0xf) * 10 + (x & 0xf);
            val = [bcd((t >> 24) & 0x3f), bcd((t >> 16) & 0x7f), bcd((t >> 8) & 0x7f), bcd(t & 0x3f)].map((x) => String(x).padStart(2, '0')).join(':'); break; }
          case 'chlist': { const ch = []; let q = 0; while (q < v.length && v[q] !== 0) { const e = v.indexOf(0, q); ch.push(v.toString('latin1', q, e) + ':' + ['uint', 'half', 'float'][v.readInt32LE(e + 1)]); q = e + 1 + 16; } val = ch.join(' '); break; }
          case 'chromaticities': { const a = []; for (let i = 0; i < 8; i++) a.push(+v.readFloatLE(i * 4).toFixed(5)); val = a.join(' '); break; }
          case 'm44f': { const a = []; for (let i = 0; i < 16; i++) a.push(+v.readFloatLE(i * 4).toFixed(4)); val = a.join(' '); break; }
          case 'stringvector': { const a = []; let q = 0; while (q + 4 <= v.length) { const l = v.readInt32LE(q); a.push(v.toString('utf8', q + 4, q + 4 + l)); q += 4 + l; } val = a.join(' | '); break; }
          default: val = `<${type} ${size}B>`;
        }
      } catch { val = `<${type}>`; }
      attrs[name] = val;
      o += size;
    }
    return attrs;
  } finally {
    fs.closeSync(fd);
  }
}

module.exports = { readExrHeader };
