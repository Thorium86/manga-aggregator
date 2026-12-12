import {
  SAME_WORK_BORDERLINE_LOW,
  SAME_WORK_THRESHOLD,
  scoreSameWork,
} from '../modules/compiler/linker.ts';
import type { LabeledPair, LabelOrigin } from './labels.ts';

export interface PairwiseMetrics {
  total: number;
  tp: number;
  fp: number;
  tn: number;
  fn: number;
  precision: number;
  recall: number;
  f1: number;
  wrongMerges: number;
  borderlineCount: number;
  borderlineRate: number;
}

export interface BCubedMetrics {
  precision: number;
  recall: number;
  f1: number;
}

export interface PairErrorSample {
  id: string;
  category?: string;
  origin: LabelOrigin;
  expected: 'same' | 'different';
  predicted: 'same' | 'different';
  score: number;
  cannotLink: boolean;
  cannotLinkReason?: string;
  reasons: string[];
  titleA: string;
  titleB: string;
}

export interface LinkerEvalReport {
  generatedAt: string;
  threshold: number;
  borderlineLow: number;
  pairwise: PairwiseMetrics;
  bcubed: BCubedMetrics;
  byOrigin: Record<string, PairwiseMetrics>;
  byCategory: Record<string, PairwiseMetrics>;
  topFalsePositives: PairErrorSample[];
  topFalseNegatives: PairErrorSample[];
}

export interface BaselineDiff {
  f1Delta: number;
  precisionDelta: number;
  recallDelta: number;
  wrongMergesDelta: number;
  borderlineRateDelta: number;
  regressed: boolean;
  summary: string;
}

function createCounter() {
  return {
    total: 0,
    tp: 0,
    fp: 0,
    tn: 0,
    fn: 0,
    borderlineCount: 0,
  };
}

function finalizeCounter(c: ReturnType<typeof createCounter>): PairwiseMetrics {
  const precision = c.tp + c.fp === 0 ? 1 : c.tp / (c.tp + c.fp);
  const recall = c.tp + c.fn === 0 ? 1 : c.tp / (c.tp + c.fn);
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    total: c.total,
    tp: c.tp,
    fp: c.fp,
    tn: c.tn,
    fn: c.fn,
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
    wrongMerges: c.fp,
    borderlineCount: c.borderlineCount,
    borderlineRate: c.total === 0 ? 0 : Number((c.borderlineCount / c.total).toFixed(4)),
  };
}

function buildConnectedComponents(nodes: string[], edges: Array<[string, string]>): Map<string, Set<string>> {
  const adj = new Map<string, Set<string>>();
  for (const n of nodes) adj.set(n, new Set([n]));
  for (const [u, v] of edges) {
    adj.get(u)?.add(v);
    adj.get(v)?.add(u);
  }

  const visited = new Set<string>();
  const clusterOf = new Map<string, Set<string>>();

  for (const node of nodes) {
    if (visited.has(node)) continue;
    const comp = new Set<string>();
    const queue = [node];
    visited.add(node);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      comp.add(cur);
      for (const next of adj.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    for (const member of comp) {
      clusterOf.set(member, comp);
    }
  }

  return clusterOf;
}

function computeBCubed(
  nodes: string[],
  goldEdges: Array<[string, string]>,
  predEdges: Array<[string, string]>
): BCubedMetrics {
  if (nodes.length === 0) return { precision: 1, recall: 1, f1: 1 };
  const goldCluster = buildConnectedComponents(nodes, goldEdges);
  const predCluster = buildConnectedComponents(nodes, predEdges);

  let precSum = 0;
  let recSum = 0;
  for (const node of nodes) {
    const g = goldCluster.get(node)!;
    const p = predCluster.get(node)!;
    let overlap = 0;
    for (const item of p) {
      if (g.has(item)) overlap += 1;
    }
    precSum += overlap / p.size;
    recSum += overlap / g.size;
  }

  const precision = precSum / nodes.length;
  const recall = recSum / nodes.length;
  const f1 = precision + recall === 0 ? 0 : (2 * precision * recall) / (precision + recall);
  return {
    precision: Number(precision.toFixed(4)),
    recall: Number(recall.toFixed(4)),
    f1: Number(f1.toFixed(4)),
  };
}

/**
 * Evaluates `scoreSameWork` across a corpus of labeled edition pairs and returns
 * pairwise metrics, B-cubed clustering metrics, per-origin/per-category breakdowns,
 * and top false positives / false negatives with full diagnostic reasons.
 */
export function evaluateLinkerCorpus(pairs: LabeledPair[]): LinkerEvalReport {
  const overall = createCounter();
  const originMap = new Map<string, ReturnType<typeof createCounter>>();
  const categoryMap = new Map<string, ReturnType<typeof createCounter>>();
  const falsePositives: PairErrorSample[] = [];
  const falseNegatives: PairErrorSample[] = [];

  const nodes = new Set<string>();
  const goldEdges: Array<[string, string]> = [];
  const predEdges: Array<[string, string]> = [];

  for (const pair of pairs) {
    const ev = scoreSameWork(pair.a, pair.b);
    const predictedSame = ev.linked && !ev.cannotLink;
    const expectedSame = pair.label === 'same';
    const isBorderline =
      !ev.cannotLink && ev.score >= SAME_WORK_BORDERLINE_LOW && ev.score < SAME_WORK_THRESHOLD;

    const aNode = `${pair.id}::a::${pair.a.editionKey}`;
    const bNode = `${pair.id}::b::${pair.b.editionKey}`;
    nodes.add(aNode);
    nodes.add(bNode);
    if (expectedSame) goldEdges.push([aNode, bNode]);
    if (predictedSame) predEdges.push([aNode, bNode]);

    const buckets = [overall];
    if (!originMap.has(pair.origin)) originMap.set(pair.origin, createCounter());
    buckets.push(originMap.get(pair.origin)!);

    const cat = pair.category || 'uncategorized';
    if (!categoryMap.has(cat)) categoryMap.set(cat, createCounter());
    buckets.push(categoryMap.get(cat)!);

    for (const b of buckets) {
      b.total += 1;
      if (isBorderline) b.borderlineCount += 1;
      if (expectedSame && predictedSame) b.tp += 1;
      else if (!expectedSame && predictedSame) b.fp += 1;
      else if (!expectedSame && !predictedSame) b.tn += 1;
      else b.fn += 1;
    }

    if (!expectedSame && predictedSame) {
      falsePositives.push({
        id: pair.id,
        category: pair.category,
        origin: pair.origin,
        expected: 'different',
        predicted: 'same',
        score: Number(ev.score.toFixed(4)),
        cannotLink: ev.cannotLink,
        cannotLinkReason: ev.cannotLinkReason,
        reasons: ev.reasons,
        titleA: pair.a.title,
        titleB: pair.b.title,
      });
    } else if (expectedSame && !predictedSame) {
      falseNegatives.push({
        id: pair.id,
        category: pair.category,
        origin: pair.origin,
        expected: 'same',
        predicted: 'different',
        score: Number(ev.score.toFixed(4)),
        cannotLink: ev.cannotLink,
        cannotLinkReason: ev.cannotLinkReason,
        reasons: ev.reasons,
        titleA: pair.a.title,
        titleB: pair.b.title,
      });
    }
  }

  falsePositives.sort((a, b) => b.score - a.score);
  falseNegatives.sort((a, b) => a.score - b.score);

  const byOrigin: Record<string, PairwiseMetrics> = {};
  for (const [k, v] of originMap.entries()) byOrigin[k] = finalizeCounter(v);

  const byCategory: Record<string, PairwiseMetrics> = {};
  for (const [k, v] of categoryMap.entries()) byCategory[k] = finalizeCounter(v);

  return {
    generatedAt: new Date().toISOString(),
    threshold: SAME_WORK_THRESHOLD,
    borderlineLow: SAME_WORK_BORDERLINE_LOW,
    pairwise: finalizeCounter(overall),
    bcubed: computeBCubed(Array.from(nodes), goldEdges, predEdges),
    byOrigin,
    byCategory,
    topFalsePositives: falsePositives.slice(0, 10),
    topFalseNegatives: falseNegatives.slice(0, 10),
  };
}

/**
 * Compares a fresh evaluation report against a saved baseline report.
 * Flags regression if wrong merges increase or pairwise F1 drops by more than `f1Tolerance`.
 */
export function compareEvalReports(
  current: LinkerEvalReport,
  baseline: LinkerEvalReport,
  f1Tolerance = 0.005
): BaselineDiff {
  const f1Delta = Number((current.pairwise.f1 - baseline.pairwise.f1).toFixed(4));
  const precisionDelta = Number((current.pairwise.precision - baseline.pairwise.precision).toFixed(4));
  const recallDelta = Number((current.pairwise.recall - baseline.pairwise.recall).toFixed(4));
  const wrongMergesDelta = current.pairwise.wrongMerges - baseline.pairwise.wrongMerges;
  const borderlineRateDelta = Number(
    (current.pairwise.borderlineRate - baseline.pairwise.borderlineRate).toFixed(4)
  );
  const regressed = wrongMergesDelta > 0 || f1Delta < -f1Tolerance;
  const summary = `F1 ${f1Delta >= 0 ? '+' : ''}${f1Delta}, Precision ${precisionDelta >= 0 ? '+' : ''}${precisionDelta}, Recall ${recallDelta >= 0 ? '+' : ''}${recallDelta}, WrongMerges ${wrongMergesDelta >= 0 ? '+' : ''}${wrongMergesDelta}`;
  return {
    f1Delta,
    precisionDelta,
    recallDelta,
    wrongMergesDelta,
    borderlineRateDelta,
    regressed,
    summary,
  };
}

/**
 * Renders a concise Markdown report suitable for CLI output or PR comments.
 */
export function formatEvalReportMarkdown(report: LinkerEvalReport, diff?: BaselineDiff): string {
  const p = report.pairwise;
  const lines: string[] = [
    '# Linker Evaluation Report',
    '',
    `- **Pairs evaluated**: ${p.total} (TP=${p.tp}, FP=${p.fp}, TN=${p.tn}, FN=${p.fn})`,
    `- **Pairwise Precision / Recall / F1**: ${(p.precision * 100).toFixed(1)}% / ${(p.recall * 100).toFixed(1)}% / ${(p.f1 * 100).toFixed(1)}%`,
    `- **Wrong merges (FP)**: ${p.wrongMerges}`,
    `- **Borderline rate**: ${(p.borderlineRate * 100).toFixed(1)}% (${p.borderlineCount}/${p.total})`,
    `- **B-cubed P / R / F1**: ${(report.bcubed.precision * 100).toFixed(1)}% / ${(report.bcubed.recall * 100).toFixed(1)}% / ${(report.bcubed.f1 * 100).toFixed(1)}%`,
  ];

  if (diff) {
    lines.push(`- **Baseline delta**: ${diff.summary} (${diff.regressed ? 'REGRESSION' : 'OK'})`);
  }

  if (Object.keys(report.byOrigin).length > 0) {
    lines.push('', '## By Origin', '| Origin | Total | Precision | Recall | F1 | Wrong Merges |', '| --- | ---: | ---: | ---: | ---: | ---: |');
    for (const [origin, m] of Object.entries(report.byOrigin)) {
      lines.push(
        `| ${origin} | ${m.total} | ${(m.precision * 100).toFixed(1)}% | ${(m.recall * 100).toFixed(1)}% | ${(m.f1 * 100).toFixed(1)}% | ${m.wrongMerges} |`
      );
    }
  }

  if (report.topFalsePositives.length > 0) {
    lines.push('', '## Top False Positives (Wrong Merges)');
    for (const fp of report.topFalsePositives) {
      lines.push(`- \`${fp.id}\` (score=${fp.score}): "${fp.titleA}" <-> "${fp.titleB}" [${fp.reasons.join('; ')}]`);
    }
  }

  if (report.topFalseNegatives.length > 0) {
    lines.push('', '## Top False Negatives (Missed Links)');
    for (const fn of report.topFalseNegatives) {
      lines.push(
        `- \`${fn.id}\` (score=${fn.score}${fn.cannotLink ? `, cannotLink=${fn.cannotLinkReason}` : ''}): "${fn.titleA}" <-> "${fn.titleB}" [${fn.reasons.join('; ')}]`
      );
    }
  }

  return lines.join('\n');
}
