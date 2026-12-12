import { z } from 'zod';

export interface ParseIssueRecord {
  source: string;
  schema: string;
  path: string;
  message: string;
  recordedAt: number;
}

const MAX_RECENT_PARSE_ISSUES = 100;
const recentParseIssues: ParseIssueRecord[] = [];

export function recordParseIssue(source: string, schema: string, path: string, message: string): void {
  recentParseIssues.unshift({
    source,
    schema,
    path,
    message,
    recordedAt: Date.now(),
  });
  if (recentParseIssues.length > MAX_RECENT_PARSE_ISSUES) {
    recentParseIssues.length = MAX_RECENT_PARSE_ISSUES;
  }
}

export function getRecentParseIssues(limit = 30): ParseIssueRecord[] {
  return recentParseIssues.slice(0, Math.max(1, limit));
}

export function clearRecentParseIssues(): void {
  recentParseIssues.length = 0;
}

// ---------------------------------------------------------------------------
// Lenient Upstream Boundary Schemas (Workstream C7)
// ---------------------------------------------------------------------------

export const EHentaiGMetadataEntrySchema = z
  .object({
    gid: z.union([z.number(), z.string()]).optional().catch(undefined),
    token: z.string().optional().catch(undefined),
    title: z.string().optional().catch(undefined),
    title_jpn: z.string().optional().catch(undefined),
    category: z.string().optional().catch(undefined),
    thumb: z.string().optional().catch(undefined),
    uploader: z.string().optional().catch(undefined),
    posted: z.union([z.string(), z.number()]).transform((v) => String(v)).optional().catch(undefined),
    filecount: z.union([z.string(), z.number()]).optional().catch(undefined),
    filesize: z.number().optional().catch(undefined),
    expunged: z.boolean().optional().catch(undefined),
    rating: z.union([z.string(), z.number()]).transform((v) => String(v)).optional().catch(undefined),
    tags: z.array(z.string()).optional().catch(undefined),
    parent_gid: z.union([z.number(), z.string()]).optional().catch(undefined),
    parent_key: z.string().optional().catch(undefined),
    first_gid: z.union([z.number(), z.string()]).optional().catch(undefined),
    first_key: z.string().optional().catch(undefined),
    current_gid: z.union([z.number(), z.string()]).optional().catch(undefined),
    current_key: z.string().optional().catch(undefined),
    error: z.string().optional().catch(undefined),
  })
  .passthrough();

export const EHentaiGDataResponseSchema = z
  .object({
    gmetadata: z.array(EHentaiGMetadataEntrySchema).optional().catch(undefined),
    error: z.string().optional().catch(undefined),
  })
  .passthrough();

export const NHentaiGallerySchema = z
  .object({
    id: z.union([z.number(), z.string()]),
    media_id: z.union([z.number(), z.string()]).optional().catch(undefined),
    title: z
      .object({
        english: z.string().nullable().optional().catch(undefined),
        japanese: z.string().nullable().optional().catch(undefined),
        pretty: z.string().nullable().optional().catch(undefined),
      })
      .optional()
      .catch(undefined),
    num_pages: z.number().optional().catch(undefined),
    upload_date: z.number().optional().catch(undefined),
    tags: z
      .array(
        z.object({
          type: z.string().optional().catch(undefined),
          name: z.string().optional().catch(undefined),
        })
      )
      .optional()
      .catch(undefined),
  })
  .passthrough();

export const MangaDexMangaSchema = z
  .object({
    id: z.string(),
    attributes: z
      .object({
        title: z.record(z.string(), z.string()).optional().catch(undefined),
        altTitles: z.array(z.record(z.string(), z.string())).optional().catch(undefined),
        year: z.number().nullable().optional().catch(undefined),
        status: z.string().nullable().optional().catch(undefined),
        originalLanguage: z.string().optional().catch(undefined),
      })
      .optional()
      .catch(undefined),
  })
  .passthrough();

export const MangaUpdatesSeriesSchema = z
  .object({
    series_id: z.number(),
    title: z.string().optional().catch(undefined),
    url: z.string().optional().catch(undefined),
    description: z.string().nullable().optional().catch(undefined),
    year: z.union([z.string(), z.number()]).nullable().optional().catch(undefined),
  })
  .passthrough();

/**
 * Validates an upstream response payload against a Zod schema, recording any schema drift
 * issues into `recentParseIssues` without crashing callers when optional fields drift.
 */
export function validateUpstreamPayload<T extends z.ZodTypeAny>(
  source: string,
  schemaName: string,
  schema: T,
  payload: unknown
): { ok: true; data: z.infer<T>; issues: string[] } | { ok: false; issues: string[] } {
  const result = schema.safeParse(payload);
  if (result.success) {
    return { ok: true, data: result.data, issues: [] };
  }
  const issues = result.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`);
  for (const issue of result.error.issues.slice(0, 5)) {
    recordParseIssue(source, schemaName, issue.path.join('.') || '<root>', issue.message);
  }
  return { ok: false, issues };
}
