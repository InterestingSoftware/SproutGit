import { describe, it, expect, beforeEach } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { hunkFingerprint, parseFileDiff } from '@sproutgit/types';
import { checkoutWorktree, getWorktreeStatus, stageFiles, stageHunk, unstageFiles, unstageHunk } from '../staging.js';
import { getDiffContent, getDiffFiles, getStagedDiff, getUnstagedFileDiff } from '../diff.js';
import { getCommitGraph, countCommits, getRecentCommitSubjects } from '../commits.js';
import { createStash, listStashes } from '../stash.js';

let repo: string;

function git(...args: string[]): string {
  return execFileSync('git', args, { cwd: repo }).toString();
}

function write(name: string, content: string): void {
  writeFileSync(join(repo, name), content);
}

beforeEach(() => {
  repo = realpathSync.native(mkdtempSync(join(tmpdir(), 'sg-changes-test-')));
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@sproutgit.test');
  git('config', 'user.name', 'SproutGit Test');
  git('config', 'core.autocrlf', 'false');
  write('README.md', 'one\ntwo\n');
  git('add', '.');
  git('commit', '-m', 'first');
  return () => rmSync(repo, { recursive: true, force: true });
});

describe('file names with special characters', () => {
  const names = ['my notes.txt', 'café.txt', ' leading.txt', '[id].txt'];

  it('reports them as they are, and stages and unstages them', async () => {
    for (const name of names) write(name, 'x\n');
    const paths = async () => (await getWorktreeStatus(repo)).files.map(f => f.path).sort();
    expect(await paths()).toEqual([...names].sort());

    await stageFiles(repo, names);
    expect((await getWorktreeStatus(repo)).files.every(f => f.staged)).toBe(true);
    await unstageFiles(repo, names);
    expect((await getWorktreeStatus(repo)).files.some(f => f.staged)).toBe(false);
  });

  it('stages only the named file when the name looks like a pattern', async () => {
    write('[id].txt', 'x\n');
    write('i.txt', 'x\n');
    await stageFiles(repo, ['[id].txt']);
    const staged = (await getWorktreeStatus(repo)).files.filter(f => f.staged).map(f => f.path);
    expect(staged).toEqual(['[id].txt']);
  });

  it('keeps them intact in a commit, including renames', async () => {
    write('my notes.txt', 'a fairly long line so git sees a rename\n');
    git('add', '.');
    git('commit', '-m', 'add');
    git('mv', 'my notes.txt', 'mes idées.txt');
    git('commit', '-m', 'rename');
    const { files } = await getDiffFiles(repo, 'HEAD');
    expect(files).toEqual([{ path: 'mes idées.txt', status: 'R', oldPath: 'my notes.txt' }]);
  });
});

describe('first commit', () => {
  it('shows every file as added', async () => {
    expect((await getDiffFiles(repo, 'HEAD')).files).toEqual([{ path: 'README.md', status: 'A', oldPath: null }]);
    expect((await getDiffContent(repo, 'HEAD', null, 'README.md')).diff).toContain('+one');
  });

  it('has no recent subjects before it exists', async () => {
    git('checkout', '--orphan', 'empty');
    expect(await getRecentCommitSubjects(repo)).toEqual([]);
  });
});

describe('untracked files', () => {
  it('shows a new file when Git would warn about its line endings', async () => {
    git('config', 'core.autocrlf', 'true');
    write('new.txt', 'a\n');
    expect(await getUnstagedFileDiff(repo, 'new.txt')).toContain('+a');
  });

  it('shows the content of a new file and can stage part of it', async () => {
    write('new file.txt', 'a\nb\n');
    const diff = await getUnstagedFileDiff(repo, 'new file.txt');
    expect(diff).toContain('+a\n+b\n');

    await stageHunk(repo, 'new file.txt', 0, [0]);
    expect(git('show', ':new file.txt')).toBe('a\n');
  });

  it('shows no unstaged diff for an unchanged tracked file', async () => {
    expect(await getUnstagedFileDiff(repo, 'README.md')).toBe('');
  });
});

describe('hunk staging', () => {
  it('handles CRLF files and blank lines at the end of a hunk', async () => {
    write('README.md', 'one\r\ntwo\r\n\r\n');
    git('commit', '-am', 'crlf');
    write('README.md', 'ONE\r\ntwo\r\n\r\n');
    await stageHunk(repo, 'README.md', 0);
    expect(git('show', ':README.md')).toBe('ONE\r\ntwo\r\n\r\n');
    await unstageHunk(repo, 'README.md', 0);
    expect(git('show', ':README.md')).toBe('one\r\ntwo\r\n\r\n');
  });

  it('follows the hunk the user saw, and refuses when it has changed', async () => {
    const lines = Array.from({ length: 30 }, (_, i) => String(i));
    write('README.md', `${lines.join('\n')}\n`);
    git('commit', '-am', 'long');
    lines[25] = 'late';
    write('README.md', `${lines.join('\n')}\n`);
    const seen = hunkFingerprint(parseFileDiff(await getUnstagedFileDiff(repo, 'README.md'))!.hunks[0]!);

    // An edit further up makes the hunk the user saw the second one.
    lines[2] = 'early';
    write('README.md', `${lines.join('\n')}\n`);
    await stageHunk(repo, 'README.md', 0, null, seen);
    const staged = await getStagedDiff(repo, 'README.md');
    expect(staged).toContain('+late');
    expect(staged).not.toContain('+early');

    await expect(stageHunk(repo, 'README.md', 0, null, seen)).rejects.toThrow(/changed since/);
  });
});

describe('commit graph', () => {
  it('leaves stashes out', async () => {
    write('README.md', 'changed\n');
    await createStash(repo);
    expect((await getCommitGraph(repo)).commits.map(c => c.subject)).toEqual(['first']);
    expect(await countCommits(repo)).toBe(1);
  });
});

describe('checkoutWorktree', () => {
  beforeEach(() => {
    git('checkout', '-b', 'other');
    write('README.md', 'other\n');
    git('commit', '-am', 'other');
    git('checkout', 'main');
  });

  it('carries over changes that do not conflict, without stashing', async () => {
    write('new.txt', 'x\n');
    expect((await checkoutWorktree(repo, 'other')).stashed).toBe(false);
    expect((await getWorktreeStatus(repo)).files.map(f => f.path)).toEqual(['new.txt']);
    expect((await listStashes(repo)).stashes).toHaveLength(0);
  });

  it('stashes changes that would be overwritten, and says so', async () => {
    write('README.md', 'mine\n');
    expect((await checkoutWorktree(repo, 'other')).stashed).toBe(true);
    expect((await listStashes(repo)).stashes).toHaveLength(1);
  });

  it('leaves changes in place when the checkout fails', async () => {
    write('README.md', 'mine\n');
    await expect(checkoutWorktree(repo, 'nope')).rejects.toThrow();
    expect((await getWorktreeStatus(repo)).files.map(f => f.path)).toEqual(['README.md']);
    expect((await listStashes(repo)).stashes).toHaveLength(0);
  });
});
