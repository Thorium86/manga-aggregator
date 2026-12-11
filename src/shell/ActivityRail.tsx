import React from 'react';
import {
  Activity,
  Cpu,
  FileEdit,
  FolderArchive,
  Library,
  Monitor,
  Moon,
  SearchCode,
  Settings,
  Sun,
} from 'lucide-react';
import { useWorkbench } from '../state/WorkbenchContext';
import type { RailSection, ThemeMode } from '../state/settings';

interface RailItemDef {
  id: RailSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}

const PRIMARY_ITEMS: RailItemDef[] = [
  { id: 'catalog', label: 'Catalog', icon: Library },
  { id: 'compose', label: 'Compose', icon: FileEdit },
  { id: 'resolve', label: 'Resolve', icon: SearchCode },
  { id: 'archives', label: 'Archives', icon: FolderArchive },
  { id: 'jobs', label: 'Jobs', icon: Activity },
];

const THEME_ORDER: ThemeMode[] = ['dark', 'light', 'auto'];

export const ActivityRail: React.FC = () => {
  const {
    activeSection,
    setActiveSection,
    activeJobCount,
    failedJobCount,
    settings,
    setTheme,
    setSettingsDialogOpen,
  } = useWorkbench();

  const cycleTheme = () => {
    const idx = THEME_ORDER.indexOf(settings.theme);
    setTheme(THEME_ORDER[(idx + 1) % THEME_ORDER.length]);
  };

  const ThemeIcon =
    settings.theme === 'dark' ? Moon : settings.theme === 'light' ? Sun : Monitor;
  const themeLabel =
    settings.theme === 'dark'
      ? 'Theme: Dark (click for Light)'
      : settings.theme === 'light'
        ? 'Theme: Light (click for Auto)'
        : 'Theme: Auto (click for Dark)';

  return (
    <>
      {/* Desktop Left Activity Rail (48px) */}
      <nav
        aria-label="Primary sections"
        className="hidden md:flex flex-col items-center justify-between w-12 shrink-0 bg-rail border-r border-line py-2 select-none z-20"
      >
        <div className="flex flex-col items-center gap-1 w-full">
          {/* Compact brand monogram */}
          <div
            title="Manga Metadata Hub"
            className="w-8 h-8 mb-1.5 rounded bg-accent text-accent-fg font-mono text-[11px] font-bold flex items-center justify-center tracking-tight"
          >
            MMH
          </div>

          {PRIMARY_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            const showJobBadge =
              item.id === 'jobs' && (activeJobCount > 0 || failedJobCount > 0);

            return (
              <button
                key={item.id}
                type="button"
                aria-label={item.label}
                aria-current={active ? 'page' : undefined}
                title={item.label}
                onClick={() => setActiveSection(item.id)}
                className={`relative w-10 h-10 rounded flex items-center justify-center transition-colors cursor-pointer ${
                  active
                    ? 'bg-panel text-fg shadow-2xs border border-line'
                    : 'text-fg-muted hover:text-fg hover:bg-hover'
                }`}
              >
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-accent"
                  />
                )}
                <Icon className="w-[18px] h-[18px]" aria-hidden="true" />
                {showJobBadge && (
                  <span
                    className={`absolute -top-0.5 -right-0.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-mono font-semibold flex items-center justify-center tabular-nums ${
                      activeJobCount > 0
                        ? 'bg-accent text-accent-fg'
                        : 'bg-danger text-accent-fg'
                    }`}
                  >
                    {activeJobCount > 0 ? activeJobCount : failedJobCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {/* Bottom Utility Group */}
        <div className="flex flex-col items-center gap-1 w-full pt-2 border-t border-line/70">
          <button
            type="button"
            aria-label="System"
            aria-current={activeSection === 'system' ? 'page' : undefined}
            title="System (Architecture, Tests, Diagnostics)"
            onClick={() => setActiveSection('system')}
            className={`relative w-10 h-10 rounded flex items-center justify-center transition-colors cursor-pointer ${
              activeSection === 'system'
                ? 'bg-panel text-fg border border-line'
                : 'text-fg-muted hover:text-fg hover:bg-hover'
            }`}
          >
            {activeSection === 'system' && (
              <span
                aria-hidden="true"
                className="absolute left-0 top-2 bottom-2 w-[3px] rounded-r bg-accent"
              />
            )}
            <Cpu className="w-[18px] h-[18px]" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label="Settings"
            title="Settings"
            onClick={() => setSettingsDialogOpen(true)}
            className="w-10 h-10 rounded flex items-center justify-center text-fg-muted hover:text-fg hover:bg-hover transition-colors cursor-pointer"
          >
            <Settings className="w-[18px] h-[18px]" aria-hidden="true" />
          </button>

          <button
            type="button"
            aria-label={themeLabel}
            title={themeLabel}
            onClick={cycleTheme}
            className="w-10 h-10 rounded flex items-center justify-center text-fg-muted hover:text-fg hover:bg-hover transition-colors cursor-pointer"
          >
            <ThemeIcon className="w-[17px] h-[17px]" aria-hidden="true" />
          </button>
        </div>
      </nav>

      {/* Mobile Bottom Navigation Bar (<768px) */}
      <nav
        aria-label="Mobile sections"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 h-13 bg-rail border-t border-line flex items-center justify-around px-1"
      >
        {[...PRIMARY_ITEMS, { id: 'system' as RailSection, label: 'System', icon: Cpu }].map(
          (item) => {
            const Icon = item.icon;
            const active = activeSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => setActiveSection(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 min-w-[48px] min-h-[44px] px-1.5 rounded text-[11px] font-medium cursor-pointer ${
                  active ? 'text-accent' : 'text-fg-muted'
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                <span className="truncate">{item.label}</span>
                {item.id === 'jobs' && activeJobCount > 0 && (
                  <span className="absolute top-1 right-1.5 min-w-[14px] h-3.5 px-1 rounded-full bg-accent text-accent-fg text-[9px] font-mono font-bold flex items-center justify-center tabular-nums">
                    {activeJobCount}
                  </span>
                )}
              </button>
            );
          }
        )}
      </nav>
    </>
  );
};
