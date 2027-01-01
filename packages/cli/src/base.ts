import type { SiteRecord } from './record.js';

import { UsageError } from './errors.js';
import { isHeldByCommit, parentsOf, versionsBelow } from './held.js';
import { type Digests, folderMatches } from './pull.js';
import { sourceDigestsOf } from './source-archive.js';
import { type SiteVersionSummary, isLive, versionFiles } from './versions.js';

const MAX_COMMITS_COMPARED = 5;

export interface BaseQuestion {
  contentFrom: SiteRecord['lastPulledFrom'];
  folder: string;
  headSha: string;
  organizationId: string;
  organizationSlug: string;
  record: SiteRecord | null;
  root: string;
  secretKey: string;
  version: SiteVersionSummary;
  versions: readonly SiteVersionSummary[];
}

export type PlaceInRepository =
  | { bases: Digests[]; kind: 'MISSING'; undoes: number | null }
  | { kind: 'HELD' };

type Evidence = 'COMMIT' | 'RECORD' | null;

export async function placeInRepository(question: BaseQuestion): Promise<PlaceInRepository> {
  const { folder, record, version, versions } = question;
  const parents = parentsOf(versions);
  const newestFirst = [...versions].sort((a, b) => b.version - a.version);
  const comparisons = { left: MAX_COMMITS_COMPARED };
  const evidenceOf = async (candidate: SiteVersionSummary): Promise<Evidence> => {
    if (record?.lastPulledVersion === candidate.version && record.folder === folder) return 'RECORD';

    return (await isHeldByCommit({ ...question, parents, version: candidate })) ? 'COMMIT' : null;
  };
  const own = await evidenceOf(version);
  const isServed = (entry: SiteVersionSummary) =>
    versions.some(
      (live) =>
        isLive(live) &&
        (live.version === entry.version || versionsBelow(parents, live.version).has(entry.version)),
    );

  for (const newer of newestFirst) {
    if (!versionsBelow(parents, newer.version).has(version.version)) continue;

    const evidence = await evidenceOf(newer);

    if (evidence === null) continue;
    if (newer.lastActivatedAt === null) {
      if (evidence === 'RECORD') return { kind: 'HELD' };

      continue;
    }

    if (evidence === 'COMMIT' && own && (!isLive(version) || isServed(newer))) continue;

    const base = await digestsOf(question, newer, evidence, comparisons);

    return { bases: base ? [base] : [], kind: 'MISSING', undoes: newer.version };
  }

  if (own) return { kind: 'HELD' };

  const below = versionsBelow(parents, version.version);
  const belowRecord =
    record?.lastPulledVersion && record.folder === folder
      ? versionsBelow(parents, record.lastPulledVersion)
      : new Set<number>();
  const covered = new Set<number>();
  const bases: Digests[] = [];

  for (const older of newestFirst) {
    if (!below.has(older.version) || covered.has(older.version)) continue;

    const evidence = belowRecord.has(older.version) ? 'RECORD' : await evidenceOf(older);

    if (evidence === null) continue;

    const base = await digestsOf(question, older, evidence, comparisons);

    if (!base) return { bases: [], kind: 'MISSING', undoes: null };

    bases.push(base);

    for (const covering of versionsBelow(parents, older.version)) covered.add(covering);
  }

  return { bases, kind: 'MISSING', undoes: null };
}

async function digestsOf(
  question: BaseQuestion,
  held: SiteVersionSummary,
  evidence: 'COMMIT' | 'RECORD',
  comparisons: { left: number },
): Promise<Digests | null> {
  const { contentFrom, folder, organizationSlug, record, root, secretKey } = question;

  if (evidence === 'RECORD' && record?.lastPulledFrom !== contentFrom) return null;
  if (contentFrom === 'SOURCE') {
    return sourceDigestsOf({ folder, organizationSlug, root, secretKey, version: held });
  }

  const published = await versionFiles(organizationSlug, secretKey, held).catch(
    (error: unknown) => {
      if (error instanceof UsageError) return null;

      throw error;
    },
  );

  if (!published) return null;
  if (evidence === 'COMMIT') {
    if (comparisons.left === 0 || !held.commitSha) return null;

    comparisons.left -= 1;

    if (!(await folderMatches(root, held.commitSha, folder, published))) return null;
  }

  return new Map(published.map((file) => [file.path, file.sha256]));
}
