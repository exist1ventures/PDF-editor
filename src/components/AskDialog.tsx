import { useLayoutEffect, useRef, useState } from 'react';

export type AskRequest =
  | { kind: 'unsaved'; name: string; resolve: (answer: string | null) => void }
  | { kind: 'password'; name: string; message: string; resolve: (answer: string | null) => void };

/** Answers: unsaved -> 'save' | 'discard' | null, password -> the typed text | null. null means cancelled. */
export function AskDialog({ ask }: { ask: AskRequest }) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [password, setPassword] = useState('');

  // showModal focuses the first control, which would be the one that discards the work.
  // Closing it before it leaves the page gives the focus back to where it was.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => dialog.close();
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal-card app-dialog ask-dialog"
      aria-labelledby="ask-title"
      onCancel={(e) => {
        e.preventDefault();
        ask.resolve(null);
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          ask.resolve(ask.kind === 'unsaved' ? 'save' : password);
        }}
      >
        <h2 id="ask-title" className="modal-title">
          {ask.kind === 'unsaved' ? '저장하지 않은 변경이 있습니다' : '암호를 입력해 주세요'}
        </h2>
        <p className="modal-sub">
          {ask.kind === 'unsaved'
            ? `${ask.name}에서 고친 내용은 저장하지 않으면 사라집니다. 원본 파일은 그대로 있습니다.`
            : ask.name}
        </p>
        {ask.kind === 'password' && (
          <label className="ask-field">
            <span>암호</span>
            <input
              type="password"
              data-first
              autoComplete="off"
              value={password}
              aria-describedby="ask-note"
              onChange={(e) => setPassword(e.target.value)}
            />
            <span id="ask-note" role="alert">
              {ask.message}
            </span>
          </label>
        )}
        <div className="modal-footer">
          {ask.kind === 'unsaved' && (
            <button
              type="button"
              className="tool-btn danger ask-discard"
              onClick={() => ask.resolve('discard')}
            >
              저장 안 함
            </button>
          )}
          <button type="button" className="tool-btn outline" onClick={() => ask.resolve(null)}>
            취소
          </button>
          <button type="submit" className="tool-btn primary" data-first={ask.kind === 'unsaved' || undefined}>
            {ask.kind === 'unsaved' ? '다른 이름으로 저장' : '열기'}
          </button>
        </div>
      </form>
    </dialog>
  );
}
