import React from 'react';
import { Maximize2, Minimize2, X } from 'lucide-react';
import { useDetailsPortal, useDetailsSlot, useWorkbench } from '../state/WorkbenchContext';
import { IconButton, ResizeHandle } from '../ui';

export const DetailsPanel: React.FC = () => {
  const { activeTabId, layout, updateLayout, setDetailsSlot } = useWorkbench();
  const detailsSlot = useDetailsSlot();
  const { setBodyEl, setHeaderActionsEl } = useDetailsPortal();

  const isVisible =
    Boolean(detailsSlot) &&
    detailsSlot!.ownerTabId === activeTabId &&
    layout.detailsPanelOpen;

  const handleClose = () => {
    updateLayout({ detailsPanelOpen: false, detailsPanelExpanded: false });
    setDetailsSlot(null);
  };

  return (
    <>
      {isVisible && !layout.detailsPanelExpanded && (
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
        aria-hidden={!isVisible}
        style={
          !isVisible || layout.detailsPanelExpanded
            ? undefined
            : { width: `${layout.detailsPanelWidth}px` }
        }
        className={
          isVisible
            ? `${
                layout.detailsPanelExpanded
                  ? 'flex-1 w-full'
                  : 'w-full lg:w-auto max-w-full lg:max-w-[55%] shrink-0'
              } h-full bg-panel border-l border-line flex flex-col overflow-hidden z-10`
            : 'hidden'
        }
      >
        <div className="px-3 py-2 border-b border-line bg-raised flex items-start justify-between gap-2 shrink-0">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2 min-w-0">
              <h2 className="text-[13px] font-semibold text-fg truncate">
                {detailsSlot?.title ?? ''}
              </h2>
            </div>
            {detailsSlot?.subtitle && (
              <p className="text-[12px] text-fg-muted truncate mt-0.5">{detailsSlot.subtitle}</p>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            <div ref={setHeaderActionsEl} className="inline-flex items-center gap-1" />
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
        <div ref={setBodyEl} className="flex-1 min-h-0 overflow-hidden flex flex-col" />
      </aside>
    </>
  );
};
