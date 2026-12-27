import { IconClose, IconDown, IconUp } from './Icons';

interface SearchBarProps {
  inputRef: React.RefObject<HTMLInputElement | null>;
  query: string;
  /** null while the current text has not been searched yet */
  count: number | null;
  index: number;
  emptyHint: string;
  onQueryChange: (query: string) => void;
  onStep: (delta: 1 | -1) => void;
  onClose: () => void;
}

export function SearchBar({ inputRef, query, count, index, emptyHint, onQueryChange, onStep, onClose }: SearchBarProps) {
  const status = !query.trim() || count === null ? '' : count === 0 ? emptyHint : `${index + 1} / ${count}`;
  return (
    <div className="search-bar" role="search">
      <input
        ref={inputRef}
        type="text"
        autoFocus
        aria-label="문서에서 찾기"
        placeholder="문서에서 찾기"
        value={query}
        onChange={(e) => onQueryChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Enter') {
            e.preventDefault();
            onStep(e.shiftKey ? -1 : 1);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className="search-status" role="status">
        {status}
      </span>
      <button type="button" className="tool-btn icon-only" disabled={!count} onClick={() => onStep(-1)} title="이전 (Shift+Enter)" aria-label="이전 결과">
        <IconUp />
      </button>
      <button type="button" className="tool-btn icon-only" disabled={!count} onClick={() => onStep(1)} title="다음 (Enter)" aria-label="다음 결과">
        <IconDown />
      </button>
      <button type="button" className="tool-btn icon-only" onClick={onClose} title="닫기 (Esc)" aria-label="찾기 닫기">
        <IconClose />
      </button>
    </div>
  );
}
