// Clip info from the first frame's header: size, channels, compression and the colour space it names.
import { mw } from './api';
import { identifyPrimaries } from './exr/analyze';
import type { MediaEntry, ProbeInfo, ColorSpace } from './types';

const box = (s: any) => { const m = String(s || '').match(/\[(-?\d+), (-?\d+)\] – \[(-?\d+), (-?\d+)\]/); return m ? { w: +m[3] - +m[1] + 1, h: +m[4] - +m[2] + 1 } : null; };

export async function probe(e: MediaEntry): Promise<ProbeInfo & { headerSpace?: ColorSpace | null }> {
  const file = e.kind === 'sequence' ? e.seq!.firstFile : e.path;
  const h = await mw.header(file).catch(() => null);
  if (!h) return { size: e.size };
  const dw = box(h.displayWindow) || box(h.dataWindow);
  const chrom = typeof h.chromaticities === 'string' ? h.chromaticities.split(' ').map(Number) : null;
  const fps = typeof h.framesPerSecond === 'string' ? (() => { const [a, b] = String(h.framesPerSecond).split('/').map(Number); return b ? a / b : undefined; })() : undefined;
  return { width: dw?.w, height: dw?.h, size: e.size, fps, exr: h, headerSpace: chrom && chrom.length === 8 ? identifyPrimaries(chrom).space : null };
}
