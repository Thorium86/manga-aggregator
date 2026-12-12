import React, { useEffect, useMemo, useRef, useState } from 'react';

export interface CatalogVirtualizedGridProps<T> {
  items: T[];
  getKey: (item: T) => string;
  renderItem: (item: T) => React.ReactNode;
  /** Threshold below which items render directly without windowing spacers. Default: 24 */
  virtualizeThreshold?: number;
  /** Extra rows rendered above and below the visible viewport. Default: 3 */
  overscanRows?: number;
  /** Gap in pixels between cards. Default: 14 (Tailwind gap-3.5) */
  gapPx?: number;
  className?: string;
}

function resolveGridColumns(widthPx: number): number {
  if (widthPx >= 1200) return 5;
  if (widthPx >= 768) return 4;
  if (widthPx >= 640) return 3;
  return 2;
}

function findScrollParent(el: HTMLElement | null): HTMLElement | null {
  let node = el?.parentElement ?? null;
  while (node) {
    const style = window.getComputedStyle(node);
    const overflowY = style.overflowY;
    if (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay') {
      return node;
    }
    node = node.parentElement;
  }
  return null;
}

/**
 * Zero-dependency responsive virtualized card grid using scroll container / window scroll + ResizeObserver.
 * Keeps large artist catalogs (100-500+ works) smooth by mounting only visible rows + overscan.
 */
export function CatalogVirtualizedGrid<T>({
  items,
  getKey,
  renderItem,
  virtualizeThreshold = 24,
  overscanRows = 3,
  gapPx = 14,
  className = 'grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 xl:grid-cols-5 gap-3.5',
}: CatalogVirtualizedGridProps<T>) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const scrollParentRef = useRef<HTMLElement | null>(null);
  const [containerWidth, setContainerWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? Math.max(320, window.innerWidth - 64) : 1280
  );
  const [scrollTick, setScrollTick] = useState(0);

  const shouldVirtualize = items.length > virtualizeThreshold;

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !shouldVirtualize) return;

    const scrollParent = findScrollParent(el);
    scrollParentRef.current = scrollParent;

    const updateWidth = () => {
      const next = el.clientWidth;
      if (next > 0) setContainerWidth((prev) => (prev === next ? prev : next));
    };
    updateWidth();

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(updateWidth);
      ro.observe(el);
    }

    let rafId = 0;
    const onScrollOrResize = () => {
      if (rafId) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        setScrollTick((t) => t + 1);
      });
    };

    scrollParent?.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('scroll', onScrollOrResize, { passive: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });

    return () => {
      ro?.disconnect();
      scrollParent?.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('scroll', onScrollOrResize);
      window.removeEventListener('resize', onScrollOrResize);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [shouldVirtualize]);

  const columns = resolveGridColumns(containerWidth);
  const cardWidth = Math.max(120, (containerWidth - gapPx * (columns - 1)) / columns);
  // Cover is aspect-[3/4] (height = 1.333 * width) + ~132px footer metadata block + vertical gap
  const estimatedRowHeight = Math.round(cardWidth * (4 / 3) + 132 + gapPx);
  const totalRows = Math.ceil(items.length / columns);

  const windowSlice = useMemo(() => {
    if (!shouldVirtualize) {
      return { startRow: 0, endRow: totalRows, topPad: 0, bottomPad: 0 };
    }
    const el = containerRef.current;
    const scrollParent = scrollParentRef.current;
    const viewportHeight = scrollParent
      ? scrollParent.clientHeight || window.innerHeight
      : typeof window !== 'undefined'
        ? window.innerHeight
        : 900;
    const parentTop = scrollParent ? scrollParent.getBoundingClientRect().top : 0;
    const containerTop = el ? el.getBoundingClientRect().top : 0;
    const scrolledPastTop = Math.max(0, parentTop - containerTop);

    const visibleStartRow = Math.floor(scrolledPastTop / estimatedRowHeight);
    const visibleRowCount = Math.ceil(viewportHeight / estimatedRowHeight) + 1;
    const startRow = Math.max(0, visibleStartRow - overscanRows);
    const endRow = Math.min(totalRows, visibleStartRow + visibleRowCount + overscanRows);

    return {
      startRow,
      endRow,
      topPad: startRow * estimatedRowHeight,
      bottomPad: Math.max(0, (totalRows - endRow) * estimatedRowHeight),
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldVirtualize, totalRows, estimatedRowHeight, overscanRows, scrollTick]);

  if (!shouldVirtualize) {
    return (
      <div ref={containerRef} className={className}>
        {items.map((item) => (
          <React.Fragment key={getKey(item)}>{renderItem(item)}</React.Fragment>
        ))}
      </div>
    );
  }

  const startIdx = windowSlice.startRow * columns;
  const endIdx = Math.min(items.length, windowSlice.endRow * columns);
  const visibleItems = items.slice(startIdx, endIdx);

  return (
    <div ref={containerRef}>
      {windowSlice.topPad > 0 && <div aria-hidden="true" style={{ height: windowSlice.topPad }} />}
      <div className={className}>
        {visibleItems.map((item) => (
          <React.Fragment key={getKey(item)}>{renderItem(item)}</React.Fragment>
        ))}
      </div>
      {windowSlice.bottomPad > 0 && (
        <div aria-hidden="true" style={{ height: windowSlice.bottomPad }} />
      )}
    </div>
  );
}
