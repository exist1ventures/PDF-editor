import { isSamePath } from './saveGuard';

export function parseRecentFiles(stored: string | null): string[] {
  try {
    const list: unknown = JSON.parse(stored ?? '[]');
    return Array.isArray(list) ? list.filter((p) => typeof p === 'string') : [];
  } catch {
    return [];
  }
}

export function addRecentFile(list: string[], path: string): string[] {
  return [path, ...list.filter((p) => !isSamePath(p, path))].slice(0, 8);
}
