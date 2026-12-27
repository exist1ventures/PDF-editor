import { useEffect, useRef, useState } from 'react';
import { IconMore } from './Icons';

export interface MoreMenuItem {
  label: string;
  disabled?: boolean;
  /** Draws a line above, to start a new group */
  startsGroup?: boolean;
  onPick: () => void;
}

interface MoreMenuProps {
  /** Name of the tool in use when it was picked from this menu */
  activeLabel: string | null;
  items: MoreMenuItem[];
}

export function MoreMenu({ activeLabel, items }: MoreMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const buttonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (!open) return;
    rootRef.current?.querySelector<HTMLElement>('[role="menuitem"]:not(:disabled)')?.focus();
    const onPointerDown = (e: PointerEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    return () => window.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    // Keys in the menu must not reach the page, where letters start a text box.
    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
    const entries = Array.from(rootRef.current!.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
    const at = entries.indexOf(document.activeElement as HTMLElement);
    const target = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: -1 }[e.key];
    if (target !== undefined) {
      e.preventDefault();
      entries.at(target % entries.length)?.focus();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      e.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    }
  };

  return (
    <div className="more-menu" ref={rootRef} onKeyDown={handleKeyDown}>
      <button
        ref={buttonRef}
        type="button"
        className={`tool-btn${activeLabel ? ' active' : ''}`}
        aria-haspopup="menu"
        aria-expanded={open}
        title="메모, 서명, 쪽 번호, 암호, 용량 줄이기"
        onClick={() => setOpen((v) => !v)}
      >
        <IconMore />
        <span>{activeLabel ?? '더 보기'}</span>
      </button>
      {open && (
        <div className="context-menu" role="menu" aria-label="더 보기">
          {items.map((item) => (
            <div key={item.label} role="none">
              {item.startsGroup && <div className="context-menu-sep" role="separator" />}
              <button
                type="button"
                role="menuitem"
                className="context-menu-btn"
                disabled={item.disabled}
                onClick={() => {
                  setOpen(false);
                  buttonRef.current?.focus(); // a dialog opened from here gives the focus back to it
                  item.onPick();
                }}
              >
                {item.label}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
