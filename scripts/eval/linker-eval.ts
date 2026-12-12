import fs from 'node:fs';
import path from 'node:path';
import { buildSeedLabeledPairs, loadLabeledCorpusFile } from '../../src/eval/labels.ts';
import {
  compareEvalReports,
  evaluateLinkerCorpus,
  formatEvalReportMarkdown,
  type LinkerEvalReport,
} from '../../src/eval/linkerEval.ts';

function getArg(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) return process.argv[idx + 1];
  return undefined;
}

const corpusPath = path.resolve(getArg('--corpus') || 'data/eval/labels.json');
const baselinePath = getArg('--baseline') ? path.resolve(getArg('--baseline')!) : undefined;
const outPath = getArg('--out') ? path.resolve(getArg('--out')!) : undefined;
const saveBaselinePath = getArg('--save-baseline')
  ? path.resolve(getArg('--save-baseline')!)
  : undefined;

const loaded = loadLabeledCorpusFile(corpusPath);
const pairs = loaded && loaded.pairs.length > 0 ? loaded.pairs : buildSeedLabeledPairs();
const report = evaluateLinkerCorpus(pairs);

let diff = undefined;
if (baselinePath && fs.existsSync(baselinePath)) {
  const baseline = JSON.parse(fs.readFileSync(baselinePath, 'utf8')) as LinkerEvalReport;
  diff = compareEvalReports(report, baseline);
}

if (outPath) {
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2), 'utf8');
}

if (saveBaselinePath) {
  fs.mkdirSync(path.dirname(saveBaselinePath), { recursive: true });
  fs.writeFileSync(saveBaselinePath, JSON.stringify(report, null, 2), 'utf8');
}

console.log(formatEvalReportMarkdown(report, diff));

if (diff?.regressed) {
  process.exitCode = 1;
}
