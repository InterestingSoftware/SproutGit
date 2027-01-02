import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ BrowserWindow: {}, app: {}, nativeTheme: {}, screen: {}, shell: {}, ipcMain: {} }));
vi.mock('../telemetry.js', () => ({ log: { error: vi.fn() } }));

import { centreOver, fitDialogSize } from '../dialog-windows.js';

const screenArea = { x: 0, y: 25, width: 1280, height: 775 };

describe('fitDialogSize', () => {
  it('uses the size the dialog asked for, in whole pixels', () => {
    expect(fitDialogSize({ width: 500, height: 556.4 }, screenArea)).toEqual({ width: 500, height: 557 });
  });

  it('never makes a dialog larger than the screen', () => {
    expect(fitDialogSize({ width: 2000, height: 2000 }, screenArea)).toEqual({ width: 1240, height: 735 });
  });
});

describe('centreOver', () => {
  it('centres over the parent, even when the dialog is taller than it', () => {
    expect(centreOver({ x: 200, y: 200, width: 800, height: 400 }, { width: 500, height: 500 }, screenArea)).toEqual({ x: 350, y: 150 });
  });

  it('stays on the screen when the parent is near an edge', () => {
    expect(centreOver({ x: -300, y: 600, width: 800, height: 500 }, { width: 900, height: 500 }, screenArea)).toEqual({ x: 0, y: 300 });
  });
});
