import React from 'react';
import { useWorkbench } from '../state/WorkbenchContext';
import type { DensityMode, ThemeMode } from '../state/settings';
import { StatusDot } from '../ui';

const DENSITIES: DensityMode[] = ['compact', 'default', 'comfortable'];
const THEMES: ThemeMode[] = ['dark', 'light', 'auto'];

export const StatusBar: React.FC = () => {
  const {
    serverInfo,
    mangaDotConnected,
    activeJobCount,
    failedJobCount,
    settings,
    setTheme,
    setDensity,
    setSettingsDialogOpen,
    openSystemTab,
    toggleBottomDock,
  } = useWorkbench();

  const sourcerCount = serverInfo?.sourcers?.length ?? 5;
  const translatorReady = serverInfo?.translator?.ready !== false;

  const cycleDensity = () => {
    const idx = DENSITIES.indexOf(settings.density);
    setDensity(DENSITIES[(idx + 1) % DENSITIES.length]);
  };

  const cycleTheme = () => {
    const idx = THEMES.indexOf(settings.theme);
    setTheme(THEMES[(idx + 1) % THEMES.length]);
  };

  return (
    <footer
      role="status"
      aria-label="Workbench status bar"
      className="hidden md:flex h-6 px-2.5 bg-rail border-t border-line items-center justify-between gap-4 text-[11px] text-fg-muted select-none shrink-0"
    >
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={() => setSettingsDialogOpen(true)}
          className="hover:text-fg transition-colors cursor-pointer"
          title="Configure MangaDot connection in Settings"
        >
          <StatusDot
            tone={mangaDotConnected ? 'ok' : 'warn'}
            label={mangaDotConnected ? 'MangaDot auth ready' : 'MangaDot auth not configured'}
            className="text-[11px]"
          />
        </button>

        <span className="text-line-strong" aria-hidden="true">
          |
        </span>

        <button
          type="button"
          onClick={() => openSystemTab('quality')}
          className="hover:text-fg transition-colors cursor-pointer tabular-nums"
          title="Open Quality & Source Health diagnostics"
        >
          <StatusDot
            tone="ok"
            label={`${sourcerCount} sourcers`}
            className="text-[11px]"
          />
        </button>

        <span className="text-line-strong" aria-hidden="true">
          |
        </span>

        <button
          type="button"
          onClick={() => openSystemTab('architecture')}
          className="hover:text-fg transition-colors cursor-pointer"
          title="Inspect local ONNX translator status"
        >
          <StatusDot
            tone={translatorReady ? 'ok' : 'warn'}
            label={translatorReady ? 'Translator ready' : 'Translator warming'}
            className="text-[11px]"
          />
        </button>

        <span className="text-line-strong" aria-hidden="true">
          |
        </span>

        <button
          type="button"
          onClick={() => toggleBottomDock('jobs')}
          className="hover:text-fg transition-colors cursor-pointer font-mono tabular-nums"
          title="Open background jobs dock"
        >
          {activeJobCount > 0 ? (
            <span className="text-accent font-medium">{activeJobCount} running</span>
          ) : failedJobCount > 0 ? (
            <span className="text-danger font-medium">{failedJobCount} failed</span>
          ) : (
            <span>Jobs idle</span>
          )}
        </button>
      </div>

      <div className="flex items-center gap-3 shrink-0">
        <button
          type="button"
          onClick={cycleDensity}
          className="hover:text-fg transition-colors cursor-pointer capitalize"
          title="Switch row density (Compact / Default / Comfortable)"
        >
          Density: {settings.density}
        </button>
        <span className="text-line-strong" aria-hidden="true">
          |
        </span>
        <button
          type="button"
          onClick={cycleTheme}
          className="hover:text-fg transition-colors cursor-pointer capitalize"
          title="Switch theme (Dark / Light / Auto)"
        >
          Theme: {settings.theme}
        </button>
      </div>
    </footer>
  );
};
