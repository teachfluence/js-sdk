import { realpath } from 'node:fs/promises';
import path from 'node:path';

import { UsageError } from './errors.js';
import { type GitSource, readGitSource } from './git.js';
import { readRecord, RECORD_FILE, recordFor } from './record.js';
import { type IncludedVersion, includedVersions, recentVersions } from './versions.js';

const MAX_LISTED_PATHS = 10;

export interface DeclaredSource {
  branch: string | null;
  commitSha: string;
  hasUncommittedChanges: boolean;
  includedVersions: IncludedVersion[];
  isBuildOutput: boolean;
}

export function refuseUnrecordedWork(source: GitSource, allowDirty: boolean): void {
  if (allowDirty) return;
  if (source.changedPaths.length > 0) {
    const shown = source.changedPaths.slice(0, MAX_LISTED_PATHS);
    const hidden = source.changedPaths.length - shown.length;

    throw new UsageError(
      [
        'These changes are not committed, so nobody else could find them in the repository:',
        ...shown.map((file) => `  ${file}`),
        ...(hidden > 0 ? [`  and ${hidden} more`] : []),
        'Commit and push them, then deploy again. --allow-dirty deploys anyway and marks the version as not in the repository.',
      ].join('\n'),
    );
  }
  if (!source.isPushed) {
    throw new UsageError(
      `Commit ${source.commitSha.slice(0, 7)} is not pushed, so nobody else can see it. Push it, then deploy again. --allow-dirty deploys anyway and marks the version as not in the repository.`,
    );
  }
}

export async function declareSource(params: {
  allowDirty: boolean;
  directory: string;
  env: Record<string, string | undefined>;
  organizationSlug: string;
  secretKey: string;
  warn: (line: string) => void;
}): Promise<DeclaredSource | null> {
  const source = await readGitSource(params.directory, params.env);

  if (!source) return null;

  refuseUnrecordedWork(source, params.allowDirty);

  const deployedFolder = path
    .relative(source.root, await realpath(params.directory))
    .split(path.sep)
    .join('/');

  const { organizationId, versions } = await recentVersions(
    params.organizationSlug,
    params.secretKey,
  );
  const written = await readRecord(source.root);
  const record = written && recordFor(written, organizationId);

  if (written?.lastPulledVersion && record !== written) {
    params.warn(
      `${RECORD_FILE} was written for another organization, so its version v${written.lastPulledVersion} is not used for ${params.organizationSlug}.`,
    );
  }

  return {
    branch: source.branch,
    commitSha: source.commitSha,
    hasUncommittedChanges: source.changedPaths.length > 0 || !source.isPushed,
    includedVersions: await includedVersions({
      deployedFolder,
      organizationId,
      record,
      source,
      versions,
      warn: params.warn,
    }),
    isBuildOutput: source.isBuildOutput,
  };
}
