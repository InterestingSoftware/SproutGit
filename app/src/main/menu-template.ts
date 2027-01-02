import type { MenuItemConstructorOptions } from 'electron';

// The macOS menu's contents and the routes it opens. No Electron runtime
// imports, so it can be unit tested; app-menu.ts connects it to the app.

export const NEW_WORKTREE_ITEM_ID = 'new-worktree';
const MAX_RECENTS = 10;

// ── Routes ────────────────────────────────────────────────────────────────────

export const CLONE_ROUTE = '/?dialog=clone';
export const IMPORT_ROUTE = '/?dialog=import';

export function workspaceRoute(workspacePath: string): string {
  return `/workspace?path=${encodeURIComponent(workspacePath)}`;
}

export function importRoute(repoPath: string): string {
  return `/?importPath=${encodeURIComponent(repoPath)}`;
}

/** The renderer uses hash routing, so a window's route is its URL's fragment. */
function parseWindowUrl(url: string): URL | null {
  const hash = url.indexOf('#');
  return hash === -1 ? null : new URL(url.slice(hash + 1), 'app://window');
}

/** The workspace a window is showing, or null when it isn't on the workspace view. */
export function workspaceInUrl(url: string): string | null {
  const route = parseWindowUrl(url);
  return route?.pathname === '/workspace' ? route.searchParams.get('path') || null : null;
}

export function newWorktreeRoute(url: string): string | null {
  const workspacePath = workspaceInUrl(url);
  return workspacePath ? `${workspaceRoute(workspacePath)}&dialog=new-worktree` : null;
}

/** Settings remembers the workspace it was opened from. Null when the window already shows it. */
export function settingsRoute(url: string): string | null {
  if (parseWindowUrl(url)?.pathname === '/settings') return null;
  const workspacePath = workspaceInUrl(url);
  return workspacePath ? `/settings?workspace=${encodeURIComponent(workspacePath)}` : '/settings';
}

// ── Template ──────────────────────────────────────────────────────────────────

export interface MenuActions {
  openSettings: () => void;
  newWindow: () => void;
  newWorktree: () => void;
  openFolder: () => void;
  openRecent: (workspacePath: string) => void;
  cloneRepository: () => void;
  importRepository: () => void;
}

/** Folder names, with the full path added where two workspaces share a name. */
function recentLabels(paths: string[]): string[] {
  const names = paths.map(p => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p);
  return names.map((name, i) => names.filter(n => n === name).length > 1 ? `${name} (${paths[i]})` : name);
}

export function buildMenuTemplate(args: {
  appName: string;
  isDev: boolean;
  canCreateWorktree: boolean;
  /** Most recent first. */
  recentWorkspaces: string[];
  actions: MenuActions;
}): MenuItemConstructorOptions[] {
  const { actions } = args;
  const recents = args.recentWorkspaces.slice(0, MAX_RECENTS);
  const labels = recentLabels(recents);

  return [
    {
      label: args.appName,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { label: 'Settings…', accelerator: 'Cmd+,', click: actions.openSettings },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    },
    {
      label: 'File',
      submenu: [
        { label: 'New Window', accelerator: 'Cmd+N', click: actions.newWindow },
        {
          id: NEW_WORKTREE_ITEM_ID,
          label: 'New Worktree…',
          accelerator: 'Shift+Cmd+N',
          enabled: args.canCreateWorktree,
          click: actions.newWorktree,
        },
        { type: 'separator' },
        { label: 'Open Folder…', accelerator: 'Cmd+O', click: actions.openFolder },
        {
          label: 'Open Recent',
          submenu: recents.length > 0
            ? recents.map((path, i) => ({ label: labels[i]!, click: () => actions.openRecent(path) }))
            : [{ label: 'No Recent Projects', enabled: false }],
        },
        { type: 'separator' },
        { label: 'Clone Repository…', click: actions.cloneRepository },
        { label: 'Import Git Repository…', click: actions.importRepository },
        { type: 'separator' },
        // Shift, as in other apps with tabs: a plain Cmd+W pressed to close a
        // file tab would close the window and lose unsaved edits.
        { role: 'close', label: 'Close Window', accelerator: 'Shift+Cmd+W' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'pasteAndMatchStyle' },
        { role: 'delete' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        ...(args.isDev ? [{ role: 'toggleDevTools' as const }] : []),
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        { type: 'separator' },
        { role: 'front' },
        { role: 'window' },
      ],
    },
  ];
}
