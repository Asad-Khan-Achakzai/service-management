import { createReadStream } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { extname } from 'node:path';
import { createHash } from 'node:crypto';
import fileType from 'file-type';
import yauzl from 'yauzl';
import { kindLimit, type AttachmentKind } from '@vsp/shared';
import { AppError } from '../errors';

const MACRO_EXT = new Set(['.docm', '.xlsm', '.pptm', '.dotm', '.xltm', '.potm']);
const LEGACY_OFFICE = new Set(['.doc', '.xls', '.ppt', '.dot', '.xlt', '.pot']);
const OFFICE_EXT = {
  '.docx': {
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    part: 'word/document.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
  },
  '.xlsx': {
    mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    part: 'xl/workbook.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'
  },
  '.pptx': {
    mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    part: 'ppt/presentation.xml',
    contentType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml'
  }
} as const;

const IMAGE_MIME = new Set(['image/jpeg', 'image/png', 'image/webp']);
const VIDEO_MIME = new Set(['video/mp4', 'video/quicktime']);
const AUDIO_MIME = new Set(['audio/mp4', 'audio/x-m4a', 'audio/m4a']);
const AUDIO_EXT = new Set(['.m4a', '.mp4', '.aac']);

export interface InspectedUpload {
  mime: string;
  kind: AttachmentKind;
  size: number;
  checksum: string;
}

async function sha256File(path: string): Promise<string> {
  const hash = createHash('sha256');
  const stream = createReadStream(path);
  for await (const chunk of stream) hash.update(chunk as Buffer);
  return hash.digest('hex');
}

async function readHead(path: string, length: number): Promise<Buffer> {
  const handle = await open(path, 'r');
  try {
    const buf = Buffer.alloc(length);
    const { bytesRead } = await handle.read(buf, 0, length, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function reject(message: string): never {
  throw new AppError('VALIDATION', message);
}

function inspectOfficeArchive(path: string, expected: (typeof OFFICE_EXT)[keyof typeof OFFICE_EXT]): Promise<void> {
  return new Promise((resolve, rejectPromise) => {
    const started = Date.now();
    let entries = 0;
    let uncompressed = 0;
    let compressed = 0;
    let inflateWork = 0;
    let sawContentTypes = false;
    let sawRels = false;
    let sawPart = false;
    const names = new Set<string>();

    yauzl.open(path, { lazyEntries: true, autoClose: true }, (err, zip) => {
      if (err || !zip) {
        rejectPromise(new AppError('VALIDATION', 'The Office file is not a valid archive'));
        return;
      }
      const fail = (message: string) => {
        zip.close();
        rejectPromise(new AppError('VALIDATION', message));
      };
      zip.readEntry();
      zip.on('entry', entry => {
        if (Date.now() - started > 5000) return fail('Office archive inspection timed out');
        entries += 1;
        if (entries > 256) return fail('Office archive has too many entries');
        if (typeof entry.isEncrypted === 'function' && entry.isEncrypted()) {
          return fail('Encrypted Office packages are not allowed');
        }
        const name = entry.fileName.replace(/\\/g, '/');
        if (name.startsWith('/') || name.includes('..')) return fail('Office archive contains an unsafe path');
        if (names.has(name)) return fail('Office archive contains duplicate entries');
        names.add(name);
        uncompressed += entry.uncompressedSize;
        compressed += entry.compressedSize;
        if (uncompressed > 40 * 1024 * 1024) return fail('Office archive uncompressed size is too large');
        if (entry.compressedSize > 0 && entry.uncompressedSize / entry.compressedSize > 100) {
          return fail('Office archive compression ratio is too high');
        }
        if (compressed > 0 && uncompressed / compressed > 100) {
          return fail('Office archive compression ratio is too high');
        }
        const lower = name.toLowerCase();
        if (
          lower.includes('vbaproject.bin') ||
          lower.includes('vbadata.xml') ||
          lower.includes('macrosheets') ||
          lower.includes('macroenabled') ||
          lower.endsWith('.docm') ||
          lower.endsWith('.xlsm') ||
          lower.endsWith('.pptm') ||
          lower.endsWith('.dotm') ||
          lower.endsWith('.xltm') ||
          lower.endsWith('.potm') ||
          lower.includes('oleobject') ||
          lower.includes('embeddings/')
        ) {
          return fail('Macro-enabled or embedded Office content is not allowed');
        }
        if (lower.endsWith('.zip') || lower.endsWith('.docx') || lower.endsWith('.xlsx') || lower.endsWith('.pptx')) {
          return fail('Nested Office archives are not allowed');
        }
        if (name === '[Content_Types].xml') {
          if (entry.uncompressedSize > 1024 * 1024) return fail('Office content types part is too large');
          zip.openReadStream(entry, (streamErr, stream) => {
            if (streamErr || !stream) return fail('Office content types could not be read');
            const chunks: Buffer[] = [];
            let read = 0;
            stream.on('data', (chunk: Buffer) => {
              read += chunk.length;
              inflateWork += chunk.length;
              if (read > 1024 * 1024 || inflateWork > 40 * 1024 * 1024) {
                stream.destroy();
                fail('Office archive decompression limit exceeded');
                return;
              }
              chunks.push(chunk);
            });
            stream.on('error', () => fail('Office content types could not be read'));
            stream.on('end', () => {
              if (read !== entry.uncompressedSize && entry.uncompressedSize > 0 && read > entry.uncompressedSize) {
                fail('Office archive decompression limit exceeded');
                return;
              }
              const xml = Buffer.concat(chunks).toString('utf8');
              if (/macroEnabled/i.test(xml) || /vbaProject/i.test(xml)) {
                fail('Macro-enabled Office files are not allowed');
                return;
              }
              if (!xml.includes(expected.contentType)) {
                fail('Office content type does not match the file extension');
                return;
              }
              sawContentTypes = true;
              zip.readEntry();
            });
          });
          return;
        }
        if (name === '_rels/.rels') sawRels = true;
        if (name === expected.part) sawPart = true;
        zip.readEntry();
      });
      zip.on('end', () => {
        if (!sawContentTypes || !sawRels || !sawPart) {
          rejectPromise(new AppError('VALIDATION', 'Office archive is missing required package parts'));
          return;
        }
        resolve();
      });
      zip.on('error', () => rejectPromise(new AppError('VALIDATION', 'The Office file is not a valid archive')));
    });
  });
}

function assertDuration(kind: AttachmentKind, durationMs?: number | null): void {
  const limit = kindLimit(kind);
  if (limit.maxDurationSec == null) return;
  if (durationMs == null) return;
  if (!Number.isFinite(durationMs) || durationMs <= 0) reject('The media duration is invalid');
  if (durationMs > limit.maxDurationSec * 1000) {
    reject(kind === 'video' ? 'The video is longer than 60 seconds' : 'The voice note is longer than 3 minutes');
  }
}

export async function inspectIntakeUpload(
  path: string,
  originalName: string,
  declaredKind?: string,
  durationMs?: number | null
): Promise<InspectedUpload> {
  const ext = extname(originalName || '').toLowerCase();
  if (MACRO_EXT.has(ext)) reject('Macro-enabled Office files are not allowed');
  if (LEGACY_OFFICE.has(ext)) reject('Legacy Office files are not allowed');

  const head = await readHead(path, 4100);
  const sniffed = await fileType.fromBuffer(head);
  const size = (await stat(path)).size;
  if (size <= 0) reject('The file is empty');
  const checksum = await sha256File(path);

  if (ext in OFFICE_EXT) {
    if (head.subarray(0, 4).toString('binary') !== 'PK\u0003\u0004') reject('Office files must be OOXML archives');
    const expected = OFFICE_EXT[ext as keyof typeof OFFICE_EXT];
    await inspectOfficeArchive(path, expected);
    if (size > kindLimit('document').maxBytes) reject('The document is larger than 10 MB');
    return { mime: expected.mime, kind: 'document', size, checksum };
  }

  const mime = sniffed?.mime ?? '';
  if (mime === 'application/pdf' || ext === '.pdf') {
    if (mime !== 'application/pdf') reject('The file content does not match a PDF');
    if (size > kindLimit('document').maxBytes) reject('The document is larger than 10 MB');
    return { mime: 'application/pdf', kind: 'document', size, checksum };
  }
  if (IMAGE_MIME.has(mime)) {
    if (size > kindLimit('image').maxBytes) reject('The image is larger than 900 KB');
    return { mime, kind: 'image', size, checksum };
  }
  if (VIDEO_MIME.has(mime) && declaredKind !== 'audio') {
    if (size > kindLimit('video').maxBytes) reject('The video is larger than 20 MB');
    assertDuration('video', durationMs);
    return { mime, kind: 'video', size, checksum };
  }
  if (AUDIO_MIME.has(mime)) {
    if (size > kindLimit('audio').maxBytes) reject('The voice note is larger than 5 MB');
    assertDuration('audio', durationMs);
    return { mime: 'audio/mp4', kind: 'audio', size, checksum };
  }
  if (declaredKind === 'audio' && AUDIO_EXT.has(ext) && (mime === 'video/mp4' || String(mime) === 'audio/mp4' || !mime)) {
    if (size > kindLimit('audio').maxBytes) reject('The voice note is larger than 5 MB');
    assertDuration('audio', durationMs);
    return { mime: 'audio/mp4', kind: 'audio', size, checksum };
  }
  reject('This file type is not allowed');
}

export function kindFromMime(mime: string, storedKind?: string | null): AttachmentKind | null {
  if (storedKind === 'image' || storedKind === 'video' || storedKind === 'audio' || storedKind === 'document') return storedKind;
  if (IMAGE_MIME.has(mime)) return 'image';
  if (VIDEO_MIME.has(mime)) return 'video';
  if (AUDIO_MIME.has(mime) || mime === 'audio/mp4') return 'audio';
  if (mime === 'application/pdf' || mime.includes('officedocument')) return 'document';
  return null;
}
