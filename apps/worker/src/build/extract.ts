import { brotliDecompressSync, crc32, gunzipSync } from 'node:zlib';
import { fromBuffer, type Entry, type ZipFile } from 'yauzl';

const entryLimit = 5000;
const maxPathBytes = 800;

function openArchive(bytes: Buffer) {
  return new Promise<ZipFile>((resolve, reject) => {
    fromBuffer(bytes, { lazyEntries: true, strictFileNames: true, validateEntrySizes: true },
      (error, archive) => error ? reject(error) : resolve(archive));
  });
}

function nextEntry(archive: ZipFile) {
  return new Promise<Entry | undefined>((resolve, reject) => {
    const onEntry = (entry: Entry) => { clean(); resolve(entry); };
    const onEnd = () => { clean(); resolve(undefined); };
    const onError = (error: Error) => { clean(); reject(error); };
    function clean() {
      archive.off('entry', onEntry).off('end', onEnd).off('error', onError);
    }
    archive.once('entry', onEntry).once('end', onEnd).once('error', onError);
    archive.readEntry();
  });
}

export async function readBounded(stream: AsyncIterable<Uint8Array | string>, limit: number) {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of stream) {
    if (typeof chunk === 'string') throw new Error('Expected binary archive data');
    size += chunk.byteLength;
    if (size > limit) throw new Error('Decoded size limit exceeded');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function safePath(fileName: string) {
  const path = fileName.replace(/\/$/, '');
  // Object keys are also served as decoded URL segments.
  // eslint-disable-next-line no-control-regex
  if (Buffer.byteLength(path) > maxPathBytes || /[\\%\u0000-\u001f\u007f]/u.test(path) || path.includes(':')
      || path.split('/').some((part) => !part || ['.', '..', '__manifest.json'].includes(part.toLowerCase()))) {
    throw new Error('Archive contains an unsafe or reserved path');
  }
  return path;
}

async function readEntry(archive: ZipFile, entry: Entry, remaining: number) {
  if (entry.uncompressedSize > remaining) throw new Error('Decoded size limit exceeded');
  const stream = await new Promise<NodeJS.ReadableStream>((resolve, reject) => {
    archive.openReadStream(entry, (error, body) => error ? reject(error) : resolve(body));
  });
  const bytes = await readBounded(stream, remaining);
  if (crc32(bytes) !== entry.crc32) throw new Error('Archive checksum mismatch');
  return bytes;
}

export type ExtractedFile = { path: string; bytes: Buffer; source?: string };

export async function extractBuild(raw: Buffer, maxBytes: number): Promise<ExtractedFile[]> {
  if (raw.length < 1 || raw.length > maxBytes) throw new Error('ZIP size limit exceeded');
  const archive = await openArchive(raw);
  const files: ExtractedFile[] = [];
  const names = new Set<string>();
  // ZIP output and browser-decoded gzip/Brotli output share this budget.
  let remaining = maxBytes * 5;
  try {
    if (archive.entryCount > entryLimit) throw new Error('Archive entry limit exceeded');
    for (let entry = await nextEntry(archive); entry; entry = await nextEntry(archive)) {
      const path = safePath(entry.fileName);
      const directory = entry.fileName.endsWith('/');
      const mode = (entry.externalFileAttributes >>> 16) & 0xf000;
      if (names.has(path.toLowerCase()) || (mode !== 0 && mode !== (directory ? 0x4000 : 0x8000)) || entry.isEncrypted()) {
        throw new Error('Archive contains duplicate, encrypted, or non-regular entries');
      }
      names.add(path.toLowerCase());
      if (directory) {
        if (entry.uncompressedSize !== 0) throw new Error('Archive directory contains data');
        continue;
      }
      const bytes = await readEntry(archive, entry, remaining);
      remaining -= bytes.length;
      const suffix = path.match(/\.(gz|br)$/i)?.[1]?.toLowerCase();
      let decoded = bytes;
      let decodedPath = path;
      if (suffix) {
        if (remaining === 0) throw new Error('Decoded size limit exceeded');
        const unzip = suffix === 'gz' ? gunzipSync : brotliDecompressSync;
        decoded = unzip(bytes, { maxOutputLength: remaining });
        remaining -= decoded.length;
        decodedPath = path.slice(0, -3);
      }
      const source = /\.(html?|xhtml|svg|[cm]?js|css)$/i.test(decodedPath) ? decoded.toString('utf8') : undefined;
      files.push({ path, bytes, source });
    }
    return files;
  } finally {
    archive.close();
  }
}
