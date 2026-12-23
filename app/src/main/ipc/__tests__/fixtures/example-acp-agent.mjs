/**
 * Minimal credential-free ACP agent, spawned as a real child process by
 * chat-acp-integration.test.ts. Mirrors the turn scripted by the SDK's own
 * src/examples/agent.ts, which `@agentclientprotocol/sdk` stopped publishing
 * to npm in 2.0: text, a tool call that needs no permission, then a
 * permission-gated one.
 */
import { randomUUID } from 'node:crypto';
import { Readable, Writable } from 'node:stream';
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

async function runTurn(sessionId, client) {
  const update = u => client.notify(methods.client.session.update, { sessionId, update: u });
  const say = text => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

  await say("I'll help you with that. Let me start by reading some files to understand the current situation.");

  await update({
    sessionUpdate: 'tool_call',
    toolCallId: 'call_1',
    title: 'Reading project files',
    kind: 'read',
    status: 'pending',
    rawInput: { path: '/project/README.md' },
  });
  await update({
    sessionUpdate: 'tool_call_update',
    toolCallId: 'call_1',
    status: 'completed',
    content: [{ type: 'content', content: { type: 'text', text: '# My Project\n\nThis is a sample project...' } }],
  });

  const sensitiveCall = {
    toolCallId: 'call_2',
    title: 'Modifying critical configuration file',
    kind: 'edit',
    status: 'pending',
    rawInput: { path: '/project/config.json', content: '{"database": {"host": "new-host"}}' },
  };
  await update({ sessionUpdate: 'tool_call', ...sensitiveCall });
  const { outcome } = await client.request(methods.client.session.requestPermission, {
    sessionId,
    toolCall: sensitiveCall,
    options: [
      { kind: 'allow_once', name: 'Allow this change', optionId: 'allow' },
      { kind: 'reject_once', name: 'Skip this change', optionId: 'reject' },
    ],
  });

  const allowed = outcome.outcome === 'selected' && outcome.optionId === 'allow';
  await update({ sessionUpdate: 'tool_call_update', toolCallId: 'call_2', status: allowed ? 'completed' : 'failed' });
  await say(
    allowed
      ? " Perfect! I've successfully updated the configuration. The changes have been applied."
      : " I understand you prefer not to make that change. I'll skip the configuration update.",
  );
}

agent({ name: 'example-agent' })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: false } }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: randomUUID() }))
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    await runTurn(params.sessionId, client);
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
