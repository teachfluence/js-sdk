import type { SiteVersionSummary } from './versions.js';

import { gitIn, isAncestor } from './git.js';
import { type SiteRecord, parseRecord, RECORD_FILE, recordFor } from './record.js';

export type ParentsByVersion = ReadonlyMap<number, readonly number[]>;

export function parentsOf(versions: readonly SiteVersionSummary[]): ParentsByVersion {
  return new Map(
    versions.map((entry) => [entry.version, entry.builtOn.map((parent) => parent.version)]),
  );
}

export function versionsBelow(parents: ParentsByVersion, version: number): Set<number> {
  const below = new Set<number>();
  const queue = [...(parents.get(version) ?? [])];

  while (queue.length > 0) {
    const current = queue.pop();

    if (current === undefined || current === version || below.has(current)) continue;

    below.add(current);
    queue.push(...(parents.get(current) ?? []));
  }

  return below;
}

async function recordAt(
  root: string,
  commit: string,
  organizationId: string,
): Promise<SiteRecord | null> {
  try {
    return recordFor(
      parseRecord(await gitIn(root)('show', `${commit}:${RECORD_FILE}`)),
      organizationId,
    );
  } catch {
    return null;
  }
}

export async function isHeldByCommit(params: {
  headSha: string;
  organizationId: string;
  parents: ParentsByVersion;
  root: string;
  version: SiteVersionSummary;
}): Promise<boolean> {
  const { headSha, organizationId, parents, root, version } = params;

  if (!version.commitSha || version.hasUncommittedChanges) return false;
  if (!(await isAncestor(root, version.commitSha, headSha))) return false;

  const below = versionsBelow(parents, version.version);
  const recordChanges = async (...options: string[]) => {
    const listed = await gitIn(root)(
      'log', ...options, '--format=%H', `${version.commitSha}..${headSha}`, '--', RECORD_FILE,
    );

    return listed.split('\n').filter((line) => line !== '');
  };
  const before = (commit: string) => recordAt(root, `${commit}^`, organizationId);

  for (const commit of await recordChanges('--full-history')) {
    const changed = await recordAt(root, commit, organizationId);

    if (
      changed?.undoneVersion === version.version &&
      (await before(commit))?.undoneVersion !== version.version
    ) {
      return false;
    }
  }
  for (const commit of await recordChanges()) {
    const pulled = (await recordAt(root, commit, organizationId))?.lastPulledVersion;

    if (
      pulled &&
      below.has(pulled) &&
      (await before(commit))?.lastPulledVersion !== pulled
    ) {
      return false;
    }
  }

  return true;
}
