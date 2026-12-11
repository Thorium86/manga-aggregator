import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Loader2, Play } from 'lucide-react';
import type { TestSuiteResponse } from '../types/api';

const CLI_COMMANDS = [
  {
    label: 'Run Node.js unit test suite offline',
    cmd: 'npm test',
  },
  {
    label: 'Run live CLI lookup with a release title',
    cmd: 'npm run cli -- "[Minamoto] Tsuma ni Damatte Sokubaikai ni Ikun ja Nakatta [Digital]"',
  },
  {
    label: 'Run live CLI lookup directly from an E-Hentai gallery URL',
    cmd: 'npm run cli -- "https://e-hentai.org/g/4117167/74486f0b1e/"',
  },
  {
    label: 'Run live CLI lookup directly from a MangaDex title URL',
    cmd: 'npm run cli -- "https://mangadex.org/title/801513ba-a712-498c-8f57-cae55b38cc92"',
  },
];

export function TestRunnerView() {
  const [suite, setSuite] = useState<TestSuiteResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedCmd, setCopiedCmd] = useState<string | null>(null);

  const runSuite = async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/tests');
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || 'Failed to execute parser test suite');
      }
      setSuite(data as TestSuiteResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to execute tests');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    runSuite();
  }, []);

  const copyCommand = async (cmd: string) => {
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCmd(cmd);
      setTimeout(() => setCopiedCmd((prev) => (prev === cmd ? null : prev)), 1800);
    } catch {
      // Clipboard unavailable
    }
  };

  return (
    <div className="space-y-4">
      {/* Summary Metrics Strip */}
      <section className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <MetricCell label="Total Test Cases" value={suite ? String(suite.total) : '—'} />
        <MetricCell label="Passed" value={suite ? String(suite.passed) : '—'} tone="text-ok" />
        <MetricCell
          label="Failed"
          value={suite ? String(suite.failed) : '—'}
          tone={suite && suite.failed > 0 ? 'text-danger' : 'text-fg'}
        />
        <MetricCell label="Execution Time" value={suite ? `${suite.durationMs} ms` : '—'} />
      </section>

      {/* Suite Table */}
      <section className="bg-panel border border-line rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-line">
          <div>
            <h2 className="text-[14px] font-semibold text-fg">Verification Suite</h2>
            <p className="text-[12px] text-fg-muted mt-0.5">
              Deterministic server assertions across{' '}
              <code className="font-mono text-fg">TitleParser</code>,{' '}
              <code className="font-mono text-fg">TagNormalizer</code>,{' '}
              <code className="font-mono text-fg">EHentaiSourcer</code>,{' '}
              <code className="font-mono text-fg">MangaUpdatesSourcer</code>,{' '}
              <code className="font-mono text-fg">NHentaiSourcer</code>,{' '}
              <code className="font-mono text-fg">MangaDexSourcer</code>,{' '}
              <code className="font-mono text-fg">ArchiveInspector</code>,{' '}
              <code className="font-mono text-fg">MangaDotTagMapper</code>,{' '}
              <code className="font-mono text-fg">ArtistCatalogAggregator</code>, and{' '}
              <code className="font-mono text-fg">ChapterResolver</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={runSuite}
            disabled={loading}
            className="h-8 inline-flex items-center gap-1.5 px-3.5 text-[12px] font-medium text-accent-fg bg-accent hover:bg-accent-hover disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Running</span>
              </>
            ) : (
              <>
                <Play className="w-3.5 h-3.5" />
                <span>Re-run Suite</span>
              </>
            )}
          </button>
        </div>

        {error && (
          <div className="mt-3 text-[12px] text-danger bg-danger-bg border border-danger/30 rounded-md px-3 py-2">
            {error}
          </div>
        )}

        {suite && (
          <div className="divide-y divide-line mt-1">
            {suite.results.map((tc) => {
              const expanded = expandedId === tc.id;
              return (
                <div key={tc.id} className="py-2.5">
                  <button
                    type="button"
                    onClick={() => setExpandedId(expanded ? null : tc.id)}
                    className="w-full flex items-start sm:items-center justify-between gap-3 text-left cursor-pointer group"
                  >
                    <div className="flex items-start gap-2 min-w-0">
                      {expanded ? (
                        <ChevronDown className="w-3.5 h-3.5 text-fg-faint shrink-0 mt-0.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-fg-faint shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-[13px] font-medium text-fg group-hover:text-accent transition-colors">
                          {tc.name}
                        </div>
                        <div className="font-mono text-[11px] text-fg-muted mt-0.5 break-all">
                          {tc.input}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0 text-[12px] tabular-nums">
                      {tc.suite && (
                        <>
                          <span className="font-mono text-[11px] text-fg-muted hidden sm:inline">
                            {tc.suite}
                          </span>
                          <span aria-hidden="true" className="text-fg-faint hidden sm:inline">
                            ·
                          </span>
                        </>
                      )}
                      <span className="font-mono text-[11px] text-fg-muted">
                        {tc.durationMs} ms
                      </span>
                      <span
                        className={`font-semibold ${tc.passed ? 'text-ok' : 'text-danger'}`}
                      >
                        {tc.passed ? 'Pass' : 'Fail'}
                      </span>
                    </div>
                  </button>

                  {expanded && (
                    <div className="mt-2.5 ml-5.5 overflow-x-auto border-t border-line pt-2.5">
                      <table className="w-full text-left border-collapse text-[12px]">
                        <thead>
                          <tr className="text-[11px] font-medium text-fg-muted border-b border-line">
                            <th className="py-1.5 pr-3 font-medium">Field</th>
                            <th className="py-1.5 pr-3 font-medium">Expected</th>
                            <th className="py-1.5 pr-3 font-medium">Actual</th>
                            <th className="py-1.5 text-right font-medium">Result</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line font-mono text-[11px]">
                          {tc.assertions.map((a) => (
                            <tr key={a.field}>
                              <td className="py-1.5 pr-3 text-fg-muted">{a.field}</td>
                              <td className="py-1.5 pr-3 text-fg-muted">
                                {formatAssertionValue(a.expected)}
                              </td>
                              <td className="py-1.5 pr-3 text-fg">
                                {formatAssertionValue(a.actual)}
                              </td>
                              <td
                                className={`py-1.5 text-right font-sans font-semibold ${
                                  a.passed ? 'text-ok' : 'text-danger'
                                }`}
                              >
                                {a.passed ? 'Match' : 'Mismatch'}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* CLI Reference */}
      <section className="bg-panel border border-line rounded-md p-4">
        <h2 className="text-[14px] font-semibold text-fg">Terminal Commands</h2>
        <p className="text-[12px] text-fg-muted mt-0.5 mb-3">
          Run the standalone CLI entrypoint or Node.js native test runner directly in your workspace
          terminal.
        </p>
        <div className="space-y-2">
          {CLI_COMMANDS.map((item) => (
            <div
              key={item.cmd}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2.5 bg-inset border border-line rounded-md"
            >
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-fg-muted">{item.label}</div>
                <code className="block font-mono text-[12px] text-fg mt-0.5 break-all">
                  {item.cmd}
                </code>
              </div>
              <button
                type="button"
                onClick={() => copyCommand(item.cmd)}
                className="h-7 inline-flex items-center gap-1.5 px-2.5 text-[12px] font-medium text-fg bg-raised border border-line hover:bg-hover rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
              >
                {copiedCmd === item.cmd ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-ok" />
                    <span>Copied</span>
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    <span>Copy</span>
                  </>
                )}
              </button>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}

function MetricCell({ label, value, tone }: { label: string; value: string; tone?: string }) {
  return (
    <div className="bg-panel border border-line rounded-md p-3.5">
      <div className="text-[12px] font-medium text-fg-muted">{label}</div>
      <div className={`mt-1 text-xl font-semibold tabular-nums ${tone ?? 'text-fg'}`}>{value}</div>
    </div>
  );
}

function formatAssertionValue(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (Array.isArray(val)) return JSON.stringify(val);
  return String(val);
}
