import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown, Search } from 'lucide-react';

export interface SelectOption<V extends string | number = string> {
  value: V;
  label: string;
  /** Second line under the label. */
  description?: string;
  icon?: ReactNode;
  /** Options with the same group are listed under that heading. */
  group?: string;
  disabled?: boolean;
}

interface SelectProps<V extends string | number> {
  value: V;
  onChange: (value: V) => void;
  options: SelectOption<V>[];
  placeholder?: string;
  /** Show a search box (default: when there are more than 8 options). */
  searchable?: boolean;
  disabled?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  /** Extra classes for the button. */
  className?: string;
  size?: 'sm' | 'md';
  /** Fill the width of its container (default), or fit its text. */
  fullWidth?: boolean;
}

/**
 * A dropdown that looks the same on every system and theme (the native
 * <select> list is drawn by the OS). Keyboard: arrows, Home/End, Enter,
 * Escape and type-to-find; a search box for long lists.
 */
export function Select<V extends string | number>({
  value,
  onChange,
  options,
  placeholder = 'Choose…',
  searchable,
  disabled,
  className = '',
  size = 'md',
  fullWidth = true,
  ...aria
}: SelectProps<V>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [pos, setPos] = useState<{ left: number; top: number; width: number; maxHeight: number; up: boolean } | null>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const typed = useRef({ text: '', at: 0 });
  const listId = useId();
  const withSearch = searchable ?? options.length > 8;

  const selected = options.find((o) => o.value === value);
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return q ? options.filter((o) => `${o.label} ${o.description ?? ''} ${o.group ?? ''}`.toLowerCase().includes(q)) : options;
  }, [options, query]);

  const place = () => {
    const b = buttonRef.current?.getBoundingClientRect();
    if (!b) return;
    const below = window.innerHeight - b.bottom - 8;
    const above = b.top - 8;
    const up = below < 220 && above > below;
    setPos({ left: b.left, top: up ? b.top - 4 : b.bottom + 4, width: Math.max(b.width, 180), maxHeight: Math.min(320, up ? above : below), up });
  };

  const openList = () => {
    if (disabled) return;
    place();
    setQuery('');
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    setOpen(true);
  };
  const close = (focusButton = true) => {
    setOpen(false);
    if (focusButton) buttonRef.current?.focus();
  };
  const pick = (o: SelectOption<V>) => {
    if (o.disabled) return;
    onChange(o.value);
    close();
  };

  useLayoutEffect(() => {
    if (!open) return;
    if (withSearch) searchRef.current?.focus();
    else listRef.current?.focus();
  }, [open, withSearch]);

  // Keep the list next to its button; close on outside clicks.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!listRef.current?.parentElement?.contains(t) && !buttonRef.current?.contains(t)) close(false);
    };
    const onMove = () => place();
    window.addEventListener('mousedown', onDown, true);
    window.addEventListener('resize', onMove);
    window.addEventListener('scroll', onMove, true);
    return () => {
      window.removeEventListener('mousedown', onDown, true);
      window.removeEventListener('resize', onMove);
      window.removeEventListener('scroll', onMove, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLElement>(`[data-index="${active}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [active, open]);

  const move = (delta: number) => {
    if (!shown.length) return;
    let i = active;
    for (let n = 0; n < shown.length; n++) {
      i = (i + delta + shown.length) % shown.length;
      if (!shown[i].disabled) break;
    }
    setActive(i);
  };

  const onListKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      move(1);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      move(-1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      setActive(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      setActive(shown.length - 1);
    } else if (e.key === 'Enter' || (e.key === ' ' && !withSearch)) {
      e.preventDefault();
      if (shown[active]) pick(shown[active]);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === 'Tab') {
      close(false);
    } else if (!withSearch && e.key.length === 1) {
      // Type to jump to an option.
      const now = Date.now();
      typed.current = { text: (now - typed.current.at < 700 ? typed.current.text : '') + e.key.toLowerCase(), at: now };
      const i = shown.findIndex((o) => o.label.toLowerCase().startsWith(typed.current.text));
      if (i >= 0) setActive(i);
    }
  };

  const pad = size === 'sm' ? 'h-7 px-2 text-[11px]' : 'h-9 px-3 text-xs';
  let lastGroup: string | undefined;

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-label={aria['aria-label']}
        aria-labelledby={aria['aria-labelledby']}
        disabled={disabled}
        onClick={() => (open ? close() : openList())}
        onKeyDown={(e) => {
          if (!open && (e.key === 'ArrowDown' || e.key === 'ArrowUp' || e.key === 'Enter' || e.key === ' ')) {
            e.preventDefault();
            openList();
          }
        }}
        className={`${fullWidth ? 'w-full' : 'w-auto'} flex items-center gap-2 ${pad} bg-surface-3 border border-border hover:border-border-hover rounded-lg text-left text-text-primary cursor-pointer transition-colors focus:outline-none focus:border-brand-500 focus:ring-1 focus:ring-brand-500/20 disabled:opacity-50 disabled:cursor-not-allowed ${
          open ? 'border-brand-500' : ''
        } ${className}`}
      >
        {selected?.icon && <span className="shrink-0 text-text-secondary">{selected.icon}</span>}
        <span className={`flex-1 truncate ${selected ? '' : 'text-text-muted'}`}>{selected?.label ?? placeholder}</span>
        <ChevronDown size={14} className={`shrink-0 text-text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      {open &&
        pos &&
        createPortal(
          <div
            data-select-popup
            className="fixed z-[200] bg-surface-1 border border-border rounded-lg shadow-2xl overflow-hidden flex flex-col motion-pop"
            style={{
              ['--menu-origin' as string]: pos.up ? 'bottom center' : 'top center',
              left: pos.left,
              width: pos.width,
              maxHeight: pos.maxHeight,
              ...(pos.up ? { bottom: window.innerHeight - pos.top } : { top: pos.top }),
            }}
          >
            {withSearch && (
              <div className="relative p-1.5 border-b border-border shrink-0">
                <Search size={12} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-text-muted pointer-events-none" />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActive(0);
                  }}
                  onKeyDown={onListKey}
                  placeholder="Search…"
                  aria-label="Search options"
                  aria-controls={listId}
                  className="w-full h-7 pl-7 pr-2 bg-surface-0 border border-border rounded-md text-xs text-text-primary placeholder:text-text-muted focus:outline-none focus:border-brand-500"
                />
              </div>
            )}
            <div ref={listRef} id={listId} role="listbox" tabIndex={-1} onKeyDown={onListKey} className="overflow-y-auto py-1 focus:outline-none" aria-activedescendant={`${listId}-${active}`}>
              {shown.length === 0 && <div className="px-3 py-2 text-xs text-text-muted">Nothing matches “{query}”.</div>}
              {shown.map((o, i) => {
                const header = o.group && o.group !== lastGroup ? o.group : null;
                lastGroup = o.group;
                const isSel = o.value === value;
                return (
                  <div key={String(o.value)}>
                    {header && <div className="px-3 pt-2 pb-1 text-[10px] font-bold uppercase tracking-wider text-text-muted">{header}</div>}
                    <div
                      id={`${listId}-${i}`}
                      data-index={i}
                      role="option"
                      aria-selected={isSel}
                      aria-disabled={o.disabled}
                      onMouseEnter={() => setActive(i)}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => pick(o)}
                      className={`flex items-start gap-2 mx-1 px-2 py-1.5 rounded-md text-xs cursor-pointer ${
                        o.disabled ? 'opacity-40 cursor-not-allowed' : i === active ? 'bg-surface-hover text-text-primary' : 'text-text-primary'
                      }`}
                    >
                      {o.icon && <span className="shrink-0 mt-0.5 text-text-secondary">{o.icon}</span>}
                      <span className="flex-1 min-w-0">
                        <span className={`block truncate ${isSel ? 'font-semibold text-brand-500' : ''}`}>{o.label}</span>
                        {o.description && <span className="block text-[11px] text-text-muted leading-snug">{o.description}</span>}
                      </span>
                      {isSel && <Check size={13} className="shrink-0 mt-0.5 text-brand-500" />}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>,
          document.body
        )}
    </>
  );
}
