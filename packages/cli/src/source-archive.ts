import JSZip from 'jszip';
import { createHash } from 'node:crypto';
import { realpath } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';

import type { SiteVersionSummary } from './versions.js';

import {
  SdkAttachSiteBundleSource,
  SdkCreateSiteBundleSourceDownload,
  SdkCreateSiteBundleSourceUpload,
  SdkOrganizationIdBySlug,
} from './__generated__/operations.js';
import { graphql } from './api.js';
import { uploadArchive } from './archive.js';
import { UsageError } from './errors.js';
import { gitIn, readGitSource, repositoryRoot } from './git.js';
import { type PulledFile, MAX_VERSION_BYTES, refuseSamePathTwice, safeSitePath } from './pull.js';
import { isSecretFileName, secretIn } from './secrets.js';
import { digestsInTree, filesInTree, readObjects } from './tree.js';

const MAX_SOURCE_ZIP_BYTES = 64 * 1024 * 1024;

const MAX_SOURCE_FILES = 10_000;

const MAX_SOURCE_FILE_BYTES = 25 * 1024 * 1024;

const ZIP_EPOCH = new Date('1980-01-01T00:00:00.000Z');

export interface SourceArchive {
  bytes: Buffer;
  fileCount: number;
  sha256: string;
}

export async function archiveSource(
  directory: string,
  print: (line: string) => void,
): Promise<SourceArchive> {
  const root = await repositoryRoot(directory);

  if (!root) {
    throw new UsageError('--source stores the files git tracks, and this folder is not in a git repository.');
  }

  const source = await readGitSource(directory, {});

  if (!source) throw new UsageError('This repository has no commit yet, so there is no source to store.');
  if (source.changedPaths.length > 0) {
    throw new UsageError('--source stores a commit, and these files have changes that are in none. Commit them, or deploy without --source.');
  }

  const folder = await sourceFolder(root, directory, source.isBuildOutput);
  const files = (await filesInTree(root, source.commitSha, folder)).filter(
    (file) => file.mode.startsWith('100') && !isGitHubOwned(file.path),
  );
  const leftOut = files.filter((file) => isSecretFileName(file.path));
  const kept = files.filter((file) => !isSecretFileName(file.path));

  if (leftOut.length > 0) {
    print(`Left out of the stored source, because they usually hold secrets: ${leftOut.map((file) => file.path).join(', ')}`);
  }
  if (kept.length === 0) throw new UsageError('git tracks no files here, so there is no source to store.');
  if (kept.length > MAX_SOURCE_FILES) {
    throw new UsageError(`The source has ${kept.length} files; at most ${MAX_SOURCE_FILES} can be stored.`);
  }

  const contents = await readObjects(root, kept.map((file) => file.object));
  const zip = new JSZip();

  for (const [index, file] of kept.entries()) {
    const content = contents[index];

    if (content.length > MAX_SOURCE_FILE_BYTES) {
      throw new UsageError(`${file.path} is larger than 25 MB, so the source cannot be stored.`);
    }

    const secret = secretIn(content);

    if (secret) {
      throw new UsageError(
        `${file.path} holds a secret (${secret}), so nothing was deployed. Remove it, replace the secret where it was issued, and try again. Without --source the site deploys and no source is stored.`,
      );
    }

    zip.file(file.path, content, { createFolders: false, date: ZIP_EPOCH });
  }

  const bytes = await zip.generateAsync({
    comment: JSON.stringify({ folder }),
    compression: 'DEFLATE',
    type: 'nodebuffer',
  });

  if (bytes.length > MAX_SOURCE_ZIP_BYTES) {
    throw new UsageError('The source is larger than 64 MB as a zip, so it cannot be stored.');
  }

  print(`The source is ${folder === '' ? 'the whole repository' : `${folder}/`} at commit ${source.commitSha.slice(0, 7)}.`);

  return { bytes, fileCount: kept.length, sha256: createHash('sha256').update(bytes).digest('hex') };
}

const isGitHubOwned = (file: string) => /(?:^|\/)\.git(?:hub|modules)?(?:\/|$)/i.test(file);

async function sourceFolder(
  root: string,
  directory: string,
  isBuildOutput: boolean,
): Promise<string> {
  const deployed = path.relative(root, await realpath(directory)).split(path.sep).join('/');

  if (!isBuildOutput) return deployed;

  for (let folder = path.posix.dirname(deployed); folder !== '.'; folder = path.posix.dirname(folder)) {
    if ((await gitIn(root)('ls-files', '--', `${folder}/package.json`)) !== '') return folder;
  }

  return '';
}

export async function storeSource(params: {
  archive: SourceArchive;
  bundleId: string;
  organizationId: string;
  secretKey: string;
  print: (line: string) => void;
}): Promise<void> {
  const { archive, bundleId, organizationId, print, secretKey } = params;

  try {
    const { createSiteBundleSourceUpload: target } = await graphql<{
      createSiteBundleSourceUpload: {
        apiUrl: string;
        formFields: Record<string, string>;
        uploadId: string;
      };
    }>(SdkCreateSiteBundleSourceUpload.id, { input: { bundleId, organizationId } }, secretKey);

    await uploadArchive(target, archive.bytes);
    await graphql(
      SdkAttachSiteBundleSource.id,
      { input: { bundleId, organizationId, sha256: archive.sha256, uploadId: target.uploadId } },
      secretKey,
    );
    print(`Stored the source with this version: ${archive.fileCount} files.`);
  } catch (error) {
    print(
      `Warning: the source was not stored, the deploy goes on. ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

export async function downloadSource(params: {
  bundleId: string;
  organizationSlug: string;
  secretKey: string;
  fetch?: typeof fetch;
  maxBytes?: number;
}): Promise<{ files: PulledFile[]; folder: string | null }> {
  const { organization } = await graphql<{ organization: { id: string } | null }>(
    SdkOrganizationIdBySlug.id,
    { slug: params.organizationSlug },
    params.secretKey,
  );
  const { createSiteBundleSourceDownload } = await graphql<{
    createSiteBundleSourceDownload: { url: string };
  }>(
    SdkCreateSiteBundleSourceDownload.id,
    { input: { bundleId: params.bundleId, organizationId: organization?.id } },
    params.secretKey,
  );
  const response = await (params.fetch ?? fetch)(createSiteBundleSourceDownload.url);

  if (!response.ok) throw new Error(`Could not download the source: HTTP ${response.status}.`);

  const zip = await JSZip.loadAsync(Buffer.from(await response.arrayBuffer()));
  const entries = Object.values(zip.files)
    .filter((entry) => !entry.dir)
    .map((entry) => ({ entry, path: safeSitePath(entry.unsafeOriginalName ?? entry.name) }));
  const files: PulledFile[] = [];
  let left = params.maxBytes ?? MAX_VERSION_BYTES;

  refuseSamePathTwice(entries.map((entry) => entry.path));

  for (const { entry, path: file } of entries) {
    const chunks: Buffer[] = [];

    for await (const chunk of new Readable().wrap(entry.nodeStream()) as AsyncIterable<Buffer>) {
      left -= chunk.length;

      if (left < 0) throw new UsageError('The stored source is too large to pull.');

      chunks.push(chunk);
    }

    files.push({ bytes: Buffer.concat(chunks), path: file });
  }

  return { files, folder: folderNamedIn((zip as { comment?: string }).comment) };
}

function folderNamedIn(comment: string | undefined): string | null {
  try {
    const { folder } = JSON.parse(comment ?? '') as { folder?: unknown };

    return typeof folder === 'string' ? folder : null;
  } catch {
    return null;
  }
}

export async function sourceDigestsOf(params: {
  folder: string;
  organizationSlug: string;
  root: string;
  secretKey: string;
  version: SiteVersionSummary;
}): Promise<ReadonlyMap<string, string> | null> {
  const { folder, root, version } = params;

  if (version.hasUncommittedChanges) return null;
  if (version.commitSha) {
    try {
      return await digestsInTree(root, await filesInTree(root, version.commitSha, folder));
    } catch {
      if (!version.source) return null;
    }
  }
  if (!version.source) return null;

  const { files } = await downloadSource({ ...params, bundleId: version.id });

  return new Map(
    files.map((file) => [file.path, createHash('sha256').update(file.bytes).digest('hex')]),
  );
}
