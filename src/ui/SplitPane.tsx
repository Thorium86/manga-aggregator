import React, { useRef } from 'react';

export interface ResizeHandleProps {
  orientation: 'vertical' | 'horizontal';
  onDelta: (deltaPx: number) => void;
  ariaLabel: string;
  className?: string;
}

export const ResizeHandle: React.FC<ResizeHandleProps> = ({
  orientation,
  onDelta,
  ariaLabel,
  className = '',
}) => {
  const draggingRef = useRef(false);

  const handleMouseDown = (e: React.MouseEvent) => {
    e.preventDefault();
    draggingRef.current = true;
    let lastPos = orientation === 'vertical' ? e.clientX : e.clientY;
    document.body.style.cursor = orientation === 'vertical' ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';

    const onMove = (ev: MouseEvent) => {
      if (!draggingRef.current) return;
      const curPos = orientation === 'vertical' ? ev.clientX : ev.clientY;
      const delta = curPos - lastPos;
      if (delta !== 0) {
        lastPos = curPos;
        onDelta(delta);
      }
    };

    const onUp = () => {
      draggingRef.current = false;
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const isVertical = orientation === 'vertical';

  return (
    <div
      role="separator"
      aria-orientation={orientation}
      aria-label={ariaLabel}
      onMouseDown={handleMouseDown}
      className={`shrink-0 transition-colors hover:bg-accent/60 active:bg-accent ${
        isVertical
          ? 'w-1 cursor-col-resize bg-line/80'
          : 'h-1 cursor-row-resize bg-line/80'
      } ${className}`}
    />
  );
};

export interface SplitPaneProps {
  left: React.ReactNode;
  right: React.ReactNode;
  leftWidth: number;
  minLeft?: number;
  maxLeft?: number;
  onLeftWidthChange: (next: number) => void;
  className?: string;
}

export const SplitPane: React.FC<SplitPaneProps> = ({
  left,
  right,
  leftWidth,
  minLeft = 240,
  maxLeft = 640,
  onLeftWidthChange,
  className = '',
}) => (
  <div className={`flex h-full w-full min-h-0 min-w-0 ${className}`}>
    <div
      style={{ width: `${leftWidth}px` }}
      className="shrink-0 h-full min-h-0 overflow-auto border-r border-line"
    >
      {left}
    </div>
    <ResizeHandle
      orientation="vertical"
      ariaLabel="Resize split pane"
      onDelta={(delta) =>
        onLeftWidthChange(Math.max(minLeft, Math.min(maxLeft, leftWidth + delta)))
      }
    />
    <div className="flex-1 h-full min-h-0 min-w-0 overflow-auto">{right}</div>
  </div>
);
