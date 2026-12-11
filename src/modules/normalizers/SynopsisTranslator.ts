import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ITranslatorModule } from '../../core/types.ts';
import {
  hasSevereRepetition,
  sanitizeDescriptionText,
} from './TextSanitizer.ts';

const CJK_REGEX = /[\u3040-\u30ff\u4e00-\u9faf]/;
const MAX_CACHE_ENTRIES = 10_000;
const MAX_CHUNK_CHARS = 180;
const DISK_CACHE_VERSION = 2;
const DEFAULT_LOCAL_MODEL = 'Xenova/opus-mt-ja-en';
const DEFAULT_DISK_CACHE_FILE = path.resolve(process.cwd(), '.cache', 'translations.json');

export type LocalTranslationRunner = (chunk: string) => Promise<string>;

export interface LocalTranslatorStatus {
  engine: 'local-onnx';
  model: string;
  cacheDir: string;
  ready: boolean;
  loading: boolean;
  diskCacheEntries?: number;
  error?: string;
}

export interface SynopsisTranslatorOptions {
  modelId?: string;
  cacheDir?: string;
  /** Optional disk cache file path (defaults to .cache/translations.json unless custom runner is used) */
  diskCacheFile?: string | null;
  /** Optional override runner for deterministic unit testing. */
  runner?: LocalTranslationRunner;
}

const BULLET_PREFIX_REGEX = /^([・●■◆◇★☆▪▸►※\-*])\s*(.+)$/;

/**
 * Splits a single Japanese line into sentence-bounded chunks <= MAX_CHUNK_CHARS so
 * MarianMT (512-token context window) never truncates long paragraphs.
 */
export function splitJapaneseLineIntoChunks(
  line: string,
  maxChars: number = MAX_CHUNK_CHARS
): string[] {
  const normalized = line.replace(/\u3000/g, ' ').replace(/[ \t]+/g, ' ').trim();
  if (!normalized) return [];
  if (normalized.length <= maxChars) return [normalized];

  // Split right after Japanese/Latin sentence-ending punctuation while keeping delimiters attached
  const sentences = normalized
    .split(/(?<=[。！？!?…])|(?<=\.\s)/)
    .map((s) => s.trim())
    .filter(Boolean);

  const chunks: string[] = [];
  let current = '';

  const flushCurrent = () => {
    if (current.trim()) {
      chunks.push(current.trim());
      current = '';
    }
  };

  for (const sentence of sentences) {
    if (sentence.length > maxChars) {
      flushCurrent();
      // Fall back to clause boundaries (、 , ) or hard slicing if a single sentence is huge
      const clauses = sentence
        .split(/(?<=[、,])/)
        .map((c) => c.trim())
        .filter(Boolean);
      let sub = '';
      for (const clause of clauses) {
        if (clause.length > maxChars) {
          if (sub) {
            chunks.push(sub.trim());
            sub = '';
          }
          for (let i = 0; i < clause.length; i += maxChars) {
            chunks.push(clause.slice(i, i + maxChars).trim());
          }
          continue;
        }
        if ((sub + clause).length > maxChars) {
          if (sub) chunks.push(sub.trim());
          sub = clause;
        } else {
          sub += clause;
        }
      }
      if (sub.trim()) chunks.push(sub.trim());
      continue;
    }

    const candidate = current ? `${current} ${sentence}` : sentence;
    if (candidate.length > maxChars) {
      flushCurrent();
      current = sentence;
    } else {
      current = candidate;
    }
  }

  flushCurrent();
  return chunks;
}

function extractTranslationText(output: unknown): string {
  if (!output) return '';
  if (Array.isArray(output)) {
    const first = output[0] as { translation_text?: unknown } | undefined;
    return typeof first?.translation_text === 'string' ? first.translation_text.trim() : '';
  }
  const single = output as { translation_text?: unknown };
  return typeof single.translation_text === 'string' ? single.translation_text.trim() : '';
}

/**
 * Local in-process Japanese-to-English neural translator powered by ONNX Runtime
 * (`@huggingface/transformers` + quantized `Xenova/opus-mt-ja-en`).
 * Runs 100% locally on CPU with zero online translation API calls, no API keys,
 * and full multi-line / multi-paragraph preservation.
 */
export class SynopsisTranslator implements ITranslatorModule {
  public name = 'local-onnx-translator';

  private readonly modelId: string;
  private readonly cacheDir: string;
  private readonly diskCacheFile: string | null;
  private readonly customRunner?: LocalTranslationRunner;

  private cache = new Map<string, string>();
  private diskLoaded = false;
  private runnerPromise: Promise<LocalTranslationRunner> | null = null;
  private ready = false;
  private loading = false;
  private lastError?: string;

  constructor(options?: SynopsisTranslatorOptions) {
    this.modelId =
      options?.modelId?.trim() ||
      process.env.LOCAL_TRANSLATOR_MODEL?.trim() ||
      DEFAULT_LOCAL_MODEL;
    this.cacheDir =
      options?.cacheDir?.trim() ||
      process.env.LOCAL_TRANSLATOR_CACHE_DIR?.trim() ||
      path.join(process.cwd(), '.cache', 'models');
    this.customRunner = options?.runner;
    if (options?.diskCacheFile !== undefined) {
      this.diskCacheFile = options.diskCacheFile ? path.resolve(options.diskCacheFile) : null;
    } else {
      // Keep custom unit-test runners isolated unless diskCacheFile is explicitly supplied
      this.diskCacheFile = this.customRunner ? null : DEFAULT_DISK_CACHE_FILE;
    }
    if (this.customRunner) {
      this.ready = true;
    }
  }

  private hashCacheKey(normalizedInput: string): string {
    return crypto
      .createHash('sha256')
      .update(`${this.modelId}\0${normalizedInput}`)
      .digest('hex');
  }

  private ensureDiskCacheLoaded(): void {
    if (this.diskLoaded || !this.diskCacheFile) return;
    this.diskLoaded = true;
    try {
      if (!fs.existsSync(this.diskCacheFile)) return;
      const raw = JSON.parse(fs.readFileSync(this.diskCacheFile, 'utf8')) as {
        v?: number;
        entries?: Record<string, string>;
      };
      if (raw && raw.entries && typeof raw.entries === 'object') {
        for (const [k, v] of Object.entries(raw.entries)) {
          if (typeof v === 'string' && v.trim()) {
            // Drop severely corrupted/repetitive entries from older cache versions so they re-translate cleanly
            if (hasSevereRepetition(v)) continue;
            const cleaned = sanitizeDescriptionText(v);
            if (cleaned) {
              this.cache.set(k, cleaned);
            }
          }
        }
      }
    } catch {
      // Ignore corrupt translation cache file
    }
  }

  private persistDiskCache(): void {
    if (!this.diskCacheFile) return;
    try {
      const entries: Record<string, string> = {};
      for (const [k, v] of this.cache.entries()) {
        entries[k] = v;
      }
      fs.mkdirSync(path.dirname(this.diskCacheFile), { recursive: true });
      fs.writeFileSync(
        this.diskCacheFile,
        JSON.stringify({ v: DISK_CACHE_VERSION, model: this.modelId, entries }),
        'utf8'
      );
    } catch {
      // Non-fatal if cache cannot be written
    }
  }

  /** Fast synchronous lookup for already-cached translations without awaiting ONNX. */
  public getCachedTranslation(text: string): string | null {
    const normalizedInput = sanitizeDescriptionText(text);
    if (!normalizedInput) return null;
    if (!CJK_REGEX.test(normalizedInput)) return normalizedInput;
    this.ensureDiskCacheLoaded();
    const key = this.hashCacheKey(normalizedInput);
    const cached = this.cache.get(key);
    if (!cached || hasSevereRepetition(cached)) return null;
    return sanitizeDescriptionText(cached);
  }

  public getStatus(): LocalTranslatorStatus {
    this.ensureDiskCacheLoaded();
    return {
      engine: 'local-onnx',
      model: this.modelId,
      cacheDir: this.cacheDir,
      ready: this.ready,
      loading: this.loading,
      diskCacheEntries: this.cache.size,
      error: this.lastError,
    };
  }

  /**
   * Pre-warms the local ONNX translation pipeline asynchronously so subsequent
   * translations execute immediately in-process without cold-load latency.
   */
  public async warmup(): Promise<void> {
    if (this.customRunner || this.ready) return;
    try {
      await this.getRunner();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      console.warn(`[SynopsisTranslator] Local ONNX warmup warning: ${this.lastError}`);
    }
  }

  private async getRunner(): Promise<LocalTranslationRunner> {
    if (this.customRunner) return this.customRunner;
    if (!this.runnerPromise) {
      this.loading = true;
      this.lastError = undefined;
      this.runnerPromise = (async () => {
        try {
          const { env, pipeline } = await import('@huggingface/transformers');
          env.cacheDir = this.cacheDir;
          env.useBrowserCache = false;
          env.allowLocalModels = true;

          const pipe = await pipeline('translation', this.modelId, {
            dtype: 'q8',
          });

          const runner: LocalTranslationRunner = async (chunk: string) => {
            // Scale max_new_tokens proportionally to chunk length and apply anti-repetition decoding
            // constraints so MarianMT never enters runaway word-duplication loops.
            const maxNewTokens = Math.min(220, Math.max(40, Math.ceil(chunk.length * 2.2) + 28));
            const output = await pipe(chunk, {
              max_new_tokens: maxNewTokens,
              num_beams: 2,
              no_repeat_ngram_size: 3,
              repetition_penalty: 1.35,
            } as Record<string, unknown>);
            return sanitizeDescriptionText(extractTranslationText(output));
          };

          this.ready = true;
          this.loading = false;
          this.lastError = undefined;
          return runner;
        } catch (err) {
          this.ready = false;
          this.loading = false;
          this.lastError = err instanceof Error ? err.message : String(err);
          this.runnerPromise = null;
          throw err;
        }
      })();
    }
    return this.runnerPromise;
  }

  public async translateToEnglish(text: string): Promise<string | null> {
    const normalizedInput = sanitizeDescriptionText(text);
    if (!normalizedInput) return null;

    // Already English (no Japanese/CJK characters) — instant 0ms sanitized passthrough
    if (!CJK_REGEX.test(normalizedInput)) {
      return normalizedInput;
    }

    this.ensureDiskCacheLoaded();
    const cacheKey = this.hashCacheKey(normalizedInput);
    const cached = this.cache.get(cacheKey);
    if (cached && !hasSevereRepetition(cached)) {
      const cleanCached = sanitizeDescriptionText(cached);
      // Refresh LRU position
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cleanCached);
      return cleanCached;
    }

    const runner = await this.getRunner();
    const lines = normalizedInput.split('\n');
    const translatedLines: string[] = [];

    for (const rawLine of lines) {
      const trimmedLine = rawLine.trim();
      if (!trimmedLine) {
        translatedLines.push('');
        continue;
      }

      if (!CJK_REGEX.test(trimmedLine)) {
        translatedLines.push(trimmedLine);
        continue;
      }

      let bulletPrefix = '';
      let lineContent = trimmedLine;
      const bulletMatch = trimmedLine.match(BULLET_PREFIX_REGEX);
      if (bulletMatch) {
        bulletPrefix = bulletMatch[1] === '※' ? 'Note: ' : '- ';
        lineContent = bulletMatch[2].trim();
      }

      const chunks = splitJapaneseLineIntoChunks(lineContent, MAX_CHUNK_CHARS);
      const translatedChunks: string[] = [];

      for (const chunk of chunks) {
        if (!CJK_REGEX.test(chunk)) {
          translatedChunks.push(chunk);
          continue;
        }
        const rawChunkTranslation = (await runner(chunk)).trim();
        const cleanedChunk = sanitizeDescriptionText(rawChunkTranslation);
        if (cleanedChunk) {
          translatedChunks.push(cleanedChunk);
        }
      }

      const joinedLine = sanitizeDescriptionText(
        translatedChunks.join(' ').replace(/\s{2,}/g, ' ').trim()
      );
      translatedLines.push(joinedLine ? `${bulletPrefix}${joinedLine}` : trimmedLine);
    }

    const finalTranslation = sanitizeDescriptionText(
      translatedLines
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
    );

    if (!finalTranslation) return null;

    if (this.cache.size >= MAX_CACHE_ENTRIES) {
      const oldestKey = this.cache.keys().next().value;
      if (oldestKey !== undefined) {
        this.cache.delete(oldestKey);
      }
    }
    this.cache.set(cacheKey, finalTranslation);
    this.persistDiskCache();

    return finalTranslation;
  }
}
