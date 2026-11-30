// Shared format tables + image-sequence detection. Pure functions, no Electron deps (unit-tested).
const path = require('path');

const IMAGE_EXT = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico', 'tif', 'tiff', 'exr', 'hdr', 'dpx', 'cin', 'tga', 'psd', 'jp2', 'j2k', 'heic', 'heif', 'sgi', 'rgb', 'pic', 'ppm', 'pgm', 'pbm', 'pfm', 'cr2', 'cr3', 'nef', 'arw', 'dng', 'raf', 'orf', 'rw2', 'jxl'];
const VIDEO_EXT = ['mp4', 'm4v', 'mov', 'mkv', 'webm', 'avi', 'mxf', 'mpg', 'mpeg', 'm2ts', 'mts', 'ts', 'wmv', 'flv', 'ogv', 'r3d', 'braw', 'y4m', '3gp', 'vob', 'dv'];
const AUDIO_EXT = ['wav', 'mp3', 'aac', 'm4a', 'flac', 'ogg', 'opus', 'aif', 'aiff', 'wma', 'ac3', 'caf', 'alac'];
const MODEL_EXT = ['glb', 'gltf', 'obj', 'fbx', 'stl', 'ply', 'dae', '3mf', 'usdz', 'usda', 'usdc', 'usd', '3ds', 'vox', 'wrl', 'splat', 'spz', 'ksplat'];

// What Chromium can show directly (no proxy).
const NATIVE_IMAGE = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'avif', 'bmp', 'svg', 'ico'];
// Float formats decoded in the renderer by three.js (kept in full float precision for grading).
const FLOAT_IMAGE = ['exr', 'hdr'];
const NATIVE_VIDEO_CODECS = ['h264', 'hevc', 'vp8', 'vp9', 'av1'];
const NATIVE_VIDEO_CONTAINERS = ['mp4', 'm4v', 'mov', 'webm', 'mkv'];
const NATIVE_AUDIO = ['wav', 'mp3', 'aac', 'm4a', 'flac', 'ogg', 'opus'];

function extOf(p) {
  return path.extname(p).slice(1).toLowerCase();
}

function kindOf(p) {
  const e = extOf(p);
  if (IMAGE_EXT.includes(e)) return 'image';
  if (VIDEO_EXT.includes(e)) return 'video';
  if (AUDIO_EXT.includes(e)) return 'audio';
  if (MODEL_EXT.includes(e)) return 'model';
  return null;
}

// shot_v003.1001.exr | shot_v003_1001.exr | shot.1001.exr | 1001.exr
const SEQ_RE = /^(.*?)(\d{2,})(\.[A-Za-z0-9]+)$/;

/**
 * Collapse a list of file paths into singles + image sequences.
 * A sequence needs >= 3 frames sharing prefix/padding/extension.
 */
function detectSequences(files) {
  const buckets = new Map();
  const singles = [];
  for (const f of files) {
    const base = path.basename(f);
    const dir = path.dirname(f);
    const m = base.match(SEQ_RE);
    if (!m || kindOf(f) !== 'image') {
      singles.push(f);
      continue;
    }
    const [, prefix, digits, ext] = m;
    const key = `${dir}\u0000${prefix}\u0000${digits.length}\u0000${ext.toLowerCase()}`;
    if (!buckets.has(key)) buckets.set(key, { dir, prefix, padding: digits.length, ext, frames: [] });
    buckets.get(key).frames.push({ n: parseInt(digits, 10), file: f });
  }
  const sequences = [];
  for (const b of buckets.values()) {
    if (b.frames.length < 3) {
      for (const fr of b.frames) singles.push(fr.file);
      continue;
    }
    b.frames.sort((a, c) => a.n - c.n);
    const first = b.frames[0].n;
    const last = b.frames[b.frames.length - 1].n;
    const missing = [];
    const have = new Set(b.frames.map((x) => x.n));
    for (let i = first; i <= last && missing.length < 500; i++) if (!have.has(i)) missing.push(i);
    const pad = String(first).length > b.padding ? '%d' : `%0${b.padding}d`;
    const cleanPrefix = b.prefix.replace(/[._-]$/, '');
    sequences.push({
      kind: 'sequence',
      path: path.join(b.dir, `${b.prefix}${pad}${b.ext}`),
      name: `${cleanPrefix || path.basename(b.dir)} [${first}-${last}]`,
      ext: b.ext.slice(1).toLowerCase(),
      seq: {
        pattern: path.join(b.dir, `${b.prefix}${pad}${b.ext}`),
        hashPattern: path.join(b.dir, `${b.prefix}${'#'.repeat(b.padding)}${b.ext}`),
        first,
        last,
        count: b.frames.length,
        padding: b.padding,
        missing,
        middle: b.frames[Math.floor(b.frames.length / 2)].file,
        firstFile: b.frames[0].file,
      },
    });
  }
  return { singles, sequences };
}

function framePath(seq, n) {
  return seq.pattern.replace(/%0(\d+)d|%d/, (_m, p) => (p ? String(n).padStart(parseInt(p, 10), '0') : String(n)));
}

// Parse SHOW_010_0020_comp_v003 style names into shot + version.
function parseShotName(name) {
  const stem = name.replace(/\.[^.]+$/, '').replace(/[._]%0\d+d$|[._]#+$|[._]\d{3,}$/, '').replace(/\s*\[\d+-\d+\]$/, '');
  const v = stem.match(/^(.*?)[._-]?v(\d{1,4})(?:[._-].*)?$/i);
  const base = v ? v[1] : stem;
  const version = v ? parseInt(v[2], 10) : null;
  return { code: stem, shot: base.replace(/[._-](comp|plate|prep|roto|paint|lgt|fx|anim|precomp|cg|bg|fg|denoise|slap)$/i, ''), version };
}

module.exports = {
  IMAGE_EXT, VIDEO_EXT, AUDIO_EXT, MODEL_EXT,
  NATIVE_IMAGE, FLOAT_IMAGE, NATIVE_VIDEO_CODECS, NATIVE_VIDEO_CONTAINERS, NATIVE_AUDIO,
  extOf, kindOf, detectSequences, framePath, parseShotName,
};
