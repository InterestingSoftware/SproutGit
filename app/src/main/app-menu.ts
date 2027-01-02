import { app, BrowserWindow, dialog, Menu } from 'electron';
import type { openConfigDb } from '@sproutgit/database';
import { IPC } from '@sproutgit/types';
import { openDialogOver } from './dialog-windows.js';
import { addRecentWorkspace, listRecentWorkspaces, removeRecentWorkspace } from './ipc/workspace.js';
import { inspectWorkspace } from './ipc/workspace-init.js';
import { log } from './telemetry.js';
import {
  buildMenuTemplate,
  CLONE_ROUTE,
  IMPORT_ROUTE,
  importRoute,
  NEW_WORKTREE_ITEM_ID,
  newWorktreeRoute,
  settingsRoute,
  workspaceInUrl,
  workspaceRoute,
} from './menu-template.js';

// ── macOS application menu ────────────────────────────────────────────────────
// Without an explicit menu, Cmd+C / Cmd+V / Cmd+Z etc. don't work on macOS.

interface AppMenuDeps {
  configDb: ReturnType<typeof openConfigDb>;
  getMainWindow: () => BrowserWindow | null;
  /** Opens a window on `route`, or on the home screen without one. */
  openNewWindow: (route?: string) => void;
}

/** Installs the menu. Returns a function that rebuilds it, for when the recent workspaces change. */
export function installAppMenu({ configDb, getMainWindow, openNewWindow }: AppMenuDeps): () => void {
  /** The window a menu item acts on. macOS keeps the app running without one. */
  function targetWindow(): BrowserWindow | null {
    const focused = BrowserWindow.getFocusedWindow();
    return focused?.getParentWindow() ?? focused ?? getMainWindow();
  }

  function targetUrl(): string {
    return targetWindow()?.webContents.getURL() ?? '';
  }

  function showRoute(route: string): void {
    const win = targetWindow();
    if (!win) {
      openNewWindow(route);
      return;
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.webContents.send(IPC.EVENT_NAVIGATE, route);
  }

  /** Runs a menu action that can fail, showing the failure in a native dialog. */
  function run(action: () => Promise<void>): void {
    action().catch((err: unknown) => {
      log.error('[menu] open failed:', err);
      dialog.showErrorBox('Couldn’t open the folder', err instanceof Error ? err.message : String(err));
    });
  }

  async function openPath(path: string, fromRecents: boolean): Promise<void> {
    const status = await inspectWorkspace(path);
    if (status.isSproutgitProject) {
      addRecentWorkspace(configDb, path);
      refresh();
      showRoute(workspaceRoute(path));
    } else if (fromRecents) {
      removeRecentWorkspace(configDb, path);
      refresh();
      dialog.showErrorBox('Workspace not found', `“${path}” is no longer a valid workspace, so it was removed from your recent projects.`);
    } else if (status.needsImport) {
      showRoute(importRoute(path));
    } else {
      dialog.showErrorBox('Not a SproutGit workspace', `“${path}” is not a SproutGit workspace or a Git repository.`);
    }
  }

  async function openFolder(): Promise<void> {
    const options: Electron.OpenDialogOptions = { title: 'Open SproutGit Workspace', properties: ['openDirectory'] };
    const target = targetWindow();
    const win = target && (openDialogOver(target) ?? target);
    const { filePaths } = await (win ? dialog.showOpenDialog(win, options) : dialog.showOpenDialog(options));
    if (filePaths[0]) await openPath(filePaths[0], false);
  }

  function refresh(): void {
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate({
      appName: app.name,
      isDev: process.env['NODE_ENV'] === 'development',
      canCreateWorktree: workspaceInUrl(targetUrl()) !== null,
      recentWorkspaces: listRecentWorkspaces(configDb).map(w => w.workspacePath).reverse(),
      actions: {
        openSettings: () => {
          const route = settingsRoute(targetUrl());
          if (route) showRoute(route);
          else targetWindow()?.show();
        },
        newWindow: () => openNewWindow(),
        newWorktree: () => {
          const route = newWorktreeRoute(targetUrl());
          if (route) showRoute(route);
        },
        openFolder: () => run(openFolder),
        openRecent: path => run(() => openPath(path, true)),
        cloneRepository: () => showRoute(CLONE_ROUTE),
        importRepository: () => showRoute(IMPORT_ROUTE),
      },
    })));
  }

  // New Worktree only applies while the window in front shows a workspace.
  function updateNewWorktree(): void {
    const item = Menu.getApplicationMenu()?.getMenuItemById(NEW_WORKTREE_ITEM_ID);
    if (item) item.enabled = workspaceInUrl(targetUrl()) !== null;
  }

  app.on('browser-window-focus', updateNewWorktree);
  app.on('browser-window-created', (_e, win) => {
    win.webContents.on('did-navigate-in-page', updateNewWorktree);
    win.webContents.on('did-finish-load', updateNewWorktree);
    // After index.ts has moved `mainWindow` off the closed window.
    win.on('closed', () => setImmediate(updateNewWorktree));
  });

  refresh();
  return refresh;
}
