import {
  MAX_CH00_BYTES,
  MAX_CH00_PAGES,
  MAX_CHAPTER_BYTES,
  MAX_PAGES_PER_CHAPTER,
  type AcquiredPageImage,
} from './AcquisitionEngine.ts';
import type { MangaDotChapterPagePayload } from '../publishers/MangaDotClient.ts';

export interface StitchedChapterPackage {
  pages: MangaDotChapterPagePayload[];
  totalBytes: number;
  pageCount: number;
}

// Precomputed standard IEEE 802.3 CRC-32 lookup table for PKZIP archives
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let k = 0; k < 8; k++) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    crc = CRC32_TABLE[(crc ^ buf[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/**
 * Packages ordered chapter page buffers into a standard PKZIP 2.0 STORE (method 0)
 * `.cbz` archive buffer. Uses zero-compression STORE mode because JPEG/PNG/WebP/AVIF
 * images are already compressed, maximizing speed and ensuring full compatibility
 * with MangaDot's TUS `.cbz`/`.zip` upload endpoint.
 */
export function buildCbzArchive(pages: MangaDotChapterPagePayload[]): Buffer {
  if (!pages || pages.length === 0) {
    throw new Error('Cannot build CBZ archive from 0 pages.');
  }

  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  // Fixed DOS timestamp (2025-01-01 00:00:00) for deterministic output
  const dosTime = 0;
  const dosDate = ((2025 - 1980) << 9) | (1 << 5) | 1;

  for (let i = 0; i < pages.length; i++) {
    const page = pages[i];
    const safeName = (page.filename || `${String(i + 1).padStart(3, '0')}.jpg`)
      .replace(/\\/g, '/')
      .replace(/^\/+/, '')
      .replace(/\.\.\//g, '');
    const nameBytes = Buffer.from(safeName, 'utf8');
    const data = page.bytes;
    const checksum = crc32(data);
    const size = data.length;

    // Local File Header (30 bytes + filename)
    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed to extract (2.0)
    localHeader.writeUInt16LE(0x0800, 6); // General purpose bit flag (UTF-8 filename)
    localHeader.writeUInt16LE(0, 8); // Compression method: 0 (STORE)
    localHeader.writeUInt16LE(dosTime, 10);
    localHeader.writeUInt16LE(dosDate, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(size, 18); // Compressed size
    localHeader.writeUInt32LE(size, 22); // Uncompressed size
    localHeader.writeUInt16LE(nameBytes.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra field length

    localParts.push(localHeader, nameBytes, data);

    // Central Directory File Header (46 bytes + filename)
    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed to extract
    centralHeader.writeUInt16LE(0x0800, 8); // General purpose bit flag (UTF-8)
    centralHeader.writeUInt16LE(0, 10); // Compression method: 0 (STORE)
    centralHeader.writeUInt16LE(dosTime, 12);
    centralHeader.writeUInt16LE(dosDate, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(size, 20);
    centralHeader.writeUInt32LE(size, 24);
    centralHeader.writeUInt16LE(nameBytes.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra field length
    centralHeader.writeUInt16LE(0, 32); // File comment length
    centralHeader.writeUInt16LE(0, 34); // Disk number start
    centralHeader.writeUInt16LE(0, 36); // Internal file attributes
    centralHeader.writeUInt32LE(0, 38); // External file attributes
    centralHeader.writeUInt32LE(offset, 42); // Relative offset of local header

    centralParts.push(centralHeader, nameBytes);
    offset += localHeader.length + nameBytes.length + size;
  }

  const centralDirBuffer = Buffer.concat(centralParts);

  // End of Central Directory Record (22 bytes)
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); // EOCD signature
  eocd.writeUInt16LE(0, 4); // Number of this disk
  eocd.writeUInt16LE(0, 6); // Disk where central directory starts
  eocd.writeUInt16LE(pages.length, 8); // Entries on this disk
  eocd.writeUInt16LE(pages.length, 10); // Total entries
  eocd.writeUInt32LE(centralDirBuffer.length, 12); // Size of central directory
  eocd.writeUInt32LE(offset, 16); // Offset of central directory
  eocd.writeUInt16LE(0, 20); // Comment length

  return Buffer.concat([...localParts, centralDirBuffer, eocd]);
}

/**
 * Stitches ordered page streams from one or more acquisition segments (e.g. merged
 * nhentai + E-Hentai + ASMHentai + Hitomi + local CBZ galleries) into a single
 * continuously numbered MangaDot chapter payload (`001.jpg`, `002.webp`, ...).
 */
export function stitchSegmentPages(
  segmentPageStreams: AcquiredPageImage[][],
  options?: { isCompilationCh00?: boolean }
): StitchedChapterPackage {
  const maxPages = options?.isCompilationCh00 ? MAX_CH00_PAGES : MAX_PAGES_PER_CHAPTER;
  const maxBytes = options?.isCompilationCh00 ? MAX_CH00_BYTES : MAX_CHAPTER_BYTES;

  const flat: AcquiredPageImage[] = [];
  for (const stream of segmentPageStreams) {
    for (const img of stream) {
      if (img && img.bytes && img.bytes.length > 0) {
        flat.push(img);
      }
    }
  }

  if (flat.length === 0) {
    throw new Error('Chapter contains 0 acquired image pages after stitching.');
  }

  if (flat.length > maxPages) {
    throw new Error(
      `Stitched chapter has ${flat.length} pages, exceeding the ${maxPages}-page safety cap.`
    );
  }

  const padWidth = Math.max(3, String(flat.length).length);
  const pages: MangaDotChapterPagePayload[] = [];
  let totalBytes = 0;

  for (let i = 0; i < flat.length; i++) {
    const img = flat[i];
    totalBytes += img.bytes.length;
    if (totalBytes > maxBytes) {
      throw new Error(
        `Stitched chapter exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB upload safety limit.`
      );
    }

    const indexLabel = String(i + 1).padStart(padWidth, '0');
    const cleanExt = (img.ext || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
    pages.push({
      filename: `${indexLabel}.${cleanExt}`,
      mimeType: img.mimeType || 'image/jpeg',
      bytes: img.bytes,
    });
  }

  return {
    pages,
    totalBytes,
    pageCount: pages.length,
  };
}
