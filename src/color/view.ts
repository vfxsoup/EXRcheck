// Labels for colour spaces and views.
import { SPACES, type Space } from './cm';
import type { MediaItem, Settings, ViewMode } from '../types';
import { inputSpaceOf } from './viewSpec';

export const labelOf = (s: Space) => SPACES.find((x) => x.v === s)?.label || s;
export const VIEWS: { v: ViewMode; label: string }[] = [
  { v: 'aces-srgb', label: 'ACES 1.x · sRGB display' },
  { v: 'aces-709', label: 'ACES 1.x · Rec.709 display' },
  { v: 'srgb', label: 'Plain sRGB (linear → sRGB, no tone map)' },
  { v: 'raw', label: 'Raw values (no transform)' },
];
export const viewLabel = (v: ViewMode) => VIEWS.find((x) => x.v === v)?.label || v;
export function describe(m: MediaItem, s: Settings) {
  const sp = inputSpaceOf(m, s);
  return `${labelOf(sp)} → ${viewLabel(s.view)}`;
}
