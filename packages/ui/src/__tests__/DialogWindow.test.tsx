import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { Autocomplete } from '../components/Autocomplete.js';
import { DialogWindow } from '../components/DialogWindow.js';

// An iframe stands in for the separate window: it has its own document too.
let frame: HTMLIFrameElement;
let id = '';
let requestClose: (id: string) => void = () => undefined;
const api = {
  fitDialogWindow: vi.fn(() => Promise.resolve()),
  closeDialogWindow: vi.fn(() => Promise.resolve()),
  onDialogWindowCloseRequested: (cb: (id: string) => void) => { requestClose = cb; return () => undefined; },
};
const inDialog = (selector: string) => frame.contentDocument!.querySelector(selector);

beforeEach(() => {
  vi.clearAllMocks();
  frame = document.body.appendChild(document.createElement('iframe'));
  vi.stubGlobal('ResizeObserver', class { observe() { /* no layout in jsdom */ } disconnect() { /* no layout in jsdom */ } });
  (window as unknown as { api: unknown }).api = api;
  vi.spyOn(window, 'open').mockImplementation((_url, name) => { id = name ?? ''; return frame.contentWindow; });
});

afterEach(() => {
  cleanup();
  frame.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('DialogWindow', () => {
  it('renders in the other window, shows it at its size and closes it when unmounted', async () => {
    const style = document.head.appendChild(document.createElement('style'));
    style.textContent = '.a{color:red}';
    const { unmount } = render(<DialogWindow title="Import" width={500} height={300} onClose={vi.fn()}><p>Hello</p></DialogWindow>);

    expect(document.body.textContent).not.toContain('Hello');
    expect(inDialog('p')?.textContent).toBe('Hello');
    expect(frame.contentDocument!.title).toBe('Import');
    await waitFor(() => expect(api.fitDialogWindow).toHaveBeenCalledWith(id, { width: 500, height: 300, resizable: true }));

    expect(frame.contentDocument!.head.textContent).toContain('color:red');
    style.textContent = '.a{color:blue}';
    await waitFor(() => expect(frame.contentDocument!.head.textContent).toContain('color:blue'));

    unmount();
    expect(api.closeDialogWindow).toHaveBeenCalledWith(id);
    style.remove();
  });

  it('asks to close on Escape and when the window is closed, but only for its own window', () => {
    const onClose = vi.fn();
    render(<DialogWindow title="Import" width={500} onClose={onClose}><input /></DialogWindow>);

    fireEvent.keyDown(inDialog('input')!, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
    requestClose('sg-dialog-another');
    expect(onClose).toHaveBeenCalledTimes(1);
    requestClose(id);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('closes an open dropdown, not the dialog, on Escape or a click elsewhere', () => {
    const onClose = vi.fn();
    render(
      <DialogWindow title="New" width={500} onClose={onClose}>
        <h2>New</h2>
        <Autocomplete options={[{ label: 'main', value: 'main' }]} onChange={vi.fn()} />
      </DialogWindow>
    );

    fireEvent.click(inDialog('button')!);
    fireEvent.keyDown(inDialog('input')!, { key: 'Escape' });
    expect(inDialog('[role="listbox"]')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.click(inDialog('button')!);
    expect(inDialog('[role="listbox"]')).not.toBeNull();
    fireEvent.mouseDown(inDialog('h2')!);
    expect(inDialog('[role="listbox"]')).toBeNull();
  });

  it('shows the dialog in the page when no window can be opened', () => {
    vi.mocked(window.open).mockReturnValue(null);
    render(<DialogWindow title="Import" width={500} onClose={vi.fn()}><p>Hello</p></DialogWindow>);
    expect(document.body.textContent).toContain('Hello');
  });
});
