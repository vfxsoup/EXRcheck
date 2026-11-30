// A frame rendered through the current view transform, as a JPEG data URL (report thumbnails).
import { useStore } from '../store';
import { inputSpaceOf } from '../color/viewSpec';
import { renderView, framePath } from './client';
import type { MediaItem } from '../types';

export async function renderThumb(m: MediaItem, frame: number | null, width = 960): Promise<string | null> {
  try {
    const st = useStore.getState().color;
    const r = await renderView(framePath(m, frame), inputSpaceOf(m, st), st.view, width);
    const c = document.createElement('canvas');
    c.width = r.width; c.height = r.height;
    c.getContext('2d')!.putImageData(new ImageData(r.data as any, r.width, r.height), 0, 0);
    return c.toDataURL('image/jpeg', 0.86);
  } catch (e) {
    console.warn('thumbnail failed', e);
    return null;
  }
}
