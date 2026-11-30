// How a clip's pixels are read: its own setting, else what the header says, else the default.
import type { MediaItem, Settings, ColorSpace } from '../types';

export function inputSpaceOf(m: MediaItem, s: Pick<Settings, 'exrSpace'>): ColorSpace {
  const own = m.color?.space;
  if (own && own !== 'auto') return own;
  return m.headerSpace || s.exrSpace;
}
