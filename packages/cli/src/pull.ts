import { createHash } from 'node:crypto';

import type { SiteVersionFile, SiteVersionSummary } from './versions.js';

import { DEFAULT_SITE_JSON_SHA256 } from './archive.js';
import { mapWithConcurrency } from './concurrency.js';
import { UsageError } from './errors.js';
import { gitIn, succeeds } from './git.js';
import { type SiteRecord, isGitOwned, RECORD_FILE, recordText } from './record.js';
import { isSecretFileName } from './secrets.js';
import { type TreeChange, commitChanges, digestsInTree, filesInTree, refuseLinkedPath } from './tree.js';

const DEPLOY_PROBE = 'tf-deploy-check/';

const DOWNLOADS_IN_FLIGHT = 8;

const DOWNLOAD_ATTEMPTS = 3;

export const MAX_VERSION_BYTES = 512 * 1024 * 1024;

export const VERSION_TRAILER = 'Teachfluence-Site-Version';

export const BOT_IDENTITY = {
  email: '41898282+github-actions[bot]@users.noreply.github.com',
  name: 'Teachfluence',
};

export type Digests = ReadonlyMap<string, string>;

export interface PulledFile {
  bytes: Buffer;
  path: string;
}

export function safeSitePath(raw: string): string {
  const segments = raw.split('/');
  const hasControlCharacter = [...raw].some((character) => (character.codePointAt(0) ?? 0) < 0x20);

  if (
    raw === '' ||
    raw.startsWith('/') ||
    raw.includes('\\') ||
    /^[A-Za-z]:/.test(raw) ||
    hasControlCharacter ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..') ||
    isGitOwned(segments)
  ) {
    throw new UsageError(`Refused the file "${raw}": it would be written outside the site's folder.`);
  }

  return raw;
}

export function refuseSamePathTwice(paths: readonly string[]): void {
  const seen = new Set<string>();

  for (const file of paths) {
    const folded = file.toLowerCase();

    if (seen.has(folded)) {
      throw new UsageError(`Refused "${file}": another file has the same name in different letter case.`);
    }

    seen.add(folded);
  }
}

export async function downloadFiles(
  files: readonly SiteVersionFile[],
  fetchImpl: typeof fetch = fetch,
): Promise<PulledFile[]> {
  const paths = files.map((file) => safeSitePath(file.path));

  refuseSamePathTwice(paths);

  if (files.reduce((total, file) => total + file.size, 0) > MAX_VERSION_BYTES) {
    throw new UsageError('This version is too large to pull.');
  }

  const pulled: PulledFile[] = Array.from({length: files.length});

  await mapWithConcurrency(
    files.map((file, index) => ({ file, index })),
    DOWNLOADS_IN_FLIGHT,
    async ({ file, index }) => {
      pulled[index] = { bytes: await downloadFile(file, fetchImpl), path: file.path };
    },
  );

  return pulled;
}

async function downloadFile(file: SiteVersionFile, fetchImpl: typeof fetch): Promise<Buffer> {
  if (!file.isAvailable || !file.downloadUrl) {
    throw new UsageError(`${file.path} is no longer stored, so this version cannot be pulled.`);
  }

  for (let attempt = 1; ; attempt += 1) {
    const response = await fetchImpl(file.downloadUrl);

    if (response.ok) {
      const bytes = Buffer.from(await response.arrayBuffer());

      if (createHash('sha256').update(bytes).digest('hex') === file.sha256) return bytes;
      if (attempt >= DOWNLOAD_ATTEMPTS) {
        throw new Error(`${file.path} does not match the file list of the version. Nothing was written.`);
      }
    } else if (response.status < 500 || attempt >= DOWNLOAD_ATTEMPTS) {
      throw new Error(`Could not download ${file.path}: HTTP ${response.status}.`);
    }
  }
}

export interface PullOutcome {
  commit: string;
  conflicts: string[];
  isBaseKnown: boolean;
}

export interface VersionContent {
  files: PulledFile[];
  from: SiteRecord['lastPulledFrom'];
}

const digestOf = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

const isHidden = (file: string) =>
  file.split('/').some((segment) => segment.startsWith('.') && segment !== '.well-known');

function changedSide(
  before: string | undefined,
  ours: string | undefined,
  theirs: string | undefined,
): 'BOTH' | 'OURS' | 'THEIRS' {
  if (theirs === before) return 'OURS';

  return ours === before ? 'THEIRS' : 'BOTH';
}

export async function commitVersion(params: {
  bases: readonly Digests[];
  content: VersionContent;
  folder: string;
  headSha: string;
  identity: { email: string; name: string } | null;
  organizationId: string;
  record: SiteRecord | null;
  root: string;
  undoes: number | null;
  version: SiteVersionSummary;
}): Promise<PullOutcome> {
  const { bases, content, folder, headSha, root, version } = params;

  await refuseLinkedPath(root, headSha, folder);
  await refuseLinkedPath(root, headSha, RECORD_FILE);

  const inFolder = await filesInTree(root, headSha, folder);
  const isRegular = (file: { mode: string }) => file.mode.startsWith('100');
  const isKeptOut = (file: string) =>
    content.from === 'SOURCE' && (isSecretFileName(file) || isGitOwned(file.split('/')));
  const ours = await digestsInTree(root, inFolder.filter((file) => isRegular(file)));
  const theirs = new Map(
    content.files
      .filter((file) => !file.path.startsWith(DEPLOY_PROBE))
      .map((file) => [file.path, file.bytes]),
  );
  const wanted: TreeChange[] = [];
  const conflicts: string[] = [];

  for (const file of [...new Set([...ours.keys(), ...theirs.keys()])].sort()) {
    const bytes = theirs.get(file) ?? null;
    const theirDigest = bytes === null ? undefined : digestOf(bytes);
    const ourDigest = ours.get(file);

    if (theirDigest === ourDigest || isKeptOut(file)) continue;
    if (bases.length === 0) {
      if (bytes !== null || !isHidden(file)) wanted.push({ bytes, path: file });

      continue;
    }
    if (file.startsWith(DEPLOY_PROBE)) continue;

    const sides = new Set(bases.map((base) => changedSide(base.get(file), ourDigest, theirDigest)));

    if (sides.size === 1 && sides.has('OURS')) continue;
    if (sides.size > 1 || sides.has('BOTH')) conflicts.push(file);

    wanted.push({ bytes, path: file });
  }

  const removed = new Set(wanted.flatMap((change) => (change.bytes === null ? [change.path] : [])));
  const staying = inFolder.map((file) => file.path).filter((file) => !removed.has(file));
  const changes: TreeChange[] = [];

  for (const change of wanted) {
    const isBlocked =
      change.bytes !== null &&
      staying.some(
        (file) =>
          file.startsWith(`${change.path}/`) ||
          change.path.startsWith(`${file}/`) ||
          (file !== change.path && file.toLowerCase() === change.path.toLowerCase()),
      );

    if (isBlocked) conflicts.push(change.path);
    else changes.push({ ...change, path: `${folder}/${change.path}` });
  }

  const undone = params.undoes === null ? {} : { undoneVersion: params.undoes };
  const pulled = {
    folder,
    lastPulledFrom: content.from,
    organizationId: params.organizationId,
    ...undone,
  };

  if (conflicts.length === 0) {
    changes.push({
      bytes: Buffer.from(recordText({ ...pulled, lastPulledVersion: version.version })),
      path: RECORD_FILE,
    });
  } else if (
    params.undoes !== null ||
    !params.record ||
    (params.record.organizationId && params.record.lastPulledVersion === null)
  ) {
    changes.push({
      bytes: Buffer.from(recordText({ ...pulled, lastPulledVersion: null, ...params.record, ...undone })),
      path: RECORD_FILE,
    });
  }

  const label = version.sourceLabel ? `: ${firstLine(version.sourceLabel)}` : '';

  return {
    commit: await commitChanges({
      changes,
      identity: params.identity,
      message: `Site v${version.version}${label}\n\n${VERSION_TRAILER}: ${version.version}`,
      parent: headSha,
      root,
    }),
    conflicts: [...new Set(conflicts)].sort(),
    isBaseKnown: bases.length > 0,
  };
}

export async function identityFor(
  root: string,
): Promise<{ email: string; name: string } | null> {
  return (await succeeds(gitIn(root)('config', 'user.email'))) ? null : BOT_IDENTITY;
}

function firstLine(text: string): string {
  return text.split('\n')[0].slice(0, 72);
}

export async function folderMatches(
  root: string,
  commit: string,
  folder: string,
  files: readonly SiteVersionFile[],
): Promise<boolean> {
  const inFolder = await filesInTree(root, commit, folder);

  if (inFolder.some((file) => file.mode === '160000')) return false;

  const ours = await digestsInTree(root, inFolder);

  return (
    files.every(
      (file) =>
        ours.get(file.path) === file.sha256 ||
        file.path.startsWith(DEPLOY_PROBE) ||
        (file.path === 'site.json' &&
          file.sha256 === DEFAULT_SITE_JSON_SHA256 &&
          !ours.has(file.path)),
    ) &&
    [...ours.keys()].every(
      (file) => isHidden(file) || files.some((published) => published.path === file),
    )
  );
}
