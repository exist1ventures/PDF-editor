/**
 * Save As path helpers and overwrite prevention for original PDF protection.
 */

export function defaultEditedFileName(sourcePath: string): string {
  const normalized = sourcePath.replace(/\\/g, '/');
  const base = normalized.split('/').pop() || 'document.pdf';
  if (/\.pdf$/i.test(base)) {
    const stem = base.slice(0, -4);
    if (stem.endsWith('-편집')) {
      return `${stem}.pdf`;
    }
    return `${stem}-편집.pdf`;
  }
  return `${base}-편집.pdf`;
}

export function defaultEditedFilePath(sourcePath: string): string {
  // Keeps the separators as given: the Windows save dialog does not open a folder written with "/".
  const folderEnd = Math.max(sourcePath.lastIndexOf('/'), sourcePath.lastIndexOf('\\')) + 1;
  return `${sourcePath.slice(0, folderEnd)}${defaultEditedFileName(sourcePath)}`;
}

export function normalizePathForCompare(p: string): string {
  const replaced = p.trim().replace(/\\/g, '/').replace(/\/+/g, '/');
  const withoutTrailing = replaced.length > 1 ? replaced.replace(/\/+$/, '') : replaced;
  return withoutTrailing.toLowerCase();
}

export function isSamePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normalizePathForCompare(a) === normalizePathForCompare(b);
}

function baseNameLower(p: string): string {
  const normalized = p.trim().replace(/\\/g, '/').replace(/\/+$/, '');
  const base = normalized.split('/').pop() || normalized;
  return base.toLowerCase();
}

export function assertNotOriginalPath(
  sourcePath: string | null | undefined,
  targetPath: string,
  sourceFileName?: string | null,
): void {
  if (!targetPath || !targetPath.trim()) {
    throw new Error('저장할 파일 경로가 비어 있습니다.');
  }
  const hasSourcePath = Boolean(sourcePath && sourcePath.trim());
  if (hasSourcePath && isSamePath(sourcePath, targetPath)) {
    throw new Error('원본 PDF 파일에는 덮어쓸 수 없습니다. 다른 이름으로 저장해 주세요.');
  }
  if (!hasSourcePath && sourceFileName && sourceFileName.trim()) {
    if (baseNameLower(sourceFileName) === baseNameLower(targetPath)) {
      throw new Error(
        `원본 PDF 위치를 알 수 없어 같은 이름(${sourceFileName.trim()})으로 덮어쓸 수 없습니다. 다른 이름으로 저장해 주세요.`,
      );
    }
  }
}
