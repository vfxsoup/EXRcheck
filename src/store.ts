// App state: the clips found, which one is open, the frame on screen, settings, notifications.
import { create } from 'zustand';
import { mw } from './api';
import type { MediaItem, Settings } from './types';

export interface Note { id: number; text: string; kind: 'info' | 'ok' | 'error' }

export const DEFAULTS: Settings = { exrSpace: 'acescg', view: 'aces-srgb', source: true, outDir: '', perShot: true, summary: true };

interface State {
  /** Settings (named `color` because the shared EXR code reads the colour setup from there). */
  color: Settings;
  items: Record<string, MediaItem>;
  order: string[];
  selected: string | null;
  /** Frame shown in the viewer (null = single image). */
  frame: number | null;
  scanning: boolean;
  batchOpen: boolean;
  settingsOpen: boolean;
  overlay: { on: boolean; nan: boolean; neg: boolean; over1: boolean };
  notes: Note[];
  set: (p: Partial<State>) => void;
  setColor: (p: Partial<Settings>) => void;
  update: (id: string, p: Partial<MediaItem>) => void;
  select: (id: string | null) => void;
  notify: (text: string, kind?: Note['kind']) => void;
}

let noteId = 0;
export const useStore = create<State>((set, get) => ({
  color: { ...DEFAULTS },
  items: {},
  order: [],
  selected: null,
  frame: null,
  scanning: false,
  batchOpen: false,
  settingsOpen: false,
  overlay: { on: false, nan: true, neg: true, over1: false },
  notes: [],
  set: (p) => set(p as any),
  setColor: (p) => { const color = { ...get().color, ...p }; set({ color }); mw.setSettings(color); },
  update: (id, p) => { const it = get().items[id]; if (it) set({ items: { ...get().items, [id]: { ...it, ...p } } }); },
  select: (id) => {
    const m = id ? get().items[id] : null;
    set({ selected: id, frame: m?.entry.seq ? (get().selected === id ? get().frame : m.entry.seq.first) : null });
  },
  notify: (text, kind = 'info') => {
    const n = { id: ++noteId, text, kind };
    set({ notes: [...get().notes, n].slice(-4) });
    setTimeout(() => set({ notes: get().notes.filter((x) => x.id !== n.id) }), kind === 'error' ? 8000 : 4000);
  },
}));
