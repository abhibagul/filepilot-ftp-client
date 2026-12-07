import React, { useState, useRef, useEffect } from 'react';

interface SplitPaneProps {
  direction: 'horizontal' | 'vertical';
  initialSize: number; // percentage (0-100) for horizontal, pixels for vertical
  minSize?: number;
  maxSize?: number;
  children: [React.ReactElement, React.ReactElement];
  onChange?: (size: number) => void;
  /** Which pane `initialSize` sizes: the first (default) or the second
   *  (e.g. a bottom panel that keeps its height when the window grows). */
  anchor?: 'start' | 'end';
  /** Remember the size across restarts under this localStorage key. */
  storageKey?: string;
}

export const SplitPane: React.FC<SplitPaneProps> = ({
  direction,
  initialSize,
  minSize = 100,
  maxSize,
  children,
  onChange,
  anchor = 'start',
  storageKey,
}) => {
  const stored = storageKey ? Number(localStorage.getItem(storageKey)) : NaN;
  const [size, setSize] = useState(Number.isFinite(stored) && stored > 0 ? stored : initialSize);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const isDraggingRef = useRef(false);

  useEffect(() => {
    if (storageKey && localStorage.getItem(storageKey)) return;
    setSize(initialSize);
  }, [initialSize, storageKey]);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    isDraggingRef.current = true;
    document.body.style.cursor = direction === 'horizontal' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
  };

  useEffect(() => {
    const handleMouseMove = (e: MouseEvent) => {
      if (!isDraggingRef.current || !containerRef.current) return;

      const rect = containerRef.current.getBoundingClientRect();
      let newSize = size;

      if (direction === 'horizontal') {
        const deltaX = e.clientX - rect.left;
        newSize = (deltaX / rect.width) * 100;
        
        const minPct = (minSize / rect.width) * 100;
        const maxPct = maxSize ? (maxSize / rect.width) * 100 : 90;
        if (newSize < minPct) newSize = minPct;
        if (newSize > maxPct) newSize = maxPct;
      } else {
        newSize = anchor === 'end' ? rect.bottom - e.clientY : e.clientY - rect.top;
        if (newSize < minSize) newSize = minSize;
        if (maxSize && newSize > maxSize) newSize = maxSize;
        // Always leave room for the other pane.
        if (newSize > rect.height - minSize) newSize = Math.max(minSize, rect.height - minSize);
      }

      setSize(newSize);
      if (onChange) {
        onChange(newSize);
      }
    };

    const handleMouseUp = () => {
      if (isDraggingRef.current) {
        isDraggingRef.current = false;
        if (storageKey) localStorage.setItem(storageKey, String(Math.round(size)));
        document.body.style.cursor = '';
        document.body.style.userSelect = '';
      }
    };

    window.addEventListener('mousemove', handleMouseMove);
    window.addEventListener('mouseup', handleMouseUp);

    return () => {
      window.removeEventListener('mousemove', handleMouseMove);
      window.removeEventListener('mouseup', handleMouseUp);
    };
  }, [size, direction, minSize, maxSize, onChange, anchor, storageKey]);

  const [leftOrTop, rightOrBottom] = children;

  const containerStyle: React.CSSProperties = {
    display: 'flex',
    flexDirection: direction === 'horizontal' ? 'row' : 'column',
    width: '100%',
    height: '100%',
    overflow: 'hidden',
  };

  const sizedStyle: React.CSSProperties =
    direction === 'horizontal'
      ? { width: `${size}%`, flexShrink: 0, minWidth: minSize }
      : { height: `${size}px`, flexShrink: 0, minHeight: minSize };
  const flexStyle: React.CSSProperties = {
    flex: 1,
    minWidth: direction === 'horizontal' ? minSize : undefined,
    minHeight: direction === 'vertical' ? minSize : 0,
    overflow: 'hidden',
  };
  const firstPaneStyle = anchor === 'end' ? flexStyle : sizedStyle;
  const secondPaneStyle = anchor === 'end' ? { ...sizedStyle, overflow: 'hidden' } : flexStyle;

  const dividerStyle: React.CSSProperties = {
    cursor: direction === 'horizontal' ? 'col-resize' : 'row-resize',
    backgroundColor: 'var(--color-surface-2)',
    borderLeft: direction === 'horizontal' ? '1px solid var(--color-border)' : undefined,
    borderRight: direction === 'horizontal' ? '1px solid var(--color-border)' : undefined,
    borderTop: direction === 'vertical' ? '1px solid var(--color-border)' : undefined,
    borderBottom: direction === 'vertical' ? '1px solid var(--color-border)' : undefined,
    flexShrink: 0,
  };

  const dividerSizeStyle: React.CSSProperties =
    direction === 'horizontal'
      ? { width: '6px', height: '100%' }
      : { height: '6px', width: '100%' };

  return (
    <div ref={containerRef} style={containerStyle}>
      <div style={firstPaneStyle}>{leftOrTop}</div>
      <div
        onMouseDown={handleMouseDown}
        style={{ ...dividerStyle, ...dividerSizeStyle }}
        className="hover:bg-brand-500 active:bg-brand-500 transition-colors duration-100"
      />
      <div style={secondPaneStyle}>{rightOrBottom}</div>
    </div>
  );
};
