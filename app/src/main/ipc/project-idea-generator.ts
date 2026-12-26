/**
 * New-project-from-idea generator.
 *
 * Asks the user's default AI agent (Settings → AI) to turn a free-form
 * pitch into a project name, tech stack, and one-line description. Runs over
 * ACP like the Chat tab — see acp-agent.ts — so it works with any agent that
 * speaks ACP and needs no per-CLI flags.
 */
import { tmpdir } from 'node:os';
import { IPC } from '@sproutgit/types';
import type { ProjectIdeaGenerateResult } from '@sproutgit/types';
import type { ConfigDb } from '@sproutgit/database';
import { getAgentRoster, resolveRosterAgent } from '@sproutgit/database';
import { handle } from './handle.js';
import { log } from '../telemetry.js';
import { getAcpLaunchSpecForAgent } from './agents.js';
import { runAgentPrompt } from './acp-agent.js';

const GENERATE_TIMEOUT_MS = 90_000;

const PROMPT_PREAMBLE = `You are helping set up a brand new software project from a short pitch.
Decide on a good project name and tech stack for it.
Respond with ONLY a single JSON object and nothing else — no markdown fences, no preamble, no trailing commentary — matching exactly this shape:
{"name": "kebab-case-folder-name", "techStack": "short tech stack summary, e.g. Next.js + TypeScript + Tailwind", "description": "one sentence describing what the project does"}

Project pitch:
`;

/** Folder/branch-safe kebab-case slug, falling back to a generic name if nothing usable survives. */
function slugify(input: string): string {
  const slug = input.toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return slug || 'new-project';
}

/** Pulls the first `{...}` block out of the agent's answer and parses it — agents sometimes wrap JSON in prose despite instructions. */
function extractJson(text: string): unknown {
  const match = /\{[\s\S]*\}/.exec(text);
  if (!match) return null;
  try {
    return JSON.parse(match[0]);
  } catch {
    return null;
  }
}

export function registerProjectIdeaGeneratorHandlers(configDb: ConfigDb, userDataPath: string): void {
  handle(IPC.PROJECT_IDEA_GENERATE, async (_e, args: { pitch: string }): Promise<ProjectIdeaGenerateResult> => {
    const pitch = args.pitch.trim();
    if (!pitch) return { error: 'Describe your project idea first.' };

    const agent = resolveRosterAgent(getAgentRoster(configDb));
    if (!agent.command.trim()) {
      return { error: 'No AI agent configured. Set one in Settings → AI.' };
    }

    if (!getAcpLaunchSpecForAgent(agent)) {
      return { error: `Your default agent (${agent.name}) doesn't support the Agent Client Protocol (ACP), which this needs. Choose one that does in Settings → AI, or fill in the details yourself.` };
    }

    let answer: string;
    try {
      // There's no project yet, so run somewhere neutral rather than in
      // whatever directory the app was started from.
      answer = await runAgentPrompt({
        agent,
        prompt: `${PROMPT_PREAMBLE}${pitch}`,
        cwd: tmpdir(),
        userDataPath,
        timeoutMs: GENERATE_TIMEOUT_MS,
      });
    } catch (err) {
      log.error('[projectIdea:generate] agent failed', err);
      return { error: err instanceof Error ? err.message : String(err) };
    }

    const parsed = extractJson(answer);
    if (!parsed || typeof parsed !== 'object') {
      return { error: 'The agent did not return a usable response.' };
    }
    const { name, techStack, description } = parsed as Record<string, unknown>;
    if (typeof name !== 'string' || typeof techStack !== 'string' || typeof description !== 'string') {
      return { error: 'The agent response was missing expected fields.' };
    }
    return { name: slugify(name), techStack: techStack.trim(), description: description.trim() };
  });
}
