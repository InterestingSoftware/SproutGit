/**
 * Deletes data left behind by the removed "AI Providers" settings section:
 * the saved API keys (`ai-provider-keys.bin`) and the `aiProviders` settings
 * row. Nothing reads either any more, and the key file may be plaintext, so
 * it shouldn't linger on disk. Never throws, so it can't block startup.
 */
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { eq, type ConfigDb } from '@sproutgit/database';
import { settings } from '@sproutgit/database/schema/config';
import { log } from './telemetry.js';

export function removeLegacyAiProviderData(configDb: ConfigDb, userDataPath: string): void {
  try {
    rmSync(join(userDataPath, 'ai-provider-keys.bin'), { force: true });
  } catch (err) {
    log.warn('[ai-provider-cleanup] could not delete saved API keys', err);
  }
  try {
    configDb.delete(settings).where(eq(settings.key, 'aiProviders')).run();
  } catch (err) {
    log.warn('[ai-provider-cleanup] could not delete provider settings', err);
  }
}
