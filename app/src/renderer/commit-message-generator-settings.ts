import { parseCommitMessageGeneratorSettings, type CommitMessageGeneratorSettings } from '@sproutgit/types';
import { api } from './api.js';

const COMMIT_MESSAGE_GENERATOR_SETTINGS_KEY = 'commitMessageGenerator';

/** Loads what drafts commit messages, falling back to the default agent. */
export async function loadCommitMessageGeneratorSettings(): Promise<CommitMessageGeneratorSettings> {
  const [raw, roster] = await Promise.all([api.getSetting(COMMIT_MESSAGE_GENERATOR_SETTINGS_KEY), api.getAgentRoster()]);
  return parseCommitMessageGeneratorSettings(raw, roster);
}

export async function saveCommitMessageGeneratorSettings(settings: CommitMessageGeneratorSettings): Promise<void> {
  await api.setSetting(COMMIT_MESSAGE_GENERATOR_SETTINGS_KEY, JSON.stringify(settings));
}
