import React from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { useWorkbench } from '../state/WorkbenchContext';
import { IconButton, ResizeHandle } from '../ui';

export const DetailsPanel: React.FC = () => {
  const { detailsSlot, activeTabId, layout, updateLayout, setDetailsSlot } = useWorkbench();

  const isVisible =
    Boolean(detailsSlot) &&
    detailsSlot!.ownerTabId === activeTabId &&
    layout.detailsPanelOpen;

  if (!isVisible || !detailsSlot) return null;

  const handleClose = () => {
    updateLayout({ detailsPanelOpen: false, detailsPanelExpanded: false });
    setDetailsSlot(null);
  };

  return (
    <>
      {!layout.detailsPanelExpanded && (
        <ResizeHandle
          orientation="vertical"
          ariaLabel="Resize details panel"
          onDelta={(delta) =>
            updateLayout({
              detailsPanelWidth: Math.max(
                340,
                Math.min(860, layout.detailsPanelWidth - delta)
              ),
            })
          }
          className="hidden lg:block"
        />
      )}
      <aside
        aria-label="Details panel"
        style={
          layout.detailsPanelExpanded
            ? undefined
            : { width: `${layout.detailsPanelWidth}px` }
        }
        className={`${
          layout.detailsPanelExpanded
            ? 'flex-1 w-full'
            : 'w-full lg:w-auto max-w-full lg:max-w-[55%] shrink-0'
        } h-full bg-panel border-l border-line flex flex-col overflow-hidden z-10`}
      >
        <div className="px-3 py-2 border-b border-line bg-raised flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-[13px] font-semibold text-fg truncate">{detailsSlot.title}</h2>
              {detailsSlot.headerBadges}
            </div>
            {detailsSlot.subtitle && (
              <p className="text-[12px] text-fg-muted truncate mt-0.5">{detailsSlot.subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {detailsSlot.headerActions}
            <IconButton
              label={layout.detailsPanelExpanded ? 'Restore panel width' : 'Expand details panel'}
              size="sm"
              onClick={() =>
                updateLayout({ detailsPanelExpanded: !layout.detailsPanelExpanded })
              }
            >
              {layout.detailsPanelExpanded ? (
                <Minimize2 className="w-3.5 h-3.5" />
              ) : (
                <Maximize2 className="w-3.5 h-3.5" />
              )}
            </IconButton>
            <IconButton label="Close details panel" size="sm" onClick={handleClose}>
              <X className="w-3.5 h-3.5" />
            </IconButton>
          </div>
        </div>
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">{detailsSlot.content}</div>
      </aside>
    </>
  );
};
