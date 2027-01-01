import { execFile } from 'node:child_process';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;

export type Git = (...args: string[]) => Promise<string>;

export interface GitSource {
  branch: string | null;
  changedPaths: string[];
  commitSha: string;
  isBuildOutput: boolean;
  isPushed: boolean;
  root: string;
}

export function gitIn(directory: string): Git {
  return async (...args) => {
    try {
      const { stdout } = await run('git', ['-C', directory, ...args], {
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', LC_ALL: 'C' },
        maxBuffer: MAX_OUTPUT_BYTES,
      });

      return stdout.trimEnd();
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
        throw new GitError('ENOENT: git is not installed.');
      }

      const detail =
        error && typeof error === 'object' && 'stderr' in error
          ? String(error.stderr).trim()
          : String(error);

      throw new GitError(`git ${args[0]} failed: ${detail}`);
    }
  };
}

export async function succeeds(command: Promise<unknown>): Promise<boolean> {
  try {
    await command;

    return true;
  } catch {
    return false;
  }
}

export async function repositoryRoot(directory: string): Promise<string | null> {
  try {
    return await realpath(await gitIn(directory)('rev-parse', '--show-toplevel'));
  } catch (error) {
    if (/not a git repository|ENOENT/.test(String(error))) return null;

    throw error;
  }
}

export class GitError extends Error {}

function isDeployable(file: string): boolean {
  return !file
    .split('/')
    .some(
      (segment) =>
        segment === 'node_modules' || (segment.startsWith('.') && segment !== '.well-known'),
    );
}

function changedPathsOf(porcelain: string): string[] {
  return porcelain
    .split('\0')
    .filter((entry) => /^[ !?A-Z]{2} /.test(entry))
    .map((entry) => entry.slice(3));
}

export async function readGitSource(
  directory: string,
  env: Record<string, string | undefined>,
): Promise<GitSource | null> {
  const root = await repositoryRoot(directory);

  if (!root) return null;

  const git = gitIn(root);
  let commitSha: string;

  try {
    commitSha = await git('rev-parse', 'HEAD');
  } catch {
    return null;
  }

  const deployed = path.relative(root, await realpath(directory)).split(path.sep).join('/');
  const listed = async (...args: string[]) =>
    (await git('ls-files', '-z', ...args, '--', ...(deployed === '' ? [] : [deployed])))
      .split('\0')
      .filter((file) => file !== '' && isDeployable(file.slice(deployed.length)));
  const isTracked = deployed === '' || (await listed()).length > 0;
  const changed = changedPathsOf(
    await git('status', '--porcelain=v1', '-z', '--untracked-files=all'),
  );
  const ignored = isTracked
    ? await listed('--others', '--ignored', '--exclude-standard')
    : [];
  const branch = await git('rev-parse', '--abbrev-ref', 'HEAD');

  return {
    branch: branch === 'HEAD' ? (env.GITHUB_REF_NAME ?? null) : branch,
    changedPaths: [
      ...changed.filter((file) => deployed === '' || file.startsWith(`${deployed}/`) === isTracked),
      ...ignored,
    ],
    commitSha,
    isBuildOutput: !isTracked,
    isPushed:
      env.GITHUB_SHA === commitSha ||
      (await git('branch', '--remotes', '--contains', commitSha)) !== '',
    root,
  };
}

export async function isAncestor(
  root: string,
  ancestorSha: string,
  sha: string,
): Promise<boolean> {
  return succeeds(gitIn(root)('merge-base', '--is-ancestor', ancestorSha, sha));
}

export async function completeHistory(root: string): Promise<boolean> {
  const git = gitIn(root);

  if ((await git('rev-parse', '--is-shallow-repository')) !== 'true') return true;

  return succeeds(git('fetch', '--unshallow', '--quiet'));
}
