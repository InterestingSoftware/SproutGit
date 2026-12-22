import { ipcMain } from 'electron';
import { log } from '../telemetry.js';

/**
 * Registers an IPC handler, logging (and re-throwing) any error so it's
 * captured in the persistent electron-log file. `ipcMain.handle` already
 * forwards rejections to the renderer on its own, but without this wrapper
 * nothing about the failure is ever recorded for production diagnosis.
 */
export function handle<T>(
  channel: string,
  fn: (event: Electron.IpcMainInvokeEvent, ...args: never[]) => T | Promise<T>,
): void {
  ipcMain.handle(channel, async (event, ...args) => {
    const t0 = Date.now();
    try {
      const r = await fn(event, ...(args as never[]));
      if (process.env['SG_E2E_TRACE']) log.info(`[trace:ipc] ${channel} ${Date.now() - t0}ms`);
      return r;
    } catch (error) {
      log.error(`[ipc:${channel}]`, error);
      throw error;
    }
  });
}
