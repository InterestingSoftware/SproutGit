// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeEach, beforeAll } from 'vitest';
import { act, render, screen, cleanup, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatConfigOption, ChatSessionEvent, ChatSessionExitEvent, ChatStreamEvent, ChatToolUse } from '@sproutgit/types';

const { chatStartMock, chatSendMock, chatCancelMock, chatStopMock, chatRespondPermissionMock, chatSetConfigOptionMock, onChatStreamMock, onChatExitMock } = vi.hoisted(() => ({
  chatStartMock: vi.fn(),
  chatSendMock: vi.fn(),
  chatCancelMock: vi.fn(),
  chatStopMock: vi.fn(),
  chatRespondPermissionMock: vi.fn(),
  chatSetConfigOptionMock: vi.fn(),
  onChatStreamMock: vi.fn(),
  onChatExitMock: vi.fn(),
}));

vi.mock('../../api.js', () => ({
  api: {
    chatStart: (...args: unknown[]) => chatStartMock(...args),
    chatSend: (...args: unknown[]) => chatSendMock(...args),
    chatCancel: (...args: unknown[]) => chatCancelMock(...args),
    chatStop: (...args: unknown[]) => chatStopMock(...args),
    chatRespondPermission: (...args: unknown[]) => chatRespondPermissionMock(...args),
    chatSetConfigOption: (...args: unknown[]) => chatSetConfigOptionMock(...args),
    onChatStream: (...args: unknown[]) => onChatStreamMock(...args),
    onChatExit: (...args: unknown[]) => onChatExitMock(...args),
  },
}));

import { ContextMenuProvider } from '@sproutgit/ui';
import { ChatPanel as ChatPanelUnderTest } from '../ChatPanel.js';
import { closeChat, resetChatStoreForTests, sendChatMessage, setChatAgent } from '../../stores/chat-store.js';

const CLAUDE = { id: 'claude', name: 'Claude Code' };
const WORK = { id: 'work', name: 'Claude (work)' };

function ChatPanel({ worktreePath, agents = [CLAUDE] }: { worktreePath: string; agents?: { id: string; name: string }[] }) {
  return <ContextMenuProvider><ChatPanelUnderTest worktreePath={worktreePath} agents={agents} /></ContextMenuProvider>;
}

afterEach(() => {
  cleanup();
  resetChatStoreForTests();
});

// jsdom doesn't implement Element.scrollTo — ChatPanel calls it to autoscroll
// the transcript on new messages.
beforeAll(() => {
  window.HTMLElement.prototype.scrollTo = () => undefined;
});

/** Captures the callback ChatPanel registers so a test can push a stream event into it, like the real IPC bridge would. */
function captureStreamCallback(): (payload: ChatSessionEvent) => void {
  const call = onChatStreamMock.mock.calls.at(-1);
  if (!call) throw new Error('onChatStream was not registered');
  return call[0] as (payload: ChatSessionEvent) => void;
}

function captureExitCallback(): (payload: ChatSessionExitEvent) => void {
  const call = onChatExitMock.mock.calls.at(-1);
  if (!call) throw new Error('onChatExit was not registered');
  return call[0] as (payload: ChatSessionExitEvent) => void;
}

/** Drains the microtask queue so a resolved promise's .then() chain (e.g. chatStart()'s) has run. */
function flushPromises(): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, 0));
}

describe('ChatPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onChatStreamMock.mockReturnValue(() => undefined);
    onChatExitMock.mockReturnValue(() => undefined);
    chatStopMock.mockResolvedValue(undefined);
    chatCancelMock.mockResolvedValue(undefined);
    chatSendMock.mockResolvedValue(undefined);
    chatRespondPermissionMock.mockResolvedValue(undefined);
  });

  it('shows the empty state and a disabled Send button before any message is sent', () => {
    render(<ChatPanel worktreePath="/ws/wt" />);
    expect(screen.getByText(/Chat with Claude Code/)).toBeTruthy();
    expect((screen.getByTestId('btn-chat-send') as HTMLButtonElement).disabled).toBe(true);
  });

  it('sending a prompt calls chatStart with the worktreePath and prompt, and renders a user bubble', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'Fix the bug');
    await user.click(screen.getByTestId('btn-chat-send'));

    expect(chatStartMock).toHaveBeenCalledWith({ worktreePath: '/ws/wt', initialPrompt: 'Fix the bug', agentId: 'claude' });
    const userBubbles = screen.getAllByTestId('chat-message').filter(el => el.getAttribute('data-role') === 'user');
    expect(userBubbles).toHaveLength(1);
    expect(screen.getByText('Fix the bug')).toBeTruthy();
  });

  it('a second message on the same session calls chatSend (not chatStart again) with the existing session id', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'first');
    await user.click(screen.getByTestId('btn-chat-send'));
    await waitFor(() => expect(chatStartMock).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(onChatStreamMock).toHaveBeenCalled());

    // A turn completes via a 'result' stream event while the underlying ACP
    // session/process stays alive — the process only exits when the whole
    // chat session ends, not after each turn (see the exit test below).
    const streamCb = captureStreamCallback();
    streamCb({ sessionId: 'session-1', event: { type: 'result', success: true, summary: '' } });
    await waitFor(() => expect((screen.getByTestId('btn-chat-send') as HTMLButtonElement).disabled).toBe(true));

    await user.type(screen.getByTestId('input-chat-prompt'), 'second');
    await user.click(screen.getByTestId('btn-chat-send'));

    expect(chatSendMock).toHaveBeenCalledWith({ sessionId: 'session-1', prompt: 'second' });
    expect(chatStartMock).toHaveBeenCalledTimes(1);
  });

  it('a message sent after the session process exits starts a new session rather than reusing the dead one', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'first');
    await user.click(screen.getByTestId('btn-chat-send'));
    await waitFor(() => expect(chatStartMock).toHaveBeenCalledTimes(1));

    // flushPromises() drains the microtask queue so chatStart()'s promise
    // resolution (which sets sessionIdRef.current) has run before the exit
    // handler's sessionId-match guard checks it.
    await flushPromises();
    const exitCb = captureExitCallback();
    exitCb({ sessionId: 'session-1', exitCode: 1 });
    await waitFor(() => expect((screen.getByTestId('btn-chat-send') as HTMLButtonElement).disabled).toBe(true));

    chatStartMock.mockResolvedValue({ sessionId: 'session-2', configOptions: [] });
    await user.type(screen.getByTestId('input-chat-prompt'), 'second');
    await user.click(screen.getByTestId('btn-chat-send'));

    expect(chatStartMock).toHaveBeenCalledTimes(2);
    expect(chatSendMock).not.toHaveBeenCalled();
  });

  it('renders streamed assistant_text_delta events appended into the same message bubble', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));
    await waitFor(() => expect(onChatStreamMock).toHaveBeenCalled());

    const streamCb = captureStreamCallback();
    streamCb({ sessionId: 'session-1', event: { type: 'assistant_message_start', messageId: 'assistant-0' } });
    streamCb({ sessionId: 'session-1', event: { type: 'assistant_text_delta', messageId: 'assistant-0', text: 'Hello ' } });
    streamCb({ sessionId: 'session-1', event: { type: 'assistant_text_delta', messageId: 'assistant-0', text: 'world' } });
    streamCb({ sessionId: 'session-1', event: { type: 'assistant_message_end', messageId: 'assistant-0' } });

    await waitFor(() => expect(screen.getByText('Hello world')).toBeTruthy());
  });

  it('ignores stream events for a stale/mismatched session id', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));
    await waitFor(() => expect(onChatStreamMock).toHaveBeenCalled());

    const streamCb = captureStreamCallback();
    streamCb({ sessionId: 'some-other-session', event: { type: 'assistant_message_start', messageId: 'assistant-0' } });
    streamCb({ sessionId: 'some-other-session', event: { type: 'assistant_text_delta', messageId: 'assistant-0', text: 'should not appear' } });

    expect(screen.queryByText('should not appear')).toBeNull();
  });

  /** Sends a first message and returns a function that pushes stream events into the open session. */
  async function startChat(user: ReturnType<typeof userEvent.setup>, configOptions: ChatConfigOption[] = []) {
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions });
    render(<ChatPanel worktreePath="/ws/wt" />);
    await user.type(screen.getByTestId('input-chat-prompt'), 'go');
    await user.click(screen.getByTestId('btn-chat-send'));
    await flushPromises();
    const streamCb = captureStreamCallback();
    return (...events: ChatStreamEvent[]) => act(() => { for (const event of events) streamCb({ sessionId: 'session-1', event }); });
  }

  const messageStart: ChatStreamEvent = { type: 'assistant_message_start', messageId: 'assistant-0' };
  const command = (id: string, text: string, changes: Partial<ChatToolUse> = {}): ChatStreamEvent => ({
    type: 'tool_use',
    messageId: 'assistant-0',
    toolUse: { id, title: text, status: 'completed', command: text, ...changes },
  });

  it('shows a command as one line and its output only once opened', async () => {
    const user = userEvent.setup();
    const push = await startChat(user);
    push(
      messageStart,
      { type: 'tool_use', messageId: 'assistant-0', toolUse: { id: 'tool-1', title: 'Terminal', status: 'running', input: {} } },
      { type: 'tool_update', messageId: 'assistant-0', toolUseId: 'tool-1', changes: { title: 'npm install', command: 'npm install' } },
    );
    const row = screen.getByTestId('chat-tool-use');
    expect(row.textContent).toContain('npm install');
    expect(row.getAttribute('data-status')).toBe('running');

    push({ type: 'tool_update', messageId: 'assistant-0', toolUseId: 'tool-1', changes: { status: 'completed', output: 'line one\nline two' } });
    expect(screen.queryByTestId('chat-tool-output')).toBeNull();

    await user.click(within(row).getByRole('button'));
    expect(screen.getByTestId('chat-tool-output').textContent).toBe('line one\nline two');
  });

  it('folds a run of tools into a summary once the agent moves on, keeping failures visible', async () => {
    const user = userEvent.setup();
    const push = await startChat(user);
    push(messageStart, command('a', 'npm test', { status: 'failed' }), command('b', 'npm run build'));
    expect(screen.getAllByTestId('chat-tool-use')).toHaveLength(2);

    push({ type: 'assistant_text_delta', messageId: 'assistant-0', text: 'Next.' });
    expect(screen.queryByTestId('chat-tool-use')).toBeNull();
    const group = screen.getByTestId('chat-tool-group');
    expect(group.textContent).toBe('Ran 2 commands1 failed');

    await user.click(group);
    expect(screen.getAllByTestId('chat-tool-use')).toHaveLength(2);
  });

  it('lists only the latest tools of a long run while the agent is working', async () => {
    const push = await startChat(userEvent.setup());
    push(messageStart, ...[1, 2, 3, 4, 5, 6].map(n => command(`t${n}`, `step ${n}`)));
    expect(screen.getAllByTestId('chat-tool-use').map(el => el.textContent?.slice(0, 6))).toEqual(['step 4', 'step 5', 'step 6']);
    expect(screen.getByTestId('chat-tool-group').textContent).toBe('Ran 3 commands');
  });

  it('Stop cancels the turn but keeps the session for the next message', async () => {
    const user = userEvent.setup();
    const push = await startChat(user);
    push(messageStart, command('a', 'sleep 100', { status: 'running' }));

    await user.click(screen.getByTestId('btn-chat-stop'));
    expect(chatCancelMock).toHaveBeenCalledWith('session-1');
    expect((screen.getByTestId('btn-chat-stop') as HTMLButtonElement).disabled).toBe(true);

    push(
      { type: 'tool_update', messageId: 'assistant-0', toolUseId: 'a', changes: { status: 'failed' } },
      { type: 'result', success: true, summary: '', cancelled: true },
    );
    expect(screen.getByTestId('chat-note').textContent).toMatch(/^You stopped the agent after/);
    expect(screen.getByTestId('chat-tool-use').getAttribute('data-status')).toBe('stopped');
    expect(screen.queryByTestId('chat-error')).toBeNull();

    await user.type(screen.getByTestId('input-chat-prompt'), 'carry on');
    await user.click(screen.getByTestId('btn-chat-send'));
    expect(chatSendMock).toHaveBeenCalledWith({ sessionId: 'session-1', prompt: 'carry on' });
    expect(chatStopMock).not.toHaveBeenCalled();
  });

  it('Stop while the agent is still starting shuts the session down when it arrives', async () => {
    const user = userEvent.setup();
    let resolveStart: (value: unknown) => void = () => undefined;
    chatStartMock.mockReturnValue(new Promise(resolve => { resolveStart = resolve; }));
    render(<ChatPanel worktreePath="/ws/wt" />);
    await user.type(screen.getByTestId('input-chat-prompt'), 'go');
    await user.click(screen.getByTestId('btn-chat-send'));

    await user.click(screen.getByTestId('btn-chat-stop'));
    expect(screen.getByTestId('btn-chat-send')).toBeTruthy();
    expect(chatCancelMock).not.toHaveBeenCalled();

    resolveStart({ sessionId: 'session-late', configOptions: [] });
    await waitFor(() => expect(chatStopMock).toHaveBeenCalledWith('session-late'));
  });

  it('says so when the agent had to be closed because it ignored Stop', async () => {
    const user = userEvent.setup();
    await startChat(user);
    await user.click(screen.getByTestId('btn-chat-stop'));
    act(() => captureExitCallback()({ sessionId: 'session-1', exitCode: -1 }));
    expect(screen.getByTestId('chat-note').textContent).toContain('starts a new conversation');
    expect(screen.getByTestId('btn-chat-send')).toBeTruthy();
  });

  it('lets the next message be typed while the agent works, without sending it', async () => {
    const user = userEvent.setup();
    const push = await startChat(user);
    await user.type(screen.getByTestId('input-chat-prompt'), 'and then this{Enter}');
    expect(chatSendMock).not.toHaveBeenCalled();
    push({ type: 'result', success: true, summary: '' });
    expect((screen.getByTestId('input-chat-prompt') as HTMLTextAreaElement).value).toBe('and then this');
  });

  it('asks about parallel permission requests one after the other', async () => {
    const user = userEvent.setup();
    const push = await startChat(user);
    const ask = (id: string): ChatStreamEvent => ({
      type: 'permission_request',
      requestId: id,
      toolUse: { id, title: id, status: 'running', command: `run ${id}` },
      options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    push(ask('one'), ask('two'));
    expect(screen.getByTestId('chat-permission-request').textContent).toContain('run one');
    await user.click(screen.getByTestId('btn-chat-permission-option'));
    expect(screen.getByTestId('chat-permission-request').textContent).toContain('run two');
    await user.click(screen.getByTestId('btn-chat-permission-option'));
    expect(chatRespondPermissionMock.mock.calls.map(([a]) => (a as { requestId: string }).requestId)).toEqual(['one', 'two']);
  });

  it('shows what a permission request is about when the request itself only has the tool id', async () => {
    const push = await startChat(userEvent.setup());
    push(messageStart, command('a', 'rm -rf dist', { status: 'running' }), {
      type: 'permission_request',
      requestId: 'req-1',
      toolUse: { id: 'a', title: 'a', status: 'running' },
      options: [{ id: 'allow', name: 'Allow', kind: 'allow_once' }],
    });
    expect(screen.getByTestId('chat-permission-request').textContent).toContain('rm -rf dist');
  });

  it('puts the permission mode in its own menu and shows changed settings on the model button', async () => {
    const user = userEvent.setup();
    const onOff = [{ id: 'off', name: 'Off' }, { id: 'on', name: 'On' }];
    const options: ChatConfigOption[] = [
      { id: 'model', name: 'Model', category: 'model', kind: 'select', currentValue: 'default', values: [{ id: 'default', name: 'Default (recommended)' }] },
      { id: 'fast', name: 'Fast mode', kind: 'select', currentValue: 'off', values: onOff },
      { id: 'mode', name: 'Mode', category: 'mode', kind: 'select', currentValue: 'auto', values: [{ id: 'auto', name: 'Auto' }, { id: 'plan', name: 'Plan' }] },
    ];
    chatSetConfigOptionMock.mockResolvedValue(options.map(o => (o.id === 'fast' ? { ...o, currentValue: 'on' } : o)));
    await startChat(user, options);

    await user.click(screen.getByTestId('btn-chat-model-menu'));
    await user.click(screen.getByTestId('chat-config-toggle-fast'));
    expect(chatSetConfigOptionMock).toHaveBeenCalledWith({ sessionId: 'session-1', configId: 'fast', value: 'on' });
    await waitFor(() => expect(screen.getByTestId('btn-chat-model-menu').textContent).toBe('Default model · Fast mode'));

    await user.keyboard('{Escape}');
    expect(screen.queryByTestId('chat-config-menu')).toBeNull();
    await user.click(screen.getByTestId('btn-chat-mode-menu'));
    await user.click(screen.getByText('Plan'));
    expect(chatSetConfigOptionMock).toHaveBeenLastCalledWith({ sessionId: 'session-1', configId: 'mode', value: 'plan' });
  });

  it('renders a permission request and sends the chosen option back over IPC', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'delete the temp files');
    await user.click(screen.getByTestId('btn-chat-send'));
    await waitFor(() => expect(onChatStreamMock).toHaveBeenCalled());

    const streamCb = captureStreamCallback();
    streamCb({
      sessionId: 'session-1',
      event: {
        type: 'permission_request',
        requestId: 'req-1',
        toolUse: { id: 'tool-1', title: 'Delete files', status: 'running', input: { path: '/tmp/x' } },
        options: [
          { id: 'allow', name: 'Allow', kind: 'allow_once' },
          { id: 'reject', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });

    await waitFor(() => expect(screen.getByTestId('chat-permission-request')).toBeTruthy());
    expect(screen.getByText('Delete files')).toBeTruthy();

    await user.click(screen.getAllByTestId('btn-chat-permission-option')[0]!);

    expect(chatRespondPermissionMock).toHaveBeenCalledWith({ sessionId: 'session-1', requestId: 'req-1', optionId: 'allow' });
    await waitFor(() => expect(screen.queryByTestId('chat-permission-request')).toBeNull());
  });

  it('renders a model config option from chatStart and updates it via chatSetConfigOption', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({
      sessionId: 'session-1',
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          kind: 'select',
          currentValue: 'claude-opus-4-8',
          values: [
            { id: 'claude-opus-4-8', name: 'Opus 4.8' },
            { id: 'claude-sonnet-5', name: 'Sonnet 5' },
          ],
        },
      ],
    });
    chatSetConfigOptionMock.mockResolvedValue([
      {
        id: 'model',
        name: 'Model',
        category: 'model',
        kind: 'select',
        currentValue: 'claude-sonnet-5',
        values: [
          { id: 'claude-opus-4-8', name: 'Opus 4.8' },
          { id: 'claude-sonnet-5', name: 'Sonnet 5' },
        ],
      },
    ]);
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));

    const trigger = await screen.findByTestId('btn-chat-model-menu');
    expect(trigger.textContent).toBe('Opus 4.8');

    await user.click(trigger);
    await user.click(screen.getByText('Sonnet 5'));

    expect(chatSetConfigOptionMock).toHaveBeenCalledWith({ sessionId: 'session-1', configId: 'model', value: 'claude-sonnet-5' });
    await waitFor(() => expect(trigger.textContent).toBe('Sonnet 5'));
  });

  it('shows the error banner when a result event reports failure', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));
    await waitFor(() => expect(onChatStreamMock).toHaveBeenCalled());

    const streamCb = captureStreamCallback();
    streamCb({ sessionId: 'session-1', event: { type: 'result', success: false, summary: 'The agent hit an internal error.' } });

    await waitFor(() => expect(screen.getByTestId('chat-error')).toBeTruthy());
    expect(screen.getByText('The agent hit an internal error.')).toBeTruthy();
  });

  it('shows an error banner when chatStart itself rejects', async () => {
    const user = userEvent.setup();
    chatStartMock.mockRejectedValue(new Error('Integrated mode is not enabled for the configured agent.'));
    render(<ChatPanel worktreePath="/ws/wt" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));

    await waitFor(() => expect(screen.getByTestId('chat-error')).toBeTruthy());
    expect(screen.getByText('Integrated mode is not enabled for the configured agent.')).toBeTruthy();
  });

  it('resets the transcript when worktreePath changes', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    const { rerender } = render(<ChatPanel worktreePath="/ws/wt-a" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi from A');
    await user.click(screen.getByTestId('btn-chat-send'));
    expect(screen.getByText('hi from A')).toBeTruthy();

    rerender(<ChatPanel worktreePath="/ws/wt-b" />);
    expect(screen.queryByText('hi from A')).toBeNull();
    expect(screen.getByText(/Chat with Claude Code/)).toBeTruthy();
  });

  it('shows a message sent for the user before the panel opened', async () => {
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    await sendChatMessage('/ws/wt', 'scaffold this project', 'claude');
    render(<ChatPanel worktreePath="/ws/wt" />);

    expect(chatStartMock).toHaveBeenCalledWith({ worktreePath: '/ws/wt', initialPrompt: 'scaffold this project', agentId: 'claude' });
    expect(screen.getByText('scaffold this project')).toBeTruthy();
  });

  it('clears busy when switching worktrees, so the new worktree is not stuck unable to send', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    const { rerender } = render(<ChatPanel worktreePath="/ws/wt-a" />);

    // Send a message and leave it "in flight" (chatStart's promise never
    // resolves) so `busy` is stuck true when the worktree switch happens.
    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));
    expect(screen.queryByTestId('btn-chat-send')).toBeNull();

    rerender(<ChatPanel worktreePath="/ws/wt-b" />);

    await user.type(screen.getByTestId('input-chat-prompt'), 'hi again');
    expect((screen.getByTestId('btn-chat-send') as HTMLButtonElement).disabled).toBe(false);
  });

  it('keeps the agent running while the panel is closed, and shows what it did meanwhile', async () => {
    const user = userEvent.setup();
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    const { unmount } = render(<ChatPanel worktreePath="/ws/wt" />);
    await user.type(screen.getByTestId('input-chat-prompt'), 'hi');
    await user.click(screen.getByTestId('btn-chat-send'));
    await flushPromises();

    unmount();
    expect(chatStopMock).not.toHaveBeenCalled();
    const stream = captureStreamCallback();
    stream({ sessionId: 'session-1', event: { type: 'assistant_message_start', messageId: 'm1' } });
    stream({ sessionId: 'session-1', event: { type: 'assistant_text_delta', messageId: 'm1', text: 'Done while you were away' } });
    stream({ sessionId: 'session-1', event: { type: 'result', success: true, summary: '' } });

    render(<ChatPanel worktreePath="/ws/wt" />);
    expect(screen.getByText('hi')).toBeTruthy();
    expect(screen.getByText('Done while you were away')).toBeTruthy();
    await user.type(screen.getByTestId('input-chat-prompt'), 'next');
    await user.click(screen.getByTestId('btn-chat-send'));
    expect(chatSendMock).toHaveBeenCalledWith({ sessionId: 'session-1', prompt: 'next' });
  });

  it('stops the agent when its worktree is removed, even one still starting', async () => {
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
    await sendChatMessage('/ws/wt', 'hi', 'claude');
    closeChat('/ws/wt');
    expect(chatStopMock).toHaveBeenCalledWith('session-1');

    let finishStart: (value: unknown) => void = () => undefined;
    chatStartMock.mockReturnValue(new Promise(resolve => { finishStart = resolve; }));
    const sending = sendChatMessage('/ws/wt', 'again', 'claude');
    closeChat('/ws/wt');
    finishStart({ sessionId: 'session-2', configOptions: [] });
    await sending;
    expect(chatStopMock).toHaveBeenCalledWith('session-2');
  });
});

describe('choosing an agent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    onChatStreamMock.mockReturnValue(() => undefined);
    onChatExitMock.mockReturnValue(() => undefined);
    chatStopMock.mockResolvedValue(undefined);
    chatStartMock.mockResolvedValue({ sessionId: 'session-1', configOptions: [] });
  });

  async function pick(user: ReturnType<typeof userEvent.setup>, name: string) {
    await user.click(screen.getByTestId('btn-chat-agent'));
    await user.click(within(screen.getByTestId('context-menu')).getByText(name));
  }

  it('is not offered when there is only one', () => {
    render(<ChatPanel worktreePath="/ws/wt" />);
    expect(screen.queryByTestId('btn-chat-agent')).toBeNull();
  });

  it('starts a chat with the default agent unless another is picked', async () => {
    const user = userEvent.setup();
    render(<ChatPanel worktreePath="/ws/wt" agents={[CLAUDE, WORK]} />);
    expect(screen.getByTestId('btn-chat-agent').textContent).toBe('Claude Code');

    await pick(user, 'Claude (work)');
    expect(screen.getByTestId('btn-chat-agent').textContent).toBe('Claude (work)');
    expect(screen.queryByTestId('chat-note')).toBeNull();
    await user.type(screen.getByTestId('input-chat-prompt'), 'hi{Enter}');
    expect(chatStartMock).toHaveBeenCalledWith({ worktreePath: '/ws/wt', initialPrompt: 'hi', agentId: 'work' });
  });

  it('closes the running agent when switching, says so once, and starts the new one with the next message', async () => {
    const user = userEvent.setup();
    render(<ChatPanel worktreePath="/ws/wt" agents={[CLAUDE, WORK]} />);
    await user.type(screen.getByTestId('input-chat-prompt'), 'first{Enter}');
    await act(flushPromises);
    expect((screen.getByTestId('btn-chat-agent') as HTMLButtonElement).disabled).toBe(true);
    act(() => captureStreamCallback()({ sessionId: 'session-1', event: { type: 'result', success: true, summary: '' } }));

    await pick(user, 'Claude (work)');
    expect(chatStopMock).toHaveBeenCalledWith('session-1');
    await pick(user, 'Claude Code');
    await pick(user, 'Claude (work)');
    expect(screen.getAllByText(/^Switched to/).map(el => el.textContent)).toEqual([expect.stringContaining('Switched to Claude (work).')]);

    await user.type(screen.getByTestId('input-chat-prompt'), 'second{Enter}');
    expect(chatStartMock).toHaveBeenLastCalledWith({ worktreePath: '/ws/wt', initialPrompt: 'second', agentId: 'work' });
    expect(chatSendMock).not.toHaveBeenCalled();
  });

  it('keeps showing who a chat is with after the default changes', async () => {
    const { rerender } = render(<ChatPanel worktreePath="/ws/wt" agents={[CLAUDE, WORK]} />);
    await act(() => sendChatMessage('/ws/wt', 'hi', 'claude'));
    rerender(<ChatPanel worktreePath="/ws/wt" agents={[WORK, CLAUDE]} />);
    expect(screen.getByTestId('btn-chat-agent').textContent).toBe('Claude Code');
    rerender(<ChatPanel worktreePath="/ws/wt" agents={[WORK]} />);
    expect(screen.getByTestId('btn-chat-agent').textContent).toBe('Removed agent');
  });

  it('does nothing while the agent is working', async () => {
    render(<ChatPanel worktreePath="/ws/wt" agents={[CLAUDE, WORK]} />);
    await act(() => sendChatMessage('/ws/wt', 'hi', 'claude'));
    act(() => setChatAgent('/ws/wt', WORK));
    expect(chatStopMock).not.toHaveBeenCalled();
    expect(screen.getByTestId('btn-chat-agent').textContent).toBe('Claude Code');
  });
});
