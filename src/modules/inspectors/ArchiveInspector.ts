import * as yauzl from 'yauzl';
import type { InternalChapter } from '../../core/types.ts';

const MAX_ZIP_ENTRIES = 5000;

export class ArchiveInspector {
  private readonly imageExtensions = /\.(jpg|jpeg|png|webp|avif|bmp)$/i;

  /**
   * Scans a local CBZ/ZIP file table via random-access seeking and segments clumped pages into indexed chapters.
   */
  public async inspectArchive(filePath: string): Promise<InternalChapter[]> {
    const fileEntries = await this.readZipEntriesFromFile(filePath);
    return this.segmentEntries(fileEntries);
  }

  /**
   * Scans an in-memory CBZ/ZIP buffer (e.g., from a browser upload) without unpacking to disk.
   */
  public async inspectBuffer(buffer: Buffer): Promise<InternalChapter[]> {
    const fileEntries = await this.readZipEntriesFromBuffer(buffer);
    return this.segmentEntries(fileEntries);
  }

  /**
   * Segments an array of internal archive entry paths into indexed chapters with 0-based page offsets.
   */
  public segmentEntries(fileEntries: string[]): InternalChapter[] {
    const imagePaths = fileEntries
      .map((entry) => entry.replace(/\\/g, '/').replace(/^\/+/, ''))
      .filter((entry) => !entry.startsWith('__MACOSX/') && !entry.includes('/__MACOSX/'))
      .filter((entry) => {
        const base = entry.split('/').pop() || '';
        return !base.startsWith('._') && this.imageExtensions.test(entry);
      })
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));

    if (imagePaths.length === 0) return [];

    // Strategy 1: Check if chapters exist as internal subdirectories
    const chaptersByFolder = this.groupByFolder(imagePaths);
    if (chaptersByFolder.length > 1) {
      return chaptersByFolder;
    }

    // Strategy 2: Check if filenames contain chapter numbers (e.g., "ch01_001.jpg")
    const chaptersByFilename = this.groupByFilenamePattern(imagePaths);
    if (chaptersByFilename.length > 1) {
      return chaptersByFilename;
    }

    // Strategy 3: Single unified chapter (one-shot or unsegmented)
    return [
      {
        chapterIndex: 1,
        name: 'Complete',
        startPage: 0,
        endPage: imagePaths.length - 1,
        pageCount: imagePaths.length,
      },
    ];
  }

  private groupByFolder(imagePaths: string[]): InternalChapter[] {
    const folderMap = new Map<string, string[]>();

    for (const filePath of imagePaths) {
      const parts = filePath.split('/');
      if (parts.length > 1) {
        const folderName = parts.slice(0, -1).join('/');
        if (!folderMap.has(folderName)) folderMap.set(folderName, []);
        folderMap.get(folderName)!.push(filePath);
      }
    }

    if (folderMap.size <= 1) return [];

    const chapters: InternalChapter[] = [];
    let currentOffset = 0;
    let idx = 1;

    for (const [folderName, files] of folderMap.entries()) {
      const count = files.length;
      chapters.push({
        chapterIndex: idx++,
        chapterNumber: this.extractChapterNumber(folderName),
        name: folderName.split('/').pop() || folderName,
        startPage: currentOffset,
        endPage: currentOffset + count - 1,
        pageCount: count,
      });
      currentOffset += count;
    }

    return chapters;
  }

  private groupByFilenamePattern(imagePaths: string[]): InternalChapter[] {
    // Matches patterns like "c01_001.jpg", "ch.1 - 05.png", "Chapter 2 - Page 1.jpg"
    const pattern = /(?:^|[_\s\-\[\(])(?:c|ch|chapter|ep|episode)[_.\s\-]*(\d+(\.\d+)?)/i;

    const groupMap = new Map<number, string[]>();
    for (const filePath of imagePaths) {
      const filename = filePath.split('/').pop() || filePath;
      const match = filename.match(pattern);
      if (match) {
        const num = parseFloat(match[1]);
        if (!groupMap.has(num)) groupMap.set(num, []);
        groupMap.get(num)!.push(filePath);
      }
    }

    if (groupMap.size <= 1) return [];

    const sortedChapterNums = Array.from(groupMap.keys()).sort((a, b) => a - b);
    const chapters: InternalChapter[] = [];
    let currentOffset = 0;
    let idx = 1;

    for (const num of sortedChapterNums) {
      const count = groupMap.get(num)!.length;
      chapters.push({
        chapterIndex: idx++,
        chapterNumber: num,
        name: `Chapter ${num}`,
        startPage: currentOffset,
        endPage: currentOffset + count - 1,
        pageCount: count,
      });
      currentOffset += count;
    }

    return chapters;
  }

  private extractChapterNumber(str: string): number | undefined {
    const match = str.match(/(?:ch|chapter|episode|ep|vol|volume)?[\s_.-]*(\d+(\.\d+)?)/i);
    return match ? parseFloat(match[1]) : undefined;
  }

  private collectZipEntries(zipfile: yauzl.ZipFile): Promise<string[]> {
    return new Promise((resolve, reject) => {
      const entries: string[] = [];
      let settled = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (err) {
          try {
            zipfile.close();
          } catch {
            // Ignore close errors
          }
          reject(err);
        } else {
          resolve(entries);
        }
      };

      zipfile.readEntry();

      zipfile.on('entry', (entry: yauzl.Entry) => {
        if (entries.length >= MAX_ZIP_ENTRIES) {
          finish(new Error(`Archive exceeds maximum entry limit of ${MAX_ZIP_ENTRIES}.`));
          return;
        }
        if (!entry.fileName.endsWith('/')) {
          entries.push(entry.fileName.replace(/\\/g, '/'));
        }
        zipfile.readEntry();
      });

      zipfile.on('end', () => finish());
      zipfile.on('error', (e: Error) => finish(e));
    });
  }

  private readZipEntriesFromFile(filePath: string): Promise<string[]> {
    return new Promise((resolve, reject) => {
      yauzl.open(filePath, { lazyEntries: true }, (err, zipfile) => {
        if (err || !zipfile) {
          return reject(err ?? new Error('Unable to open ZIP archive.'));
        }
        this.collectZipEntries(zipfile).then(resolve, reject);
      });
    });
  }

  private readZipEntriesFromBuffer(buffer: Buffer): Promise<string[]> {
    return new Promise((resolve, reject) => {
      yauzl.fromBuffer(buffer, { lazyEntries: true }, (err, zipfile) => {
        if (err || !zipfile) {
          return reject(err ?? new Error('Invalid or corrupted ZIP/CBZ archive.'));
        }
        this.collectZipEntries(zipfile).then(resolve, reject);
      });
    });
  }
}
