import { useEffect, useRef, useState } from 'react';

export interface SelectOption {
  value: string;
  label: string;
  sub?: string;
  badge?: string;
}

interface Props {
  value: string;
  options: SelectOption[];
  onChange: (value: string) => void;
  prefix?: string;
  placeholder?: string;
  title?: string;
  className?: string;
  disabled?: boolean;
}

export default function PrettySelect({
  value, options, onChange, prefix, placeholder, title, className = '', disabled,
}: Props) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const current = options.find((o) => o.value === value);

  return (
    <div className={'pselect ' + className + (open ? ' open' : '')} ref={wrapRef}>
      <button
        type="button"
        className="pselect-btn"
        disabled={disabled}
        title={title || current?.label || placeholder}
        onClick={() => !disabled && setOpen((v) => !v)}
      >
        {prefix && <span className="pselect-pref">{prefix}</span>}
        <span className="pselect-val">{current?.label || placeholder || 'Seçin…'}</span>
        {current?.badge && <span className="pselect-badge">{current.badge}</span>}
        <svg className="pselect-chev" width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 9l6 6 6-6" />
        </svg>
      </button>
      {open && (
        <div className="pselect-menu" role="listbox">
          {options.map((o) => {
            const active = o.value === value;
            return (
              <button
                key={o.value}
                type="button"
                role="option"
                aria-selected={active}
                className={'pselect-opt' + (active ? ' on' : '')}
                onClick={() => {
                  onChange(o.value);
                  setOpen(false);
                }}
              >
                <div className="pselect-opt-main">
                  <span className="pselect-opt-lbl">{o.label}</span>
                  {o.sub && <span className="pselect-opt-sub">{o.sub}</span>}
                </div>
                {o.badge && <span className="pselect-opt-badge">{o.badge}</span>}
                {active && <span className="pselect-check">✓</span>}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
