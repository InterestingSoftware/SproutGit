import { gotoHash, createTestRepo, closeAndCleanup, monitorErrors } from '../helpers.js';

/**
 * Speaks ACP the way Claude Code's adapter does: a command is announced as
 * "Terminal" with empty input, its real text follows in an update, and its
 * output arrives wrapped in a Markdown fence. A prompt containing "slow" then
 * runs a command that only ends when the turn is cancelled; one containing
 * "commit" asks for permission. Any other prompt finishes by itself.
 */
const AGENT_SCRIPT = `
const send = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const update = u => send({ method: 'session/update', params: { sessionId: 'e2e', update: u } });
const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
const text = t => [{ type: 'content', content: { type: 'text', text: t } }];
let seq = 0, promptId = null, permission = null;
const announce = command => {
  const toolCallId = 'tool-' + seq++;
  update({ sessionUpdate: 'tool_call', toolCallId, title: 'Terminal', kind: 'execute', status: 'pending', rawInput: {} });
  update({ sessionUpdate: 'tool_call_update', toolCallId, title: command, rawInput: { command } });
  return toolCallId;
};
const run = (command, output, status = 'completed') => {
  const toolCallId = announce(command);
  update({ sessionUpdate: 'tool_call_update', toolCallId, status, content: text('\`\`\`console\\n' + output + '\\n\`\`\`') });
};
const write = (path, newText) => {
  const toolCallId = 'tool-' + seq++;
  update({ sessionUpdate: 'tool_call', toolCallId, title: 'Write ' + path, kind: 'edit', status: 'completed', rawInput: { file_path: path }, content: [{ type: 'diff', path, newText }] });
};
const finish = stopReason => { const id = promptId; promptId = null; send({ id, result: { stopReason } }); };
const values = names => names.map(name => ({ value: name.toLowerCase(), name }));
const describe = rows => rows.map(([value, name, description]) => ({ value, name, description }));
const configOptions = [
  { type: 'select', id: 'model', name: 'Model', category: 'model', currentValue: 'default', options: describe([['default', 'Default (recommended)', "Your agent's own default"], ['opus', 'Opus', 'Most capable for complex work'], ['sonnet', 'Sonnet', 'Everyday tasks'], ['haiku', 'Haiku', 'Fastest for quick answers']]) },
  { type: 'select', id: 'effort', name: 'Effort', category: 'thought_level', currentValue: 'default', options: values(['Default', 'Low', 'Medium', 'High', 'Xhigh', 'Max']) },
  { type: 'select', id: 'fast', name: 'Fast mode', description: 'Quicker replies on supported models', currentValue: 'off', options: values(['Off', 'On']) },
  { type: 'select', id: 'ultracode', name: 'Ultracode', description: 'Dynamic workflows on every task, at any effort level', currentValue: 'off', options: values(['Off', 'On']) },
  { type: 'select', id: 'mode', name: 'Mode', category: 'mode', currentValue: 'auto', options: describe([['default', 'Manual', 'Always ask before making changes'], ['acceptEdits', 'Accept edits', 'Automatically accept all file edits'], ['plan', 'Plan', 'Create a plan before making changes'], ['auto', 'Auto', 'Claude handles permission decisions']]) },
];
require('node:readline').createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialize') send({ id, result: { protocolVersion: params.protocolVersion, agentCapabilities: {} } });
  if (method === 'session/new') send({ id, result: { sessionId: 'e2e', configOptions } });
  if (method === 'session/set_config_option') {
    configOptions.find(o => o.id === params.configId).currentValue = params.value;
    send({ id, result: { configOptions } });
  }
  if (method === 'session/prompt') {
    promptId = id;
    const prompt = params.prompt[0].text;
    say(process.env.E2E_AGENT_SAYS || "I'll check what's here first.");
    run('node -v && pnpm -v', 'v24.24.0\\n11.21.3');
    write(process.cwd() + '/package.json', '{\\n  "name": "release-notes",\\n  "private": true\\n}\\n');
    write(process.cwd() + '/src/main.ts', "import { readFile } from 'node:fs/promises';\\n");
    run('npm run build', "src/main.ts(1,10): error TS6133: 'readFile' is declared but never used.", 'failed');
    say('The build fails because of an unused import in \`src/main.ts\`.');
    if (prompt.includes('slow')) announce('npm run build -- --watch');
    else if (prompt.includes('commit')) {
      permission = 'ask-1';
      const command = 'git add -A && git commit -m "chore: initial project scaffold"';
      send({ id: permission, method: 'session/request_permission', params: { sessionId: 'e2e', toolCall: { toolCallId: announce(command), title: command, kind: 'execute', rawInput: { command } }, options: [{ optionId: 'allow', name: 'Allow once', kind: 'allow_once' }, { optionId: 'always', name: 'Always allow', kind: 'allow_always' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } });
    } else finish('end_turn');
  }
  if (id === permission && result) { permission = null; say('Answer: ' + (result.outcome.optionId || result.outcome.outcome)); if (promptId !== null) finish('end_turn'); }
  if (method === 'session/cancel' && promptId !== null) finish('cancelled');
});
`;

async function sendMessage(text: string): Promise<void> {
  await $('[data-testid="input-chat-prompt"]').setValue(text);
  await $('[data-testid="btn-chat-send"]').click();
}

describe('agent chat', () => {
  let testRepo: string;

  beforeEach(async () => {
    testRepo = createTestRepo('agent-chat');
    await browser.execute((script: string) => {
      return (window as unknown as { api: { saveAgentRoster: (r: unknown) => Promise<void> } }).api.saveAgentRoster({
        agents: [
          { id: 'e2e-chat-agent', name: 'E2E Chat Agent', command: 'node', args: ['-e', script], env: {}, mode: 'integrated', acp: true },
          { id: 'e2e-other-agent', name: 'Other Agent', command: 'node', args: ['-e', script], env: { E2E_AGENT_SAYS: 'Hello from the other agent.' }, mode: 'integrated', acp: true },
        ],
        defaultAgentId: 'e2e-chat-agent',
      }).then(() => undefined, (e: unknown) => String(e));
    }, AGENT_SCRIPT);
    await gotoHash(`/workspace?path=${encodeURIComponent(testRepo)}`);
    await expect($('[data-testid="tab-chat"]')).toBeEnabled();
    await $('[data-testid="tab-chat"]').click();
  });

  afterEach(async () => {
    await closeAndCleanup(testRepo);
  });

  it('shows real commands, folded, with their output on request', async () => {
    const assertNoErrors = monitorErrors();
    await sendMessage('set up the project');

    const group = $('[data-testid="chat-tool-group"]');
    await expect(group).toHaveText('Created 2 files, ran 2 commands\n1 failed');
    await expect($('[data-testid="chat-note"]')).toHaveText(/^Finished in/);

    await group.click();
    const row = $('[data-testid="chat-tool-use"]');
    await expect(row).toHaveText(/node -v && pnpm -v/);
    await row.$('button').click();
    await expect($('[data-testid="chat-tool-output"]')).toHaveText('v24.24.0\n11.21.3');
    await assertNoErrors();
  });

  it('stops the agent and carries on in the same conversation', async () => {
    const assertNoErrors = monitorErrors();
    await sendMessage('something slow');
    await expect($('[data-testid="chat-tool-use"][data-status="running"]')).toHaveText(/npm run build -- --watch/);

    await $('[data-testid="btn-chat-stop"]').click();
    await expect($('[data-testid="chat-note"]')).toHaveText(/^You stopped the agent/);
    await expect($('[data-testid="chat-tool-use"][data-status="stopped"]')).toBeDisplayed();

    await sendMessage('carry on');
    await browser.waitUntil(async () => (await $$('[data-testid="chat-note"]').length) === 2);
    await expect($('[data-testid="chat-error"]')).not.toExist();
    await assertNoErrors();
  });

  it('keeps the agent working while another tab is open', async () => {
    const assertNoErrors = monitorErrors();
    await sendMessage('something slow');
    await expect($('[data-testid="chat-tool-use"][data-status="running"]')).toBeDisplayed();

    await $('[data-testid="tab-files"]').click();
    await expect($('[data-testid="chat-panel"]')).not.toExist();
    await $('[data-testid="tab-chat"]').click();

    await expect($('[data-testid="chat-tool-use"][data-status="running"]')).toBeDisplayed();
    await $('[data-testid="btn-chat-stop"]').click();
    await expect($('[data-testid="chat-note"]')).toHaveText(/^You stopped the agent/);
    await assertNoErrors();
  });

  it('asks for permission above the message box and passes the answer on', async () => {
    const assertNoErrors = monitorErrors();
    await sendMessage('commit it');
    await expect($('[data-testid="chat-permission-request"]')).toHaveText(/git add -A && git commit/);
    await $('[data-testid="btn-chat-permission-option"]').click();
    await expect($('[data-testid="chat-permission-request"]')).not.toExist();
    await expect($('//*[@data-testid="chat-message" and contains(., "Answer: allow")]')).toBeDisplayed();
    await assertNoErrors();
  });

  it('switches to another agent, which starts a new conversation', async () => {
    const assertNoErrors = monitorErrors();
    await sendMessage('set up the project');
    await expect($('[data-testid="chat-note"]')).toHaveText(/^Finished in/);

    await $('[data-testid="btn-chat-agent"]').click();
    await $('[data-testid="context-menu"]').$('button=Other Agent').click();
    await expect($('[data-testid="btn-chat-agent"]')).toHaveText('Other Agent');
    await expect($('//*[@data-testid="chat-note" and contains(., "Switched to Other Agent")]')).toBeDisplayed();

    await sendMessage('carry on');
    await expect($('//*[@data-testid="chat-message" and contains(., "Hello from the other agent.")]')).toBeDisplayed();
    await expect($('[data-testid="chat-error"]')).not.toExist();
    await assertNoErrors();
  });

  it('keeps the settings menus inside the window', async () => {
    const assertNoErrors = monitorErrors();
    await sendMessage('set up the project');
    for (const id of ['btn-chat-model-menu', 'btn-chat-mode-menu']) {
      await $(`[data-testid="${id}"]`).click();
      const menu = $('[data-testid="chat-config-menu"]');
      await expect(menu).toBeDisplayed();
      const inside = await browser.execute(() => {
        const r = document.querySelector('[data-testid="chat-config-menu"]')!.getBoundingClientRect();
        return r.top >= 0 && r.left >= 0 && r.bottom <= window.innerHeight && r.right <= window.innerWidth;
      });
      expect(inside).toBe(true);
      await browser.keys('Escape');
      await expect(menu).not.toExist();
    }
    await $('[data-testid="btn-chat-model-menu"]').click();
    await $('[data-testid="chat-config-toggle-fast"]').click();
    await expect($('[data-testid="btn-chat-model-menu"]')).toHaveText('Default model · Fast mode');
    await assertNoErrors();
  });
});
