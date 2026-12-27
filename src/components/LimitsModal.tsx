import { useLayoutEffect, useRef } from 'react';
import { TEXT_EDIT_LIMITATIONS } from '../core/limits';
import { getPlatformLabels } from '../platform/os';

interface LimitsModalProps {
  mode: 'first-use' | 'help';
  onClose: () => void;
}

export function LimitsModal({ mode, onClose }: LimitsModalProps) {
  const labels = getPlatformLabels();
  const ref = useRef<HTMLDialogElement | null>(null);

  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal-card app-dialog"
      aria-labelledby="limits-modal-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
        <h2 id="limits-modal-title" className="modal-title">
          {mode === 'first-use' ? '원래 글자 고치기 안내' : '도움말 및 글자 고치기 한계'}
        </h2>
        <p className="modal-sub">
          {mode === 'first-use'
            ? '원래 PDF 글자를 고치기 전에 아래 4가지 특성을 확인해 주세요.'
            : labels.helpSubtitle}
        </p>

        <ul className="limits-list">
          {TEXT_EDIT_LIMITATIONS.map((item) => (
            <li key={item.number} className="limits-item">
              <div className="limits-item-title">
                {item.number}. {item.title}
              </div>
              <div className="limits-item-detail">{item.detail}</div>
            </li>
          ))}
        </ul>

        {mode === 'help' && (
          <p className="modal-sub" style={{ marginBottom: 16 }}>
            단축키: 열기 {labels.openShortcut} · 찾기 {labels.searchShortcut} · 고른 글자 복사 {labels.copyShortcut} · 저장 {labels.saveAsShortcut} · {labels.viewShortcutSummary} · 실행 취소 {labels.undoShortcut} · 다시 실행 {labels.redoShortcut} · 그림 붙여넣기 {labels.pasteShortcut} · 글자 서식 {labels.formatShortcutSummary} · 삭제 Delete
          </p>
        )}

        <div className="modal-footer">
          <button type="button" className="tool-btn primary" onClick={onClose}>
            {mode === 'first-use' ? '확인하고 계속하기' : '닫기'}
          </button>
        </div>
    </dialog>
  );
}
