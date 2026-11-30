import type { DocKind } from './doc-kind';
export type Tool =
  | 'select'
  | 'highlight'
  | 'underline'
  | 'text'
  | 'sticky'
  | 'pen'
  | 'laser'
  | 'arrow'
  | 'rectangle'
  | 'eraser';
export type PdfRect = { page: number; left: number; top: number; width: number; height: number };
export type Anchor = {
  exact: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  pdfRects?: PdfRect[];
};
export type Point = { x: number; y: number };
export type EraserMode = 'partial' | 'stroke';
export type Annotation = {
  id: string;
  // 'strike' marks selected text with a line through it; it has no toolbar tool.
  type: Exclude<Tool, 'select' | 'eraser' | 'laser'> | 'strike';
  color: string;
  createdAt: number;
  quote?: Anchor;
  points?: Point[];
  /** Remaining ink fragments after a partial erase; older documents use points. */
  paths?: Point[][];
  strokeWidth?: number;
  fontSize?: number;
  fontFamily?: string;
  size?: { width: number; height: number };
  collapsed?: boolean;
  note: string;
  anchor?: { selector: string; top: number; left: number };
  orphan?: boolean;
  // Added by the AI assistant rather than by hand.
  by?: 'ai';
};
export type DocumentData = {
  version: 1;
  annotations: Annotation[];
  note: string;
  scroll: number;
  zoom: number;
};
export type FileNode = {
  name: string;
  path: string;
  kind: 'folder' | DocKind | 'asset';
  children?: FileNode[];
};
export type WorkspaceInfo = {
  name: string;
  root: string;
  token: string;
  tree: FileNode[];
  session?: { paths: string[]; active: string; split?: { left: string; right: string } } | null;
};
export type OpenDocument = {
  kind: DocKind;
  path: string;
  id: string;
  source: string;
  version: string;
  data: DocumentData;
  draft: string;
  preview: number;
  history: Annotation[][];
  future: Annotation[][];
  // Set when a source save fails (e.g. the file changed on disk); cleared by a save or reload.
  autosavePaused?: boolean;
  // The file isn't where it was and can't be followed for certain; the files it may be.
  missing?: string[];
  // Its latest notes couldn't be saved.
  unsaved?: boolean;
  // A file without notes: the missing documents it may be, and where each was.
  was?: { id: string; path: string }[];
};
// An automatic copy of an HTML file, taken before a source save or restore replaced it.
export type BackupEntry = { name: string; time: number; size: number; restore: boolean };
export type OutlineItem = { id: string; text: string; level: number };
// A newer version of 页间, as electron/updater.cjs reports it. `manual` is a version this copy
// cannot install by itself, so it links to the website instead. `releases` holds the notes of
// every release since the installed one, newest first.
export type ReleaseNotes = { version: string; notes: string };
export type UpdateState =
  | { status: 'idle' }
  | { status: 'downloading'; version: string }
  | { status: 'ready'; version: string; releases: ReleaseNotes[] }
  | { status: 'manual'; version: string; releases: ReleaseNotes[]; url: string };
// Where to take the document note when it is shown: the section with this text in it (a saved
// answer, a board's link, what the agent added), or the top when it's empty or gone.
export type NoteReveal = { find: string };
export type FrameEvent = { type: string; [key: string]: any };
export interface FolioBridge {
  platform: string;
  importFiles: (
    files: File[],
    destination: string,
    token: string,
  ) => Promise<{ workspace: WorkspaceInfo; imported: string[] }>;
  invoke: (action: string, payload?: unknown, token?: string) => Promise<any>;
  pathForFile?: (file: File) => string;
  subscribe: (cb: (e: FrameEvent) => void) => () => void;
}
declare global {
  interface Window {
    folio?: FolioBridge;
  }
}
