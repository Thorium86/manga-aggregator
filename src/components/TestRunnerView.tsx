import { useEffect, useState } from 'react';
import { Check, ChevronDown, ChevronRight, Copy, Loader2, Play } from 'lucide-react';
import type { TestSuiteResponse } from '../types/api';

const CLI_COMMANDS = [
  {
    label: 'Run Node.js unit test suite offline',
    cmd: 'npm test',
  },
  {
    label: 'Run live CLI lookup with the default test input',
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
        <MetricCell
          label="Passed"
          value={suite ? String(suite.passed) : '—'}
          tone="text-[#16A34A] dark:text-[#22C55E]"
        />
        <MetricCell
          label="Failed"
          value={suite ? String(suite.failed) : '—'}
          tone={
            suite && suite.failed > 0
              ? 'text-[#DC2626] dark:text-[#F87171]'
              : 'text-slate-950 dark:text-slate-100'
          }
        />
        <MetricCell label="Execution Time" value={suite ? `${suite.durationMs} ms` : '—'} />
      </section>

      {/* Suite Table */}
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-200 dark:border-[#242938]">
          <div>
            <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
              Verification Suite
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Deterministic server assertions across{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">TitleParser</code>,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">TagNormalizer</code>,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">EHentaiSourcer</code>,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">
                MangaUpdatesSourcer
              </code>
              ,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">NHentaiSourcer</code>,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">MangaDexSourcer</code>
              ,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">
                ArchiveInspector
              </code>
              ,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">
                MangaDotTagMapper
              </code>
              ,{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">
                ArtistCatalogAggregator
              </code>
              , and{' '}
              <code className="font-mono text-slate-700 dark:text-slate-300">ChapterResolver</code>.
            </p>
          </div>
          <button
            type="button"
            onClick={runSuite}
            disabled={loading}
            className="h-8 inline-flex items-center gap-1.5 px-3.5 text-xs font-medium text-white bg-[#2563EB] hover:bg-[#1D4ED8] dark:bg-[#3B82F6] dark:hover:bg-[#2563EB] disabled:opacity-40 rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer"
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
          <div className="mt-3 text-xs text-[#DC2626] dark:text-[#F87171] bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900/50 rounded-md px-3 py-2">
            {error}
          </div>
        )}

        {suite && (
          <div className="divide-y divide-slate-100 dark:divide-[#1D2230] mt-1">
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
                        <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                      ) : (
                        <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0 mt-0.5" />
                      )}
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-slate-900 dark:text-slate-100 group-hover:text-[#2563EB] dark:group-hover:text-[#60A5FA] transition-colors">
                          {tc.name}
                        </div>
                        <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 mt-0.5 break-all">
                          {tc.input}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0 text-xs tabular-nums">
                      {tc.suite && (
                        <>
                          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 hidden sm:inline">
                            {tc.suite}
                          </span>
                          <span
                            aria-hidden="true"
                            className="text-slate-300 dark:text-slate-600 hidden sm:inline"
                          >
                            ·
                          </span>
                        </>
                      )}
                      <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400">
                        {tc.durationMs} ms
                      </span>
                      <span
                        className={`font-semibold ${
                          tc.passed
                            ? 'text-[#16A34A] dark:text-[#22C55E]'
                            : 'text-[#DC2626] dark:text-[#F87171]'
                        }`}
                      >
                        {tc.passed ? 'Pass' : 'Fail'}
                      </span>
                    </div>
                  </button>

                  {expanded && (
                    <div className="mt-2.5 ml-5.5 overflow-x-auto border-t border-slate-100 dark:border-[#1D2230] pt-2.5">
                      <table className="w-full text-left border-collapse text-xs">
                        <thead>
                          <tr className="text-[11px] uppercase tracking-wider text-slate-500 dark:text-slate-400 border-b border-slate-200 dark:border-[#242938]">
                            <th className="py-1.5 pr-3 font-medium">Field</th>
                            <th className="py-1.5 pr-3 font-medium">Expected</th>
                            <th className="py-1.5 pr-3 font-medium">Actual</th>
                            <th className="py-1.5 text-right font-medium">Result</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100 dark:divide-[#1D2230] font-mono text-[11px]">
                          {tc.assertions.map((a) => (
                            <tr key={a.field}>
                              <td className="py-1.5 pr-3 text-slate-700 dark:text-slate-300">
                                {a.field}
                              </td>
                              <td className="py-1.5 pr-3 text-slate-500 dark:text-slate-400">
                                {formatAssertionValue(a.expected)}
                              </td>
                              <td className="py-1.5 pr-3 text-slate-900 dark:text-slate-100">
                                {formatAssertionValue(a.actual)}
                              </td>
                              <td
                                className={`py-1.5 text-right font-sans font-semibold ${
                                  a.passed
                                    ? 'text-[#16A34A] dark:text-[#22C55E]'
                                    : 'text-[#DC2626] dark:text-[#F87171]'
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
      <section className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-4">
        <h2 className="text-sm font-semibold text-slate-950 dark:text-slate-50">
          Terminal Commands
        </h2>
        <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 mb-3">
          Run the standalone CLI entrypoint or Node.js native test runner directly in your workspace
          terminal.
        </p>
        <div className="space-y-2">
          {CLI_COMMANDS.map((item) => (
            <div
              key={item.cmd}
              className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-3 py-2.5 bg-slate-50 dark:bg-[#0B0D12] border border-slate-200 dark:border-[#242938] rounded-md"
            >
              <div className="min-w-0">
                <div className="text-[11px] font-medium text-slate-500 dark:text-slate-400">
                  {item.label}
                </div>
                <code className="block font-mono text-xs text-slate-900 dark:text-slate-100 mt-0.5 break-all">
                  {item.cmd}
                </code>
              </div>
              <button
                type="button"
                onClick={() => copyCommand(item.cmd)}
                className="h-7 inline-flex items-center gap-1.5 px-2.5 text-xs font-medium text-slate-700 dark:text-slate-200 bg-white dark:bg-[#181C27] border border-slate-200 dark:border-[#242938] hover:bg-slate-100 dark:hover:bg-[#222736] rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer self-start sm:self-center"
              >
                {copiedCmd === item.cmd ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-[#16A34A] dark:text-[#22C55E]" />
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
    <div className="bg-white dark:bg-[#12151E] border border-slate-200 dark:border-[#242938] rounded-md p-3.5">
      <div className="text-[11px] font-medium uppercase tracking-wider text-slate-500 dark:text-slate-400">
        {label}
      </div>
      <div
        className={`mt-1 text-xl font-semibold tabular-nums ${
          tone ?? 'text-slate-950 dark:text-slate-100'
        }`}
      >
        {value}
      </div>
    </div>
  );
}

function formatAssertionValue(val: unknown): string {
  if (val === undefined) return 'undefined';
  if (Array.isArray(val)) return JSON.stringify(val);
  return String(val);
}
