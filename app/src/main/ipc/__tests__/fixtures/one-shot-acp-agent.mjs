/**
 * Minimal credential-free ACP agent, spawned as a real child process by
 * acp-agent.test.ts. MODE picks how its single turn behaves.
 */
import { agent, methods, ndJsonStream, PROTOCOL_VERSION, RequestError } from '@agentclientprotocol/sdk';
import { Readable, Writable } from 'node:stream';

const mode = process.env.MODE;
if (mode === 'crash') {
  console.error('not logged in');
  process.exit(1);
}

let newSession;

agent({ name: 'one-shot-agent' })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: { loadSession: false } }))
  .onRequest(methods.agent.session.new, ({ params }) => {
    if (mode === 'signed-out') throw RequestError.authRequired();
    newSession = params;
    return { sessionId: 's1' };
  })
  .onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const say = text => client.notify(methods.client.session.update, {
      sessionId: params.sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
    });
    if (mode === 'hang') return new Promise(() => {});
    if (mode === 'refuse') return { stopReason: 'refusal' };
    if (mode === 'crash-mid-turn') {
      console.error('ran out of credit');
      process.exit(1);
    }
    if (mode === 'permission') {
      const { outcome } = await client.request(methods.client.session.requestPermission, {
        sessionId: params.sessionId,
        toolCall: { toolCallId: 'c1', title: 'Edit a file', kind: 'edit', status: 'pending' },
        options: [
          { kind: 'allow_once', name: 'Allow', optionId: 'yes' },
          { kind: 'reject_once', name: 'Reject', optionId: 'no' },
        ],
      });
      await say(JSON.stringify(outcome));
      return { stopReason: 'end_turn' };
    }
    if (mode === 'session') {
      await say(JSON.stringify(newSession));
      return { stopReason: 'end_turn' };
    }
    await say('echo: ');
    await say(params.prompt[0].text);
    return { stopReason: 'end_turn' };
  })
  .connect(ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
