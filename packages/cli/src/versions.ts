import { SdkSiteVersionFiles, SdkSiteVersions } from './__generated__/operations.js';
import { graphql } from './api.js';
import { UsageError } from './errors.js';
import { type GitSource, completeHistory } from './git.js';
import { isHeldByCommit, parentsOf } from './held.js';
import { type SiteRecord, RECORD_FILE } from './record.js';

const VERSIONS_PAGE_SIZE = 50;

const MAX_VERSION_PAGES = 4;

const FILES_PAGE_SIZE = 100;

const MAX_INCLUDED_VERSIONS = 99;

export interface IncludedVersion {
  source: 'COMMIT' | 'RECORD_FILE';
  version: number;
}

export interface SiteVersionFile {
  downloadUrl: string | null;
  isAvailable: boolean;
  path: string;
  sha256: string;
  size: number;
}

export interface SiteVersionSummary {
  id: string;
  builtOn: { version: number }[];
  checkStatus: string;
  commitSha: string | null;
  hasUncommittedChanges: boolean;
  lastActivatedAt: string | null;
  servedClaims: { pathPattern: string; scope: string }[];
  source: { fileCount: number } | null;
  sourceLabel: string | null;
  status: string;
  version: number;
}

export async function recentVersions(
  organizationSlug: string,
  secretKey: string,
): Promise<{ organizationId: string; versions: SiteVersionSummary[] }> {
  const versions: SiteVersionSummary[] = [];
  let after: string | null = null;

  for (let page = 1; ; page += 1) {
    const data: { organization: { id: string; siteBundles: Page<SiteVersionSummary> } | null } =
      await graphql(
        SdkSiteVersions.id,
        { after, first: VERSIONS_PAGE_SIZE, slug: organizationSlug },
        secretKey,
      );

    if (!data.organization) {
      throw new UsageError(`No organization found for --org ${organizationSlug}.`);
    }

    const { edges, pageInfo } = data.organization.siteBundles;

    versions.push(...edges.map((edge) => edge.node));

    if (!pageInfo.hasNextPage || !pageInfo.endCursor || page === MAX_VERSION_PAGES) {
      return { organizationId: data.organization.id, versions };
    }

    after = pageInfo.endCursor;
  }
}

export async function versionFiles(
  organizationSlug: string,
  secretKey: string,
  version: SiteVersionSummary,
): Promise<SiteVersionFile[]> {
  const files: SiteVersionFile[] = [];
  let after: string | null = null;

  for (;;) {
    const data: {
      organization: {
        siteBundle: {
          files: Page<SiteVersionFile> & { state: string; totalCount: number };
        } | null;
      } | null;
    } = await graphql(
      SdkSiteVersionFiles.id,
      { id: version.id, after, first: FILES_PAGE_SIZE, slug: organizationSlug },
      secretKey,
    );
    const list = data.organization?.siteBundle?.files;

    if (!list || list.state !== 'COMPUTED') {
      throw new UsageError(
        `The files of v${version.version} cannot be downloaded (${list?.state ?? 'not readable with this key'}).`,
      );
    }

    files.push(...list.edges.map((edge) => edge.node));

    if (!list.pageInfo.hasNextPage || !list.pageInfo.endCursor) {
      if (files.length !== list.totalCount) {
        throw new Error(`Listed ${files.length} of ${list.totalCount} files of v${version.version}. Try again.`);
      }

      return files;
    }

    after = list.pageInfo.endCursor;
  }
}

export function liveVersion(
  versions: readonly SiteVersionSummary[],
  route: string | null,
): SiteVersionSummary | null {
  const live = versions.filter((version) => isLive(version));

  if (route !== null) {
    const pattern = route.replaceAll(/^\/+|\/+$/g, '');

    const serving = live.find((version) =>
      version.servedClaims.some((claim) => claim.pathPattern === pattern),
    );

    if (!serving) throw new UsageError(`No version is live at /${pattern}, so nothing was changed.`);

    return serving;
  }
  if (live.length > 1) {
    const addresses = live.map(
      (version) =>
        `v${version.version} at ${version.servedClaims.map((claim) => `/${claim.pathPattern}`).join(', ')}`,
    );

    throw new UsageError(
      `Several versions are live: ${addresses.join('; ')}. Name the address this repository serves, such as --route /docs or --route /.`,
    );
  }
  if (live.length === 0 && versions.length >= MAX_VERSION_PAGES * VERSIONS_PAGE_SIZE) {
    throw new Error('The live version is not among the newest versions, so nothing was compared.');
  }

  return live[0] ?? null;
}

interface Page<Node> {
  edges: { node: Node }[];
  pageInfo: { endCursor: string | null; hasNextPage: boolean };
}

export const isLive = (version: SiteVersionSummary) => version.servedClaims.length > 0;

export async function includedVersions(params: {
  deployedFolder: string;
  organizationId: string;
  record: SiteRecord | null;
  source: GitSource;
  versions: readonly SiteVersionSummary[];
  warn: (line: string) => void;
}): Promise<IncludedVersion[]> {
  const { record, source, versions } = params;
  const withCommit = versions
    .filter(
      (version) =>
        version.commitSha !== null &&
        !version.hasUncommittedChanges &&
        version.checkStatus === 'PASS' &&
        (version.status === 'READY' || version.status === 'ARCHIVED'),
    )
    .sort((a, b) => Number(isLive(b)) - Number(isLive(a)) || b.version - a.version);

  if (withCommit.length > 0 && !(await completeHistory(source.root))) {
    params.warn(
      'This checkout has no full history, so the versions it was built on may not be recognized. In GitHub Actions, set fetch-depth: 0 on actions/checkout.',
    );
  }

  const included: IncludedVersion[] = [];

  const parents = parentsOf(versions);

  for (const candidate of withCommit) {
    if (included.length >= MAX_INCLUDED_VERSIONS) break;
    if (
      await isHeldByCommit({
        headSha: source.commitSha,
        organizationId: params.organizationId,
        parents,
        root: source.root,
        version: candidate,
      })
    ) {
      included.push({ source: 'COMMIT', version: candidate.version });
    }
  }

  if (record?.lastPulledVersion) {
    if (
      record.lastPulledFrom === 'SOURCE' ||
      record.folder === params.deployedFolder
    ) {
      included.push({ source: 'RECORD_FILE', version: record.lastPulledVersion });
    } else {
      params.warn(
        `${RECORD_FILE} says the published files of v${record.lastPulledVersion} are in ${record.folder}, but this deploy publishes ${params.deployedFolder}. Its changes are only on the site if they are in your source too. When they are, set "lastPulledFrom" to "SOURCE" and commit.`,
      );
    }
  }

  return included;
}
