import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openConfigDb, type ConfigDb } from '@sproutgit/database';
import { settings } from '@sproutgit/database/schema/config';
import { removeLegacyAiProviderData } from '../legacy-ai-provider-cleanup.js';

vi.mock('../telemetry.js', () => ({ log: { warn: vi.fn() } }));

describe('removeLegacyAiProviderData', () => {
  let dir: string;
  let db: ConfigDb;
  const keyFile = () => join(dir, 'ai-provider-keys.bin');
  const keys = () => db.select().from(settings).all().map(r => r.key);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'sg-ai-cleanup-'));
    db = openConfigDb(join(dir, 'config.db'));
    db.insert(settings).values([{ key: 'aiProviders', value: '[]' }, { key: 'theme', value: 'dark' }]).run();
  });
  afterEach(() => {
    db.close(); // Windows can't delete an open database file.
    rmSync(dir, { recursive: true, force: true });
  });

  it('deletes saved keys and provider settings, and leaves other settings alone', () => {
    writeFileSync(keyFile(), 'secret');
    removeLegacyAiProviderData(db, dir);
    expect(existsSync(keyFile())).toBe(false);
    expect(keys()).toEqual(['theme']);
  });

  it('does nothing when there is no key file, and is safe to repeat', () => {
    removeLegacyAiProviderData(db, dir);
    removeLegacyAiProviderData(db, dir);
    expect(keys()).toEqual(['theme']);
  });

  it('still clears settings and does not throw when the key file cannot be deleted', () => {
    mkdirSync(keyFile());
    expect(() => removeLegacyAiProviderData(db, dir)).not.toThrow();
    expect(keys()).toEqual(['theme']);
  });
});
