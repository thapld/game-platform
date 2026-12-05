import { CreateBucketCommand, HeadBucketCommand, PutObjectCommand, S3ServiceException } from '@aws-sdk/client-s3';
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { describe, expect, test, vi } from 'vitest';
import { ensureBucket } from '../src/ensure-bucket.js';
import { assertFixtureSeedAllowed } from '../src/seed.js';

describe('game-edge seed-guard', () => {
  test('refuses NODE_ENV=production when GP_SEED_FIXTURES is unset or not true', () => {
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production' })).toThrow(/GP_SEED_FIXTURES=true/);
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production', GP_SEED_FIXTURES: 'false' })).toThrow(
      /GP_SEED_FIXTURES/,
    );
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production', GP_SEED_FIXTURES: '1' })).toThrow(
      /GP_SEED_FIXTURES=true/,
    );
  });

  test('allows NODE_ENV=production only when GP_SEED_FIXTURES=true', () => {
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'production', GP_SEED_FIXTURES: 'true' })).not.toThrow();
  });

  test('allows non-production by default unless GP_SEED_FIXTURES=false', () => {
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'development' })).not.toThrow();
    expect(() => assertFixtureSeedAllowed({})).not.toThrow();
    expect(() => assertFixtureSeedAllowed({ NODE_ENV: 'development', GP_SEED_FIXTURES: 'false' })).toThrow(
      /GP_SEED_FIXTURES=false/,
    );
  });

  test('spawning src/seed.ts in NODE_ENV=production exits non-zero without writing S3 objects', async () => {
    const seedPath = resolve(import.meta.dirname, '../src/seed.ts');
    const tsxBin = resolve(import.meta.dirname, '../node_modules/.bin/tsx');
    const result = await new Promise<{
      code: number | null;
      signal: NodeJS.Signals | null;
      killed: boolean;
      stderr: string;
    }>((resolvePromise) => {
      execFile(
        tsxBin,
        [seedPath],
        {
          env: {
            ...process.env,
            NODE_ENV: 'production',
            GP_SEED_FIXTURES: '',
            S3_ENDPOINT: 'http://127.0.0.1:1',
          },
          encoding: 'utf8',
          timeout: 10_000,
        },
        (err, _stdout, stderr) => {
          resolvePromise({
            code: err ? (typeof err.code === 'number' ? err.code : null) : 0,
            signal: err?.signal ?? null,
            killed: err?.killed ?? false,
            stderr,
          });
        },
      );
    });

    expect(result.killed).toBe(false);
    expect(result.signal).toBeNull();
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('GP_SEED_FIXTURES=true');
    expect(result.stderr).not.toContain('ECONNREFUSED');
  }, 15_000);
});

describe('ensureBucket', () => {
  test('is a no-op when bucket already exists and writes 0 objects', async () => {
    const send = vi.fn(async (cmd: unknown) => {
      if (cmd instanceof HeadBucketCommand) return {};
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    await ensureBucket({ send }, 'game-builds');

    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadBucketCommand);
    expect(send.mock.calls.some(([cmd]) => cmd instanceof CreateBucketCommand)).toBe(false);
    expect(send.mock.calls.some(([cmd]) => cmd instanceof PutObjectCommand)).toBe(false);
  });

  test('creates bucket on 404 and writes 0 objects', async () => {
    const send = vi.fn(async (cmd: unknown) => {
      if (cmd instanceof HeadBucketCommand) {
        throw new S3ServiceException({
          name: 'NotFound',
          $fault: 'client',
          $metadata: { httpStatusCode: 404 },
        });
      }
      if (cmd instanceof CreateBucketCommand) return {};
      throw new Error(`Unexpected command: ${String(cmd)}`);
    });

    await ensureBucket({ send }, 'game-builds');

    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[0]).toBeInstanceOf(HeadBucketCommand);
    expect(send.mock.calls[1]?.[0]).toBeInstanceOf(CreateBucketCommand);
    expect(send.mock.calls.some(([cmd]) => cmd instanceof PutObjectCommand)).toBe(false);
  });

  test('propagates non-404 errors without calling CreateBucketCommand', async () => {
    const send = vi.fn(async () => {
      throw new S3ServiceException({
        name: 'Forbidden',
        message: 'Forbidden',
        $fault: 'client',
        $metadata: { httpStatusCode: 403 },
      });
    });

    await expect(ensureBucket({ send }, 'game-builds')).rejects.toThrow(/Forbidden/);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
