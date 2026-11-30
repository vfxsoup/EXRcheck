// window.api from the preload script (exposed under the same name the shared EXR code uses).
import type { MediaEntry } from './types';

export interface Api {
  platform(): Promise<{ platform: string; version: string; cores: number }>;
  getSettings(): Promise<any>;
  setSettings(s: any): Promise<boolean>;
  openFolder(title?: string): Promise<string[]>;
  openFiles(): Promise<string[]>;
  saveDialog(opts: any): Promise<string | null>;
  scanPaths(paths: string[], opts?: { depth?: number; limit?: number }): Promise<MediaEntry[]>;
  exrQuick(paths: string[]): Promise<{ path: string; size: number; ok: boolean; channels?: string; compression?: string; dataWindow?: string; displayWindow?: string; chromaticities?: string; error?: string }[]>;
  header(path: string): Promise<Record<string, string | number> | null>;
  pdfFromHtml(html: string, out: string): Promise<string>;
  writeText(p: string, s: string): Promise<boolean>;
  exists(p: string): Promise<boolean>;
  reveal(p: string): Promise<void>;
  openPath(p: string): Promise<string>;
  openExternal(u: string): Promise<void>;
  setTitle(t: string): Promise<void>;
  takePendingOpen(): Promise<string[]>;
  pathForFile(f: File): string;
  onMenu(cb: (cmd: string) => void): () => void;
  onOpenPaths(cb: (p: string[]) => void): () => void;
}
declare global { interface Window { api: Api } }

export const mw: Api = window.api;
export const api = mw;
