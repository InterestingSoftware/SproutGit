import { BrowserWindow, app, nativeTheme, screen, shell } from 'electron';
import type { BrowserWindowConstructorOptions, Rectangle } from 'electron';
import { DIALOG_WINDOW_PREFIX, IPC, type DialogWindowSize } from '@sproutgit/types';
import { handle } from './ipc/handle.js';

/**
 * Dialogs (`DialogWindow` in `@sproutgit/ui`) open in their own window, so a
 * small app window can't cut them off. The renderer opens a blank child with
 * `window.open()` and renders into it, which keeps the dialog's state and
 * callbacks in the window that opened it. This module creates, sizes and
 * closes those children.
 */

const SCREEN_MARGIN = 40;

type DialogWindow = { win: BrowserWindow; parent: BrowserWindow; closeApproved: boolean };
const dialogs = new Map<string, DialogWindow>();

let quitting = false;

/** Content size for a dialog, kept small enough to fit on the screen. */
export function fitDialogSize(size: DialogWindowSize, workArea: Rectangle): { width: number; height: number } {
  const fit = (value: number, available: number) =>
    Math.max(1, Math.min(Math.ceil(value), available - SCREEN_MARGIN));
  return { width: fit(size.width, workArea.width), height: fit(size.height, workArea.height) };
}

/** Centres a dialog over its parent, moved as needed to stay on the screen. */
export function centreOver(parent: Rectangle, size: { width: number; height: number }, workArea: Rectangle): { x: number; y: number } {
  const clamp = (value: number, start: number, available: number, length: number) =>
    Math.round(Math.max(start, Math.min(value, start + available - length)));
  return {
    x: clamp(parent.x + (parent.width - size.width) / 2, workArea.x, workArea.width, size.width),
    y: clamp(parent.y + (parent.height - size.height) / 2, workArea.y, workArea.height, size.height),
  };
}

/** The dialog open over `win`, if any. A native file picker has to attach to this rather than to `win`, which is blocked. */
export function openDialogOver(win: BrowserWindow): BrowserWindow | null {
  for (const dialog of dialogs.values()) {
    if (dialog.parent === win && dialog.win.isVisible()) return dialog.win;
  }
  return null;
}

/** Lets `parent` open dialog windows. Every other `window.open()` is denied, with web links going to the browser. */
export function enableDialogWindows(parent: BrowserWindow, isE2EMode: boolean): void {
  parent.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (url === 'about:blank' && frameName.startsWith(DIALOG_WINDOW_PREFIX)) {
      const options: BrowserWindowConstructorOptions = {
        parent,
        // On macOS this makes it a sheet attached to the parent. E2E windows are
        // shown inactive, which a sheet can't be.
        modal: !isE2EMode,
        show: false,
        frame: true,
        titleBarStyle: 'default',
        resizable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        minWidth: 0,
        minHeight: 0,
        backgroundColor: nativeTheme.shouldUseDarkColors ? '#262637' : '#ffffff',
      };
      return { action: 'allow', overrideBrowserWindowOptions: options };
    }
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });

  parent.webContents.on('did-create-window', (win, { frameName }) => {
    const dialog: DialogWindow = { win, parent, closeApproved: false };
    dialogs.set(frameName, dialog);

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void shell.openExternal(url);
      return { action: 'deny' };
    });
    win.webContents.on('will-navigate', event => event.preventDefault());

    // The renderer decides what closing means, e.g. saving a draft first.
    let wasFocused = false;
    win.on('close', event => {
      wasFocused = win.isFocused();
      if (dialog.closeApproved || quitting || parent.isDestroyed()) return;
      event.preventDefault();
      parent.webContents.send(IPC.EVENT_DIALOG_WINDOW_CLOSE_REQUESTED, frameName);
    });

    // A reloaded or closed parent can no longer render into the dialog.
    const discard = () => { if (!win.isDestroyed()) win.destroy(); };
    const onNavigate = (details: Electron.Event<Electron.WebContentsDidStartNavigationEventParams>) => {
      if (details.isMainFrame && !details.isSameDocument) discard();
    };
    parent.on('closed', discard);
    parent.webContents.on('did-start-navigation', onNavigate);

    win.on('closed', () => {
      dialogs.delete(frameName);
      if (parent.isDestroyed()) return;
      parent.off('closed', discard);
      parent.webContents.off('did-start-navigation', onNavigate);
      // Windows can otherwise bring another app forward instead of the parent.
      if (wasFocused && !isE2EMode) parent.focus();
    });
  });
}

export function registerDialogWindowHandlers(isE2EMode: boolean): void {
  app.on('before-quit', () => { quitting = true; });

  /** Only the window that opened a dialog may control it. */
  const find = (event: Electron.IpcMainInvokeEvent, id: string): DialogWindow | null => {
    const dialog = dialogs.get(id);
    return dialog && !dialog.win.isDestroyed() && dialog.parent.webContents === event.sender ? dialog : null;
  };

  handle(IPC.DIALOG_WINDOW_FIT, (event, id: string, size: DialogWindowSize) => {
    const dialog = find(event, id);
    if (!dialog || !(size.width > 0) || !(size.height > 0)) return;
    const { win, parent } = dialog;
    const { workArea } = screen.getDisplayMatching(parent.getBounds());
    const { width, height } = fitDialogSize(size, workArea);
    win.setContentSize(width, height);

    if (win.isVisible()) {
      // Grew after opening: only move it if it would leave the screen.
      const bounds = win.getBounds();
      const y = Math.max(workArea.y, Math.min(bounds.y, workArea.y + workArea.height - bounds.height));
      if (y !== bounds.y) win.setPosition(bounds.x, y);
      return;
    }

    const { x, y } = centreOver(parent.getBounds(), win.getBounds(), workArea);
    win.setPosition(x, y);
    if (size.resizable) {
      win.setResizable(true);
      win.setMinimumSize(Math.min(640, width), Math.min(420, height));
    }
    if (isE2EMode) {
      // Same as the main window in createWindow(): rendered, but out of the way.
      win.setOpacity(0.01);
      win.setIgnoreMouseEvents(true);
      win.showInactive();
    } else {
      win.show();
    }
  });

  handle(IPC.DIALOG_WINDOW_CLOSE, (event, id: string) => {
    const dialog = find(event, id);
    if (!dialog) return;
    dialog.closeApproved = true;
    dialog.win.close();
  });
}
