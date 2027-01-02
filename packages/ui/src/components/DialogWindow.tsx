import { useEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { DIALOG_WINDOW_PREFIX } from '@sproutgit/types';

type Props = {
  /** Title bar text. macOS attaches the dialog to its window without a title bar, so don't rely on it alone. */
  title: string;
  width: number;
  /** Fixes the height and makes the window resizable. Without it the window follows its content. */
  height?: number;
  /** The user asked to close the dialog. It stays open until the caller stops rendering it. */
  onClose: () => void;
  closeOnEscape?: boolean;
  children: ReactNode;
  'data-testid'?: string;
};

/** Copies the app's styles into `target`, now and whenever they change (Monaco adds its theme at runtime). */
function mirrorStyles(target: Document): { loaded: Promise<unknown>; stop: () => void } {
  const copies = new Map<Element, HTMLElement>();
  const loads: Promise<unknown>[] = [];

  function sync() {
    const sources = new Set(document.head.querySelectorAll<HTMLElement>('style, link[rel="stylesheet"]'));
    for (const [source, copy] of copies) {
      if (!sources.has(source as HTMLElement)) { copy.remove(); copies.delete(source); }
    }
    for (const source of sources) {
      const existing = copies.get(source);
      if (existing) {
        if (existing.textContent !== source.textContent) existing.textContent = source.textContent;
        continue;
      }
      const copy = target.importNode(source, true);
      if (source instanceof HTMLLinkElement) {
        (copy as HTMLLinkElement).href = source.href;
        loads.push(new Promise(resolve => {
          copy.addEventListener('load', resolve, { once: true });
          copy.addEventListener('error', resolve, { once: true });
        }));
      }
      copies.set(source, copy);
      target.head.appendChild(copy);
    }
  }

  sync();
  const observer = new MutationObserver(sync);
  observer.observe(document.head, { childList: true, subtree: true, characterData: true });
  return { loaded: Promise.all(loads), stop: () => observer.disconnect() };
}

/**
 * A modal dialog in its own window, so a small app window can't cut it off.
 * The content is a portal: state, context and callbacks work as if it were
 * inline. Inside it, `document` and `window` still mean the app window, so use
 * `element.ownerDocument` for listeners.
 */
export function DialogWindow({ title, width, height, onClose, closeOnEscape = true, children, 'data-testid': testId }: Props) {
  const [host, setHost] = useState<HTMLElement | null>(null);
  // No window could be opened (jsdom has none), so show the dialog in the page.
  const [inline, setInline] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const idRef = useRef('');
  const docRef = useRef<Document | null>(null);
  const stylesLoadedRef = useRef<Promise<unknown>>(Promise.resolve());
  const latest = useRef({ onClose, closeOnEscape });

  useEffect(() => { latest.current = { onClose, closeOnEscape }; });

  useEffect(() => {
    const id = `${DIALOG_WINDOW_PREFIX}${crypto.randomUUID()}`;
    const child = window.open('about:blank', id);
    if (!child) { setInline(true); return; }

    const doc = child.document;
    doc.documentElement.lang = document.documentElement.lang;
    doc.body.className = document.body.className;
    const styles = mirrorStyles(doc);
    const root = doc.createElement('div');
    root.className = 'h-full overflow-auto bg-(--sg-surface) text-(--sg-text)';
    doc.body.appendChild(root);

    const requestClose = () => latest.current.onClose();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !e.defaultPrevented && latest.current.closeOnEscape) requestClose();
    };
    child.addEventListener('keydown', onKeyDown);
    // Reloading the window (View > Reload) empties it.
    child.addEventListener('pagehide', requestClose);
    const offCloseRequested = window.api.onDialogWindowCloseRequested(closing => { if (closing === id) requestClose(); });

    idRef.current = id;
    docRef.current = doc;
    stylesLoadedRef.current = styles.loaded;
    setHost(root);

    return () => {
      styles.stop();
      offCloseRequested();
      child.removeEventListener('keydown', onKeyDown);
      child.removeEventListener('pagehide', requestClose);
      setHost(null);
      void window.api.closeDialogWindow(id).catch(() => undefined);
    };
  }, []);

  useEffect(() => { if (host && docRef.current) docRef.current.title = title; }, [host, title]);

  // Show the window once it can be measured, then keep it as tall as its content.
  useEffect(() => {
    const content = contentRef.current;
    if (!host || !content) return;
    const id = idRef.current;
    let stopped = false;
    let lastHeight = 0;
    const fit = () => {
      // Unlike its own height, scrollHeight counts an open dropdown.
      const next = height ?? content.scrollHeight;
      if (stopped || next === lastHeight) return;
      lastHeight = next;
      void window.api.fitDialogWindow(id, { width, height: next, resizable: height !== undefined }).catch(() => undefined);
    };
    // The dialog's own observer: the app window's only reports when that window repaints.
    const view = host.ownerDocument.defaultView as (Window & typeof globalThis) | null;
    const resizes = new (view ?? window).ResizeObserver(fit);
    const changes = new MutationObserver(fit);
    void stylesLoadedRef.current.then(() => {
      // Measuring starts the fonts loading. They change how text wraps, so wait briefly for them.
      void content.scrollHeight;
      return Promise.race([host.ownerDocument.fonts?.ready, new Promise(resolve => { setTimeout(resolve, 300); })]);
    }).then(() => {
      if (stopped) return;
      fit();
      if (height !== undefined) return;
      resizes.observe(content);
      changes.observe(content, { childList: true, subtree: true });
    });
    return () => { stopped = true; resizes.disconnect(); changes.disconnect(); };
  }, [host, width, height]);

  const content = (
    <div
      ref={contentRef}
      role="dialog"
      aria-modal
      aria-label={title}
      data-testid={testId}
      className={height === undefined ? 'relative' : 'relative h-full'}
    >
      {children}
    </div>
  );

  if (host) return createPortal(content, host);
  if (!inline) return null;
  return (
    <div className="fixed inset-0 z-200 overflow-auto bg-black/45 p-6">
      <div className="mx-auto max-w-full rounded-xl border border-(--sg-border) bg-(--sg-surface)" style={{ width, height }}>{content}</div>
    </div>
  );
}
