import assert from 'node:assert/strict';
import test from 'node:test';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import { strToU8, zipSync } from 'fflate';

const sdkUrl = 'https://sdk.example/sdk.js';
const html = '<script src="https://sdk.example/sdk.js"></script>';
const zip = (files: Record<string, string | Uint8Array>) => Buffer.from(zipSync(Object.fromEntries(
  Object.entries(files).map(([path, source]) => [path, typeof source === 'string' ? strToU8(source) : source]),
)));
const config = { sdkUrl, backendOrigins: ['https://backend.example'], maxBytes: 4000 };

function withUnixMode(archive: Buffer, fileName: string, mode: number) {
  const nameBytes = Buffer.from(fileName, 'utf8');
  const offset = archive.lastIndexOf(nameBytes);
  assert.notEqual(offset, -1);
  // Central directory header precedes the filename by 46 bytes; external attrs sit at +38.
  const cdHeader = offset - 46;
  assert.equal(archive.readUInt32LE(cdHeader), 0x02014b50);
  archive.writeUInt32LE((mode << 16) >>> 0, cdHeader + 38);
  return archive;
}

function withEncryptedFlag(archive: Buffer) {
  const localHeader = archive.indexOf(Buffer.from([0x50, 0x4b, 0x03, 0x04]));
  assert.notEqual(localHeader, -1);
  archive.writeUInt16LE(archive.readUInt16LE(localHeader + 6) | 0x0001, localHeader + 6);
  const cdHeader = archive.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02]));
  assert.notEqual(cdHeader, -1);
  archive.writeUInt16LE(archive.readUInt16LE(cdHeader + 8) | 0x0001, cdHeader + 8);
  return archive;
}

test('accepts a root game loading the canonical SDK, compressed assets, and a declared backend', async () => {
  const { inspectBuild } = await import('../src/build/inspect.js');
  const outcome = await inspectBuild(zip({
    'index.html': html + '<script type="module" src="game.js.gz"></script><a href="https://backend.example/help">Help</a>',
    'game.js.gz': gzipSync(Buffer.from("window.open('https://backend.example/auth');")),
    'build.wasm.br': brotliCompressSync(Buffer.from('wasm-bytes')),
  }), config);
  assert.equal(outcome.checks.every((check) => check.passed), true);
  assert.deepEqual(outcome.manifest, {
    files: ['index.html', 'game.js.gz', 'build.wasm.br'],
    backendOrigins: ['https://backend.example'],
  });
});

const invalid = [
  ['missing root index', { 'folder/index.html': html }, 'index'],
  ['SDK mentioned in a comment only', { 'index.html': '<!-- ' + html + ' -->' }, 'sdk'],
  ['SDK inside SVG element', { 'index.html': '<svg>' + html + '</svg>' }, 'sdk'],
  ['undeclared anchor', { 'index.html': html + '<a href="https://other.example">Help</a>' }, 'links'],
  ['undeclared object data URL', { 'index.html': html + '<object data="https://other.example/app"></object>' }, 'links'],
  ['undeclared window.open navigation', { 'index.html': html + '<script src="game.js"></script>', 'game.js': "window.open('https://other.example/out');" }, 'links'],
  ['undeclared location.replace in gzipped JS', { 'index.html': html, 'game.js.gz': gzipSync(Buffer.from("location.replace('https://other.example');")) }, 'links'],
  ['blocked ad domain even if declared', { 'index.html': html + '<script src="//imasdk.googleapis.com/sdk.js"></script>' }, 'ads'],
  ['blocked ad domain inside brotli JS', { 'index.html': html, 'game.js.br': brotliCompressSync(Buffer.from('const u = "https://googlesyndication.com/pagead.js";')) }, 'ads'],
  ['reserved manifest filename', { 'index.html': html, '__manifest.json': '{}' }, 'archive'],
  ['nested reserved manifest filename', { 'index.html': html, 'sub/__MANIFEST.JSON': '{}' }, 'archive'],
  ['path traversal entry', { 'index.html': html, '../escape.txt': 'x' }, 'archive'],
  ['case-insensitive duplicate entry', { 'index.html': html, 'INDEX.HTML': html }, 'archive'],
  ['inflated output larger than the budget', { 'index.html': html + ' '.repeat(21000) }, 'archive'],
  ['gzip bomb exceeding decoded budget', { 'index.html': html, 'huge.txt.gz': gzipSync(Buffer.alloc(21000, 0x41)) }, 'archive'],
  ['brotli bomb exceeding decoded budget', { 'index.html': html, 'huge.txt.br': brotliCompressSync(Buffer.alloc(21000, 0x42)) }, 'archive'],
] as const;

for (const [label, files, checkId] of invalid) {
  test('rejects ' + label, async () => {
    const { inspectBuild } = await import('../src/build/inspect.js');
    const outcome = await inspectBuild(zip(files), {
      ...config, backendOrigins: [...config.backendOrigins, 'https://imasdk.googleapis.com'],
    });
    assert.equal(outcome.checks.find(({ id }) => id === checkId)?.passed, false);
    assert.equal(outcome.manifest, undefined);
  });
}

test('rejects symlink, encrypted, and >5000-entry archives', async () => {
  const { inspectBuild } = await import('../src/build/inspect.js');

  const symlinkArchive = withUnixMode(zip({ 'index.html': html, 'link.txt': 'target' }), 'link.txt', 0o120000);
  const symlinkResult = await inspectBuild(symlinkArchive, config);
  assert.equal(symlinkResult.checks.find(({ id }) => id === 'archive')?.passed, false);

  const encryptedArchive = withEncryptedFlag(zip({ 'index.html': html }));
  const encryptedResult = await inspectBuild(encryptedArchive, config);
  assert.equal(encryptedResult.checks.find(({ id }) => id === 'archive')?.passed, false);

  const manyEntries: Record<string, string> = { 'index.html': html };
  for (let i = 0; i < 5000; i += 1) manyEntries[`f${i}.txt`] = '';
  const manyResult = await inspectBuild(zip(manyEntries), { ...config, maxBytes: 2_000_000 });
  assert.equal(manyResult.checks.find(({ id }) => id === 'archive')?.passed, false);
});
