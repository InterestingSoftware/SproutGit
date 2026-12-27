import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { render, screen, cleanup, fireEvent, act } from '@testing-library/react';
import type { HookProgressEvent } from '@sproutgit/types';

// The hooks modal shares the trigger labels but also pulls in Monaco, which jsdom can't load.
vi.mock('../components/MonacoEditor.js', () => ({ MonacoEditor: () => null }));

import { HookProgressOverlay } from '../components/HookProgressOverlay.js';

let emit: (event: HookProgressEvent) => void;
const unsubscribe = vi.fn();
const subscribe = (callback: (event: HookProgressEvent) => void) => {
  emit = callback;
  return unsubscribe;
};

function send(overrides: Partial<HookProgressEvent>) {
  act(() => emit({
    runId: 'run-1',
    worktreePath: '/ws/worktrees/feature-a',
    trigger: 'after_worktree_create',
    hookId: 'local:Install',
    hookName: 'Install',
    keepOpenOnCompletion: false,
    phase: 'start',
    status: 'running',
    stdoutSnippet: null,
    stderrSnippet: null,
    errorMessage: null,
    ...overrides,
  }));
}
const advance = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
const overlay = () => screen.queryByTestId('hook-progress-overlay');
const states = () => screen.queryAllByTestId('hook-progress-row').map(r => r.dataset['state']);

beforeEach(() => { vi.useFakeTimers(); render(<HookProgressOverlay subscribe={subscribe} />); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('HookProgressOverlay', () => {
  it('shows a running hook with its trigger, worktree and elapsed time', () => {
    expect(overlay()).toBeNull();
    send({});
    advance(65_000);
    expect(screen.getByText('Running hook')).toBeTruthy();
    expect(screen.getByText('After worktree create · feature-a')).toBeTruthy();
    expect(screen.getByText('1m 5s')).toBeTruthy();
  });

  it.each([
    ['C:\\ws\\.sproutgit\\worktrees\\feature\\login', 'feature/login'],
    ['/elsewhere/external-tree', 'external-tree'],
  ])('names the worktree at %s', (worktreePath, name) => {
    send({ worktreePath });
    expect(screen.getByText(`After worktree create · ${name}`)).toBeTruthy();
  });

  it('keeps finished hooks until the last one is done, then clears them', () => {
    send({});
    send({ phase: 'end', status: 'success' });
    send({ runId: 'run-2', hookName: 'Build' });
    advance(10_000);
    expect(states()).toEqual(['success', 'running']);
    send({ runId: 'run-2', hookName: 'Build', phase: 'end', status: 'success' });
    advance(3_000);
    expect(states()).toEqual(['success', 'success']);
    advance(1_500);
    expect(overlay()).toBeNull();
  });

  it.each(['error', 'timed_out'] as const)('keeps a hook that ended with %s until dismissed', status => {
    send({});
    send({ phase: 'end', status, errorMessage: 'It broke' });
    advance(60_000);
    expect(screen.getByRole('alert').textContent).toBe('It broke');
    fireEvent.click(screen.getByTestId('btn-dismiss-hook-progress'));
    expect(overlay()).toBeNull();
  });

  it('tracks the same hook running in two worktrees separately', () => {
    send({});
    send({ runId: 'run-2', worktreePath: '/ws/worktrees/feature-b' });
    send({ phase: 'end', status: 'success' });
    expect(states()).toEqual(['success', 'running']);
  });

  it('stays hidden after dismissing a running hook, unless that hook fails', () => {
    send({});
    send({ runId: 'run-2' });
    fireEvent.click(screen.getByTestId('btn-dismiss-hook-progress'));
    send({ phase: 'end', status: 'success' });
    expect(overlay()).toBeNull();
    send({ runId: 'run-2', phase: 'end', status: 'error', errorMessage: 'Exited with code 1' });
    expect(states()).toEqual(['failed']);
  });

  it('does not wait on a hook whose terminal stays open, but reports it failing to launch', () => {
    send({ keepOpenOnCompletion: true });
    expect(states()).toEqual(['detached']);
    advance(4_500);
    expect(overlay()).toBeNull();
    send({ keepOpenOnCompletion: true, phase: 'end', status: 'error', errorMessage: 'Failed to launch shell' });
    expect(states()).toEqual(['failed']);
  });

  it('drops a hook whose terminal the user closed', () => {
    send({});
    send({ phase: 'end', status: 'closed' });
    expect(overlay()).toBeNull();
  });
});
