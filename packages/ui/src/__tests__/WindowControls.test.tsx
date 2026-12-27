import { it, expect, afterEach, vi } from 'vitest';
import { render, screen, cleanup, act } from '@testing-library/react';
import { WindowControls } from '../components/WindowControls.js';

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('switches between Maximize and Restore as the window state changes', async () => {
  let maximized = () => undefined as void;
  let unmaximized = () => undefined as void;
  vi.stubGlobal('navigator', { userAgent: 'Windows' });
  vi.stubGlobal('api', {
    windowIsMaximized: () => Promise.resolve(true),
    onWindowMaximized: (cb: () => void) => { maximized = cb; return () => undefined; },
    onWindowUnmaximized: (cb: () => void) => { unmaximized = cb; return () => undefined; },
  });

  render(<WindowControls side="right" />);
  expect(await screen.findByTitle('Restore')).toBeTruthy();
  act(() => unmaximized());
  expect(screen.getByTitle('Maximize')).toBeTruthy();
  act(() => maximized());
  expect(screen.getByTitle('Restore')).toBeTruthy();
});
