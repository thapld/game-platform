import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, test } from 'vitest';

const templateDir = resolve(import.meta.dirname, '../Assets/WebGLTemplates/KineticPlay');

describe('KineticPlay Unity WebGL template CSP compliance', () => {
  test('uses only external scripts so portal CSP script-src does not block bootstrap', () => {
    const html = readFileSync(resolve(templateDir, 'index.html'), 'utf8');
    const scriptTags = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
    expect(scriptTags.length).toBeGreaterThanOrEqual(2);
    for (const [, attrs, body] of scriptTags) {
      expect(attrs).toMatch(/\bsrc\s*=/i);
      expect(body.trim()).toBe('');
    }
    expect(existsSync(resolve(templateDir, 'loader.js'))).toBe(true);
  });
});
