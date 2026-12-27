import { useLayoutEffect, useRef, useState } from 'react';
import type { PageNumberPosition } from '../core/stamp';

export type ToolDialogKind = 'numbers' | 'watermark' | 'protect' | 'signature';

export interface PageNumberChoice {
  position: PageNumberPosition;
  startNumber: number;
  skipFirstPage: boolean;
}

interface ToolDialogProps {
  kind: ToolDialogKind;
  onClose: () => void;
  onNumbers: (choice: PageNumberChoice) => void;
  onWatermark: (text: string) => void;
  onProtect: (password: string) => void;
  /** A PNG data URL with a clear background */
  onSignature: (dataUrl: string) => void;
}

const SIGNATURE_KEY = 'signature';

const POSITIONS: Array<[PageNumberPosition, string]> = [
  ['bottom-center', '아래 가운데'],
  ['bottom-right', '아래 오른쪽'],
  ['bottom-left', '아래 왼쪽'],
  ['top-center', '위 가운데'],
  ['top-right', '위 오른쪽'],
  ['top-left', '위 왼쪽'],
];

const TEXTS: Record<ToolDialogKind, { title: string; note: string; action: string }> = {
  numbers: { title: '쪽 번호 넣기', note: '모든 쪽에 번호를 넣습니다.', action: '넣기' },
  watermark: { title: '워터마크 넣기', note: '모든 쪽 가운데에 글자를 비스듬히 옅게 넣습니다.', action: '넣기' },
  protect: {
    title: '암호 걸어 저장',
    note: '새 파일을 열 때 이 암호를 묻습니다. 암호를 잊으면 되찾을 방법이 없습니다.',
    action: '저장',
  },
  signature: { title: '서명 넣기', note: '아래 칸에 서명을 그려 주세요. 넣은 뒤 옮기고 크기를 바꿀 수 있습니다.', action: '넣기' },
};

/** The drawn part of the pad as a PNG data URL, or null when nothing is drawn. */
function cropDrawing(canvas: HTMLCanvasElement): string | null {
  const { width, height } = canvas;
  const { data } = canvas.getContext('2d')!.getImageData(0, 0, width, height);
  let [x0, y0, x1, y1] = [width, height, -1, -1];
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      x0 = Math.min(x0, x);
      x1 = Math.max(x1, x);
      y0 = Math.min(y0, y);
      y1 = Math.max(y1, y);
    }
  }
  if (x1 < 0) return null;
  const out = document.createElement('canvas');
  out.width = x1 - x0 + 1;
  out.height = y1 - y0 + 1;
  out.getContext('2d')!.drawImage(canvas, -x0, -y0);
  return out.toDataURL('image/png');
}

function SignaturePad({ canvasRef }: { canvasRef: React.RefObject<HTMLCanvasElement | null> }) {
  const lastRef = useRef<[number, number] | null>(null);

  const draw = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const last = lastRef.current;
    const ctx = e.currentTarget.getContext('2d');
    if (!last || !ctx) return;
    const box = e.currentTarget.getBoundingClientRect();
    const scale = e.currentTarget.width / box.width;
    const next: [number, number] = [(e.clientX - box.left) * scale, (e.clientY - box.top) * scale];
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111111';
    ctx.beginPath();
    ctx.moveTo(...(last[0] < 0 ? next : last));
    ctx.lineTo(...next);
    ctx.stroke();
    lastRef.current = next;
  };

  return (
    <canvas
      ref={canvasRef}
      className="signature-pad"
      width={960}
      height={360}
      role="img"
      aria-label="서명 그리는 칸"
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        lastRef.current = [-1, -1];
        draw(e);
      }}
      onPointerMove={draw}
      onPointerUp={() => {
        lastRef.current = null;
      }}
    />
  );
}

export function ToolDialog({ kind, onClose, onNumbers, onWatermark, onProtect, onSignature }: ToolDialogProps) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const padRef = useRef<HTMLCanvasElement | null>(null);
  const [position, setPosition] = useState<PageNumberPosition>('bottom-center');
  const [startNumber, setStartNumber] = useState('1');
  const [skipFirstPage, setSkipFirstPage] = useState(false);
  const [text, setText] = useState('');
  const [password, setPassword] = useState('');
  const [again, setAgain] = useState('');
  const [keep, setKeep] = useState(false);
  const [kept, setKept] = useState(() => localStorage.getItem(SIGNATURE_KEY));
  const [error, setError] = useState('');
  const { title, note, action } = TEXTS[kind];

  // Closing it before it leaves the page gives the focus back to where it was.
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>('[data-first]')?.focus();
    return () => dialog.close();
  }, []);

  const submit = () => {
    if (kind === 'numbers') {
      const start = Number(startNumber);
      if (!Number.isInteger(start) || start < 0) return setError('시작 번호는 0 이상의 숫자로 넣어 주세요.');
      onNumbers({ position, startNumber: start, skipFirstPage });
    } else if (kind === 'watermark') {
      if (!text.trim()) return setError('넣을 글자를 써 주세요.');
      onWatermark(text.trim());
    } else if (kind === 'protect') {
      if (!password.trim()) return setError('암호를 넣어 주세요.');
      if (password !== again) return setError('두 암호가 다릅니다.');
      onProtect(password);
    } else {
      const drawn = padRef.current && cropDrawing(padRef.current);
      if (!drawn) return setError('서명을 먼저 그려 주세요.');
      if (keep) localStorage.setItem(SIGNATURE_KEY, drawn);
      onSignature(drawn);
    }
    onClose();
  };

  return (
    <dialog
      ref={ref}
      className={`modal-card app-dialog ask-dialog${kind === 'signature' ? ' wide' : ''}`}
      aria-labelledby="tool-dialog-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <h2 id="tool-dialog-title" className="modal-title">
          {title}
        </h2>
        <p className="modal-sub">{note}</p>

        {kind === 'numbers' && (
          <>
            <label className="ask-field">
              <span>위치</span>
              <select data-first value={position} onChange={(e) => setPosition(e.target.value as PageNumberPosition)}>
                {POSITIONS.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ask-field">
              <span>시작 번호</span>
              <input type="text" inputMode="numeric" value={startNumber} aria-describedby="tool-error" onChange={(e) => setStartNumber(e.target.value)} />
            </label>
            <label className="ask-check">
              <input type="checkbox" checked={skipFirstPage} onChange={(e) => setSkipFirstPage(e.target.checked)} />
              <span>첫 쪽(표지)에는 넣지 않기</span>
            </label>
          </>
        )}

        {kind === 'watermark' && (
          <label className="ask-field">
            <span>글자</span>
            <input type="text" data-first maxLength={60} placeholder="예: 대외비" value={text} aria-describedby="tool-error" onChange={(e) => setText(e.target.value)} />
          </label>
        )}

        {kind === 'protect' && (
          <>
            <label className="ask-field">
              <span>암호</span>
              <input type="password" data-first autoComplete="new-password" value={password} aria-describedby="tool-error" onChange={(e) => setPassword(e.target.value)} />
            </label>
            <label className="ask-field">
              <span>암호 한 번 더</span>
              <input type="password" autoComplete="new-password" value={again} aria-describedby="tool-error" onChange={(e) => setAgain(e.target.value)} />
            </label>
          </>
        )}

        {kind === 'signature' && (
          <>
            {kept && (
              <div className="signature-kept">
                <img src={kept} alt="보관한 서명" />
                <button
                  type="button"
                  className="tool-btn outline"
                  data-first
                  onClick={() => {
                    onSignature(kept);
                    onClose();
                  }}
                >
                  이 서명 넣기
                </button>
                <button
                  type="button"
                  className="tool-btn"
                  onClick={() => {
                    localStorage.removeItem(SIGNATURE_KEY);
                    setKept(null);
                  }}
                >
                  보관한 서명 지우기
                </button>
              </div>
            )}
            <SignaturePad canvasRef={padRef} />
            <label className="ask-check">
              <input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} />
              <span>이 컴퓨터에 보관해 다음에도 쓰기</span>
            </label>
          </>
        )}

        <p id="tool-error" className="ask-error" role="alert">
          {error}
        </p>

        <div className="modal-footer">
          {kind === 'signature' && (
            <button
              type="button"
              className="tool-btn ask-discard"
              onClick={() => padRef.current?.getContext('2d')?.clearRect(0, 0, padRef.current.width, padRef.current.height)}
            >
              다시 그리기
            </button>
          )}
          <button type="button" className="tool-btn outline" onClick={onClose}>
            취소
          </button>
          <button type="submit" className="tool-btn primary">
            {action}
          </button>
        </div>
      </form>
    </dialog>
  );
}
