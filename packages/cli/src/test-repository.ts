import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import type { SiteVersionFile, SiteVersionSummary } from './versions.js';

export function testRepository() {
  const home = realpathSync(mkdtempSync(path.join(tmpdir(), 'tf-cli-')));
  const root = path.join(home, 'school');
  const remote = path.join(home, 'remote.git');
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', root, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();

  mkdirSync(root);
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', remote]);
  git('init', '--quiet', '--initial-branch=main');
  git('config', 'user.name', 'Okul');
  git('config', 'user.email', 'okul@example.com');
  git('config', 'commit.gpgsign', 'false');
  git('remote', 'add', 'origin', remote);

  const write = (files: Record<string, string>) => {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      writeFileSync(path.join(root, file), content);
    }
  };

  return {
    git,
    home,
    root,
    write,
    commit: (files: Record<string, string>, message = 'change') => {
      write(files);
      git('add', '--all');
      git('commit', '--quiet', '-m', message);

      return git('rev-parse', 'HEAD');
    },
    push: () => git('push', '--quiet', 'origin', 'main'),
    remove: () => rmSync(home, { force: true, recursive: true }),
    show: (ref: string, file: string) => git('show', `${ref}:${file}`),
  };
}

export type TestRepository = ReturnType<typeof testRepository>;

export function siteVersion(
  version: number,
  overrides: Partial<SiteVersionSummary> = {},
): SiteVersionSummary {
  return {
    id: `bundle-${version}`,
    builtOn: [],
    checkStatus: 'PASS',
    commitSha: null,
    hasUncommittedChanges: false,
    lastActivatedAt: '2026-12-31T09:00:00.000Z',
    servedClaims: [],
    source: null,
    sourceLabel: null,
    status: 'READY',
    version,
    ...overrides,
  };
}

export function siteFile(path: string, content: string): SiteVersionFile {
  return {
    downloadUrl: `https://files.example/${encodeURIComponent(content)}`,
    isAvailable: true,
    path,
    sha256: createHash('sha256').update(content).digest('hex'),
    size: Buffer.byteLength(content),
  };
}

export const servesContentInUrl = (async (input: Parameters<typeof fetch>[0]) =>
  new Response(decodeURIComponent(String(input).split('/').at(-1) ?? ''))) as typeof fetch;
