import { useEffect, useRef, useState } from 'react';
import type React from 'react';

export interface MenuEntry {
  label?: string;
  shortcut?: string;
  onClick?: () => void;
  disabled?: boolean;
  danger?: boolean;
  checked?: boolean;
  sep?: boolean;
  /** Bölüm başlığı (tıklanamaz) */
  header?: string;
  hint?: string;
}

export interface MenuDef {
  id: string;
  label: string;
  items: MenuEntry[];
  /** Açılır liste yerine doğrudan çalışan üst menü girdisi (ör. Galeri) */
  action?: () => void;
  icon?: React.ReactNode;
  active?: boolean;
  hint?: string;
}

/**
 * Masaüstü editörlerindeki gibi üst menü çubuğu: Dosya · Düzen · Görünüm · Katman · Yapay Zekâ · Pencere · Yardım.
 * Bir menü açıkken fareyle diğer başlıklara gelince o menü açılır; Esc veya dışarı tıklama kapatır.
 */
export default function MenuBar({ menus, onOpenChange }: { menus: MenuDef[]; onOpenChange?: (open: boolean) => void }) {
  const [open, setOpen] = useState<string | null>(null);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => { onOpenChange?.(!!open); }, [open, onOpenChange]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { e.stopPropagation(); setOpen(null); }
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
        const i = menus.findIndex((m) => m.id === open);
        const n = (i + (e.key === 'ArrowRight' ? 1 : -1) + menus.length) % menus.length;
        setOpen(menus[n].id);
      }
    };
    window.addEventListener('pointerdown', onDown, true);
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('keydown', onKey, true);
    };
  }, [open, menus]);

  return (
    <div className="menubar" ref={ref} role="menubar">
      <span className="menubar-logo" title="Photo AI"><span className="dot" /></span>
      {menus.map((m) => m.action ? (
        <div key={m.id} className={'mb-root mb-direct' + (m.active ? ' active' : '')}>
          <button
            type="button"
            className="mb-title"
            role="menuitem"
            title={m.hint}
            onPointerEnter={() => { if (open) setOpen(null); }}
            onClick={() => { setOpen(null); m.action?.(); }}
          >
            {m.icon && <span className="mb-ic">{m.icon}</span>}
            {m.label}
          </button>
        </div>
      ) : (
        <div key={m.id} className={'mb-root' + (open === m.id ? ' on' : '')}>
          <button
            type="button"
            className="mb-title"
            role="menuitem"
            aria-haspopup="true"
            aria-expanded={open === m.id}
            onPointerDown={(e) => { e.preventDefault(); setOpen(open === m.id ? null : m.id); }}
            onPointerEnter={() => { if (open && open !== m.id) setOpen(m.id); }}
          >
            {m.label}
          </button>
          {open === m.id && (
            <div className="mb-drop" role="menu">
              {m.items.map((it, i) => {
                if (it.sep) return <div key={i} className="mb-sep" />;
                if (it.header) return <div key={i} className="mb-head">{it.header}</div>;
                return (
                  <button
                    key={i}
                    type="button"
                    role="menuitem"
                    className={'mb-item' + (it.danger ? ' danger' : '')}
                    disabled={it.disabled}
                    title={it.hint || ''}
                    onClick={() => { setOpen(null); it.onClick?.(); }}
                  >
                    <span className="mb-check">{it.checked ? '✓' : ''}</span>
                    <span className="mb-label">{it.label}</span>
                    {it.shortcut && <span className="mb-key">{it.shortcut}</span>}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
