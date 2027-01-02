/** Starts the frame name of every window opened for a dialog, so the main process can tell them from any other `window.open()`. */
export const DIALOG_WINDOW_PREFIX = 'sg-dialog-';

export type DialogWindowSize = {
  width: number;
  height: number;
  /** Lets the user resize the window. Takes effect when it is first shown. */
  resizable?: boolean;
};
