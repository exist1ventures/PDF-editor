/**
 * Immutable byte-snapshot history stack supporting Undo (⌘Z) and Redo (⌘⇧Z)
 * across annotations, page operations, and text redaction/replacement.
 */

export interface HistoryEntry {
  bytes: Uint8Array;
  label: string;
}

export class DocumentHistory {
  private entries: HistoryEntry[];
  private cursor: number;
  private saved: HistoryEntry | null;
  private readonly maxEntries: number;

  constructor(initialBytes: Uint8Array, initialLabel = '원본 열기', maxEntries = 30) {
    this.maxEntries = Math.max(2, maxEntries);
    this.entries = [{ bytes: initialBytes.slice(), label: initialLabel }];
    this.cursor = 0;
    this.saved = this.entries[0];
  }

  current(): Uint8Array {
    return this.entries[this.cursor].bytes.slice();
  }

  currentLabel(): string {
    return this.entries[this.cursor].label;
  }

  canUndo(): boolean {
    return this.cursor > 0;
  }

  canRedo(): boolean {
    return this.cursor < this.entries.length - 1;
  }

  isUnsaved(): boolean {
    return this.entries[this.cursor] !== this.saved;
  }

  /** For a document that has no file yet, such as one made from pictures. */
  markUnsaved(): void {
    this.saved = null;
  }

  /** Take this before writing a file, so an edit made meanwhile is not taken for saved. */
  currentEntry(): HistoryEntry {
    return this.entries[this.cursor];
  }

  markSaved(entry = this.currentEntry()): void {
    this.saved = entry;
  }

  /** `automatic` marks a change the user did not make (page OCR), which alone is not worth a save prompt. */
  push(bytes: Uint8Array, label: string, automatic = false): void {
    const wasSaved = !this.isUnsaved();
    // Discard redo tail when pushing a new edit
    if (this.cursor < this.entries.length - 1) {
      this.entries = this.entries.slice(0, this.cursor + 1);
    }
    this.entries.push({ bytes: bytes.slice(), label });
    if (this.entries.length > this.maxEntries) {
      const overflow = this.entries.length - this.maxEntries;
      this.entries = this.entries.slice(overflow);
    }
    this.cursor = this.entries.length - 1;
    if (automatic && wasSaved) this.markSaved();
  }

  undo(): Uint8Array | null {
    if (!this.canUndo()) return null;
    this.cursor -= 1;
    return this.current();
  }

  redo(): Uint8Array | null {
    if (!this.canRedo()) return null;
    this.cursor += 1;
    return this.current();
  }

  get length(): number {
    return this.entries.length;
  }

  get index(): number {
    return this.cursor;
  }
}
