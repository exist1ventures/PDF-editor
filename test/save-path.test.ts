import { expect, it } from 'vitest';
import { defaultEditedFilePath } from '../src/core/saveGuard';

it('suggests a save path in the original folder with the separators the system gave', () => {
  expect(defaultEditedFilePath('C:\\문서\\계약서.pdf')).toBe('C:\\문서\\계약서-편집.pdf');
  expect(defaultEditedFilePath('/a/b/계약서.pdf')).toBe('/a/b/계약서-편집.pdf');
  expect(defaultEditedFilePath('계약서.pdf')).toBe('계약서-편집.pdf');
});
