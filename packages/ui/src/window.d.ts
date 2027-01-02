/**
 * Declare the Electron preload bridge API on window.
 * This allows UI components to access window.api without type errors.
 */

import type { DialogWindowSize } from '@sproutgit/types';

declare global {
  interface Window {
    api: {
      windowIsMaximized: () => Promise<boolean>;
      onWindowMaximized: (cb: () => void) => () => void;
      onWindowUnmaximized: (cb: () => void) => () => void;
      windowMinimize: () => Promise<void>;
      windowMaximize: () => Promise<void>;
      windowUnmaximize: () => Promise<void>;
      windowClose: () => Promise<void>;
      fitDialogWindow: (id: string, size: DialogWindowSize) => Promise<void>;
      closeDialogWindow: (id: string) => Promise<void>;
      onDialogWindowCloseRequested: (cb: (id: string) => void) => () => void;
      [key: string]: any;
    };
  }
}

export {};
