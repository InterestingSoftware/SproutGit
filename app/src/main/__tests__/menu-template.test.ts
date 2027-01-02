import { describe, it, expect, vi } from 'vitest';
import type { MenuItemConstructorOptions } from 'electron';
import { buildMenuTemplate, newWorktreeRoute, settingsRoute, workspaceInUrl, workspaceRoute, type MenuActions } from '../menu-template.js';

const HOME = 'file:///app/index.html#/';
const PATH = '/Users/me/My Projects/a&b#1';
const WORKSPACE = `file:///app/index.html#${workspaceRoute(PATH)}`;

function build(args: { recentWorkspaces?: string[]; canCreateWorktree?: boolean } = {}) {
  const actions: MenuActions = {
    openSettings: vi.fn(), newWindow: vi.fn(), newWorktree: vi.fn(), openFolder: vi.fn(),
    openRecent: vi.fn(), cloneRepository: vi.fn(), importRepository: vi.fn(),
  };
  const template = buildMenuTemplate({
    appName: 'SproutGit', isDev: false, canCreateWorktree: false, recentWorkspaces: [], actions, ...args,
  });
  const items = (menu: string) => template.find(m => m.label === menu)!.submenu as MenuItemConstructorOptions[];
  const recent = () => items('File').find(i => i.label === 'Open Recent')!.submenu as MenuItemConstructorOptions[];
  return { actions, items, recent };
}

describe('menu routes', () => {
  it('reads the workspace back from a window URL, including special characters', () => {
    expect(workspaceInUrl(WORKSPACE)).toBe(PATH);
    expect(workspaceInUrl(HOME)).toBeNull();
    expect(workspaceInUrl('')).toBeNull();
  });

  it('opens settings with the current workspace, and not again when already there', () => {
    expect(settingsRoute(WORKSPACE)).toBe(`/settings?workspace=${encodeURIComponent(PATH)}`);
    expect(settingsRoute(HOME)).toBe('/settings');
    expect(settingsRoute('')).toBe('/settings');
    expect(settingsRoute('file:///app/index.html#/settings?workspace=x')).toBeNull();
  });

  it('opens New Worktree only from a workspace', () => {
    expect(newWorktreeRoute(WORKSPACE)).toBe(`${workspaceRoute(PATH)}&dialog=new-worktree`);
    expect(newWorktreeRoute(HOME)).toBeNull();
  });
});

describe('buildMenuTemplate', () => {
  it('puts Settings in the app menu on Cmd+,', () => {
    expect(build().items('SproutGit')).toContainEqual(expect.objectContaining({ label: 'Settings…', accelerator: 'Cmd+,' }));
  });

  it('enables New Worktree only when a workspace is open', () => {
    const enabled = (canCreateWorktree: boolean) =>
      build({ canCreateWorktree }).items('File').find(i => i.label === 'New Worktree…')!.enabled;
    expect(enabled(true)).toBe(true);
    expect(enabled(false)).toBe(false);
  });

  it('lists up to 10 recent projects and opens the one clicked', () => {
    const { actions, recent } = build({ recentWorkspaces: Array.from({ length: 12 }, (_, i) => `/p/repo${i}`) });
    expect(recent()).toHaveLength(10);
    expect(recent()[1]!.label).toBe('repo1');
    (recent()[1]!.click as () => void)();
    expect(actions.openRecent).toHaveBeenCalledWith('/p/repo1');
  });

  it('tells apart recent projects with the same folder name', () => {
    const { recent } = build({ recentWorkspaces: ['/a/app', '/b/app', '/b/site'] });
    expect(recent().map(i => i.label)).toEqual(['app (/a/app)', 'app (/b/app)', 'site']);
  });

  it('shows a placeholder when there are no recent projects', () => {
    expect(build().recent()).toEqual([{ label: 'No Recent Projects', enabled: false }]);
  });
});
