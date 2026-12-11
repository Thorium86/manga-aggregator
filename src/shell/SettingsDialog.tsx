import React, { useEffect, useState } from 'react';
import { Eye, EyeOff, RefreshCw, RotateCcw, ShieldCheck, Trash2 } from 'lucide-react';
import type { CurationBackupSummary } from '../types/api';
import { useWorkbench } from '../state/WorkbenchContext';
import type { DensityMode, ThemeMode } from '../state/settings';
import {
  Badge,
  Button,
  ConfirmDialog,
  Field,
  Input,
  Modal,
  SegmentedControl,
  Switch,
  Tabs,
} from '../ui';

type SettingsTab = 'appearance' | 'connections' | 'workspace' | 'data';

export const SettingsDialog: React.FC = () => {
  const {
    settingsDialogOpen,
    setSettingsDialogOpen,
    settings,
    updateSettings,
    setTheme,
    setDensity,
    uploadToken,
    setUploadToken,
    mangaDotConnected,
    refreshServerInfo,
    lookupHistory,
    clearLookupHistory,
    artistHistory,
    clearArtistHistory,
    pushToast,
  } = useWorkbench();

  const [tab, setTab] = useState<SettingsTab>('appearance');
  const [showToken, setShowToken] = useState(false);
  const [backups, setBackups] = useState<CurationBackupSummary[]>([]);
  const [loadingBackups, setLoadingBackups] = useState(false);
  const [restoringFile, setRestoringFile] = useState<string | null>(null);
  const [confirmClearHistory, setConfirmClearHistory] = useState(false);

  const loadBackups = async () => {
    setLoadingBackups(true);
    try {
      const res = await fetch('/api/curation/backups');
      if (res.ok) {
        const data = (await res.json()) as { backups?: CurationBackupSummary[] };
        setBackups(Array.isArray(data.backups) ? data.backups : []);
      }
    } catch {
      // Non-fatal
    } finally {
      setLoadingBackups(false);
    }
  };

  useEffect(() => {
    if (settingsDialogOpen && tab === 'data') {
      void loadBackups();
    }
  }, [settingsDialogOpen, tab]);

  const handleRestoreBackup = async (filename: string) => {
    setRestoringFile(filename);
    try {
      const res = await fetch('/api/curation/backups/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename }),
      });
      if (!res.ok) throw new Error('Restore failed');
      pushToast(`Restored curation backup ${filename}`, { tone: 'ok' });
      void loadBackups();
    } catch {
      pushToast('Failed to restore curation backup.', { tone: 'danger' });
    } finally {
      setRestoringFile(null);
    }
  };

  return (
    <>
      <Modal
        open={settingsDialogOpen}
        onClose={() => setSettingsDialogOpen(false)}
        title="Workbench Settings"
        subtitle="Appearance, MangaDot session connection, workspace defaults, and curation backups"
        size="lg"
        footer={
          <Button variant="primary" size="sm" onClick={() => setSettingsDialogOpen(false)}>
            Done
          </Button>
        }
      >
        <div className="space-y-4">
          <Tabs<SettingsTab>
            ariaLabel="Settings categories"
            activeId={tab}
            onChange={setTab}
            items={[
              { id: 'appearance', label: 'Appearance' },
              { id: 'connections', label: 'Connections' },
              { id: 'workspace', label: 'Workspace' },
              { id: 'data', label: 'Data & Backups' },
            ]}
          />

          {tab === 'appearance' && (
            <div className="space-y-4">
              <Field label="Theme" hint="Persisted locally without flash on load">
                <SegmentedControl<ThemeMode>
                  ariaLabel="Color theme"
                  value={settings.theme}
                  onChange={setTheme}
                  size="md"
                  options={[
                    { value: 'dark', label: 'Dark' },
                    { value: 'light', label: 'Light' },
                    { value: 'auto', label: 'Auto (System)' },
                  ]}
                />
              </Field>

              <Field
                label="Row & Control Density"
                hint="Controls table row height and toolbar spacing"
              >
                <SegmentedControl<DensityMode>
                  ariaLabel="Interface density"
                  value={settings.density}
                  onChange={setDensity}
                  size="md"
                  options={[
                    { value: 'compact', label: 'Compact (28px)' },
                    { value: 'default', label: 'Default (34px)' },
                    { value: 'comfortable', label: 'Comfortable (42px)' },
                  ]}
                />
              </Field>
            </div>
          )}

          {tab === 'connections' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 rounded border border-line bg-inset">
                <div className="space-y-0.5">
                  <div className="text-[13px] font-medium text-fg flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-ok" />
                    <span>MangaDot Connection</span>
                  </div>
                  <p className="text-[12px] text-fg-muted">
                    Server credentials come from server-side environment variables; an optional
                    session upload token can override per browser session.
                  </p>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <Badge tone={mangaDotConnected ? 'ok' : 'warn'}>
                    {mangaDotConnected ? 'Connected' : 'Not configured'}
                  </Badge>
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<RefreshCw className="w-3.5 h-3.5" />}
                    onClick={() => void refreshServerInfo()}
                  >
                    Refresh
                  </Button>
                </div>
              </div>

              <Field
                label="Session MangaDot Upload Token (optional)"
                htmlFor="wb-settings-upload-token"
                hint="Memory only — never saved to localStorage or disk"
              >
                <div className="flex items-center gap-2">
                  <Input
                    id="wb-settings-upload-token"
                    type={showToken ? 'text' : 'password'}
                    value={uploadToken}
                    onChange={(e) => setUploadToken(e.target.value)}
                    placeholder="Leave empty to use server-configured credentials"
                    autoComplete="off"
                    className="font-mono"
                  />
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => setShowToken((p) => !p)}
                    icon={showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                  >
                    {showToken ? 'Hide' : 'Show'}
                  </Button>
                  {uploadToken && (
                    <Button variant="ghost" size="sm" onClick={() => setUploadToken('')}>
                      Clear
                    </Button>
                  )}
                </div>
              </Field>
            </div>
          )}

          {tab === 'workspace' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 rounded border border-line bg-inset">
                <div>
                  <div className="text-[13px] font-medium text-fg">Restore open tabs on launch</div>
                  <div className="text-[12px] text-fg-muted">
                    Reopen your active workspace tabs when reloading the app.
                  </div>
                </div>
                <Switch
                  checked={settings.restoreTabsOnLaunch}
                  onChange={(v) => updateSettings({ restoreTabsOnLaunch: v })}
                />
              </div>

              <Field label="Default Catalog View">
                <SegmentedControl<'table' | 'grid' | 'compact'>
                  ariaLabel="Default catalog view"
                  value={settings.defaultCatalogView}
                  onChange={(v) => updateSettings({ defaultCatalogView: v })}
                  size="md"
                  options={[
                    { value: 'table', label: 'Table (Default)' },
                    { value: 'grid', label: 'Cover Grid' },
                    { value: 'compact', label: 'Compact List' },
                  ]}
                />
              </Field>

              <div className="flex items-center justify-between p-3 rounded border border-line bg-inset">
                <div>
                  <div className="text-[13px] font-medium text-fg">
                    Auto-load all catalog pages on search
                  </div>
                  <div className="text-[12px] text-fg-muted">
                    Automatically fetch subsequent sourcer pages until the artist catalog is complete.
                  </div>
                </div>
                <Switch
                  checked={settings.catalogAutoLoadAll}
                  onChange={(v) => updateSettings({ catalogAutoLoadAll: v })}
                />
              </div>
            </div>
          )}

          {tab === 'data' && (
            <div className="space-y-4">
              <div className="flex items-center justify-between p-3 rounded border border-line bg-inset">
                <div>
                  <div className="text-[13px] font-medium text-fg">Local Search &amp; Lookup History</div>
                  <div className="text-[12px] text-fg-muted tabular-nums">
                    {artistHistory.length} recent artists · {lookupHistory.length} recent resolves
                  </div>
                </div>
                <Button
                  variant="danger"
                  size="sm"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onClick={() => setConfirmClearHistory(true)}
                  disabled={artistHistory.length === 0 && lookupHistory.length === 0}
                >
                  Clear histories
                </Button>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold text-fg">
                    Rolling Curation Disk Backups
                  </h3>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={loadingBackups}
                    icon={<RefreshCw className="w-3.5 h-3.5" />}
                    onClick={() => void loadBackups()}
                  >
                    Refresh
                  </Button>
                </div>
                {backups.length === 0 ? (
                  <p className="text-[12px] text-fg-faint p-3 rounded border border-line bg-inset">
                    No rolling backups found on disk yet. Backups are created automatically whenever curation changes are saved.
                  </p>
                ) : (
                  <div className="border border-line rounded divide-y divide-line max-h-56 overflow-y-auto">
                    {backups.map((b) => (
                      <div
                        key={b.filename}
                        className="px-3 py-2 flex items-center justify-between gap-2 text-[12px]"
                      >
                        <div className="min-w-0">
                          <div className="font-mono text-fg truncate">{b.filename}</div>
                          <div className="text-[11px] text-fg-faint tabular-nums">
                            {new Date(b.createdAt).toLocaleString()} · {(b.sizeBytes / 1024).toFixed(1)} KB
                          </div>
                        </div>
                        <Button
                          variant="secondary"
                          size="sm"
                          loading={restoringFile === b.filename}
                          icon={<RotateCcw className="w-3 h-3" />}
                          onClick={() => void handleRestoreBackup(b.filename)}
                        >
                          Restore
                        </Button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </Modal>

      <ConfirmDialog
        open={confirmClearHistory}
        onClose={() => setConfirmClearHistory(false)}
        onConfirm={() => {
          clearArtistHistory();
          clearLookupHistory();
          setConfirmClearHistory(false);
          pushToast('Cleared local search and lookup histories.', { tone: 'ok' });
        }}
        title="Clear local histories?"
        description="This removes your recent artist searches and lookup history from this browser. Saved server curation data and backups are untouched."
        confirmLabel="Clear histories"
        danger
      />
    </>
  );
};
