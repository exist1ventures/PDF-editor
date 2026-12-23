import { TEXT_EDIT_LIMITATIONS } from '../core/limits';

interface LimitsModalProps {
  mode: 'first-use' | 'help';
  onClose: () => void;
}

export function LimitsModal({ mode, onClose }: LimitsModalProps) {
  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="limits-modal-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card">
        <h2 id="limits-modal-title" className="modal-title">
          {mode === 'first-use' ? '원래 글자 고치기 안내' : '도움말 및 글자 고치기 한계'}
        </h2>
        <p className="modal-sub">
          {mode === 'first-use'
            ? '원래 PDF 글자를 고치기 전에 아래 4가지 특성을 확인해 주세요.'
            : '완전 오프라인 맥 PDF 편집 앱입니다. 저장 시 원본은 유지되며 다른 이름으로 저장됩니다.'}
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
            단축키: 열기 ⌘O · 저장 ⌘⇧S · 실행 취소 ⌘Z · 다시 실행 ⌘⇧Z · 그림 붙여넣기 ⌘V · 글자 서식 ⌘B/I/U, ⌘⇧X(취소선) · 삭제 Delete
          </p>
        )}

        <div className="modal-footer">
          <button type="button" className="tool-btn primary" onClick={onClose}>
            {mode === 'first-use' ? '확인하고 계속하기' : '닫기'}
          </button>
        </div>
      </div>
    </div>
  );
}
