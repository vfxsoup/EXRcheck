// The few shapes the EXR check works with. A "clip" is one EXR sequence (or single EXR file).
import type { Space } from './color/cm';

export type ColorSpace = Space;

export interface SeqInfo {
  pattern: string;
  hashPattern: string;
  first: number;
  last: number;
  count: number;
  padding: number;
  missing: number[];
  middle: string;
  firstFile: string;
}

export interface MediaEntry {
  kind: 'image' | 'sequence';
  path: string;
  name: string;
  ext: string;
  size?: number;
  mtime?: number;
  dir?: string;
  seq?: SeqInfo;
}

export interface ProbeInfo { width?: number; height?: number; size?: number; fps?: number; exr?: Record<string, string | number> }

export interface MediaItem {
  id: string;
  kind: 'media';
  media: 'image' | 'sequence';
  path: string;
  name: string;
  entry: MediaEntry;
  info?: ProbeInfo;
  /** Per-clip input colour space ('auto' = from the header, else the default). */
  color?: { space?: ColorSpace | 'auto' };
  /** Colour space named by the header's chromaticities, when known. */
  headerSpace?: ColorSpace | null;
  thumb?: string | null;
}

export type ViewMode = 'aces-srgb' | 'aces-709' | 'srgb' | 'raw';
export interface Settings {
  /** What EXRs are when the header doesn't say. */
  exrSpace: ColorSpace;
  /** How pixels are shown on screen and in report thumbnails. */
  view: ViewMode;
  /** Look for 8-bit / AI-generated images comped in (every frame). */
  source: boolean;
  /** Where reports go ('' = an _EXR_Check_<date> folder next to the first clip). */
  outDir: string;
  perShot: boolean;
  summary: boolean;
}
