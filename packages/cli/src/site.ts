import {
  SdkSiteBundleDiff,
  SdkSiteBundleHistory,
} from './__generated__/operations.js';
import { graphql } from './api.js';
import { placeInRepository } from './base.js';
import { mapWithConcurrency } from './concurrency.js';
import { UsageError } from './errors.js';
import { completeHistory, gitIn, repositoryRoot, succeeds } from './git.js';
import { type MergeChoice, mergeWithLive } from './merge.js';
import { commitVersion, identityFor } from './pull.js';
import { readRecord, RECORD_FILE, recordFor, safeFolder } from './record.js';
import { syncLiveSite } from './sync.js';
import { versionContent } from './version-content.js';
import { liveVersion, recentVersions } from './versions.js';


export interface SiteIo {
  env: Record<string, string | undefined>;
  print: (line: string) => void;
}

export const SITE_USAGE = [
  'Usage: teachfluence site history --org <slug> [--limit <n>] [--json]',
  '       teachfluence site diff <a> <b> --org <slug> [--json]',
  '       teachfluence site pull <version|live> --org <slug> [--folder <dir>] [--branch <name>]',
  '                              [--route <path>] [--source]',
  '       teachfluence site merge <version> --org <slug> [--live <version>]',
  '                               [--take-live <files>] [--take-mine <files>]',
  '       teachfluence site sync --org <slug> [--route <path>]',
  '',
  '  history  One line per version, newest first: version, state, when it',
  '           was created (UTC), who made it, and what changed from the',
  '           version before it. --limit shows that many (1 to 100,',
  '           default 20).',
  '  diff     Every file that differs from version <a> to version <b>:',
  '           + added, - removed, ~ changed, with sizes before and after.',
  '           <a> and <b> are version numbers (7 or v7) or version ids.',
  '  pull     Bring a version into a new branch of this repository. Your',
  '           current branch and files are not touched, and nothing is pushed.',
  '           --folder names the folder the site lives in; it is only needed',
  '           the first time and is kept in teachfluence-site.json. --route',
  '           names the address when several versions are live. --source',
  '           takes the stored source even if it was not made from this folder.',
  '  merge    Make a new draft that holds a version and the live changes it',
  '           lacks. Files both changed are listed first; name a side for',
  '           each with --take-live or --take-mine, separated by commas.',
  '           Nothing is published. A site a build produces is refused.',
  '  sync     For GitHub Actions: keep one pull request open that brings the',
  '           live version into the repository while the repository lacks it.',
  '  --json   Print the result as JSON instead of text.',
  '',
  'Reads TEACHFLUENCE_SECRET_KEY (a tf_sk_… key that may view the site).',
  'Summaries are written by the server, in Turkish.',
].join('\n');

const DEFAULT_LIMIT = 20;

const MAX_LIMIT = 100;

const HISTORY_PAGE_SIZE = 50;

const SUMMARY_DIFFS_IN_FLIGHT = 4;

type DeployActor =
  | {
      __typename: 'DeployActorApiKey';
      kind: string;
      name: string | null;
    }
  | {
      __typename: 'DeployActorGitHub';
      authorName: string | null;
      commitMessage: string | null;
      commitSha: string | null;
      kind: string;
    }
  | {
      __typename: 'DeployActorMcpClient';
      clientId: string;
      clientName: string | null;
      kind: string;
    }
  | {
      __typename: 'DeployActorUser';
      isFormerMember: boolean;
      kind: string;
      name: string | null;
    };

interface DiffData {
  organization: { siteBundleDiff: SiteDiff | null } | null;
}

interface DiffFile {
  category: 'FILE' | 'IMAGE' | 'PAGE';
  change: 'ADDED' | 'CHANGED' | 'REMOVED';
  path: string;
  route: string | null;
  sizeAfter: number | null;
  sizeBefore: number | null;
}

type DiffState =
  | 'COMPUTED'
  | 'MANIFEST_MISSING'
  | 'MANIFEST_PENDING'
  | 'NOT_FINALIZED';

interface HistoryData {
  organization: {
    siteBundles: {
      edges: { node: SiteVersion }[];
      pageInfo: { endCursor: string | null; hasNextPage: boolean };
      totalCount: number;
    };
  } | null;
}

type SiteArgs =
  | {
      branch: string | null;
      folder: string | null;
      isSourceWanted: boolean;
      kind: 'pull';
      organizationSlug: string;
      route: string | null;
      version: number | 'live';
    }
  | { choices: MergeChoice[]; kind: 'merge'; liveVersion: number | null; organizationSlug: string; version: number }
  | { json: boolean; kind: 'diff'; organizationSlug: string; refs: [VersionRef, VersionRef] }
  | { json: boolean; kind: 'history'; limit: number; organizationSlug: string }
  | { kind: 'help' }
  | { kind: 'sync'; organizationSlug: string; route: string | null };

interface SiteDiff {
  addedCount: number;
  changedCount: number;
  files: DiffFile[];
  incompleteVersions: number[];
  removedCount: number;
  state: DiffState;
  summary: string | null;
}

interface SiteVersion {
  id: string;
  actor: DeployActor | null;
  checkStatus: 'FAIL' | 'PASS' | 'PENDING';
  createdAt: string;
  filesPurgedAt: string | null;
  isTaslak: boolean;
  servedClaims: { pathPattern: string; scope: string }[];
  status: 'ARCHIVED' | 'READY' | 'SCANNING' | 'UPLOADING';
  version: number;
}

type VersionRef = { id: string } | { version: number };

export async function runSiteCommand(argv: string[], io: SiteIo): Promise<void> {
  const args = parseSiteArgs(argv);

  if (args.kind === 'help') {
    io.print(SITE_USAGE);

    return;
  }

  const secretKey = readSecretKey(io.env);

  if (args.kind === 'pull') {
    await pullVersion(args, secretKey, io);

    return;
  }
  if (args.kind === 'merge') {
    await mergeWithLive(args, secretKey, io.print);

    return;
  }
  if (args.kind === 'sync') {
    await syncLiveSite(args.organizationSlug, secretKey, io, args.route);

    return;
  }
  if (args.kind === 'history') {
    await printHistory(args, secretKey, io);

    return;
  }

  await printDiff(args, secretKey, io);
}

const SUBCOMMAND_FLAGS = {
  diff: ['help', 'json', 'org'],
  history: ['help', 'json', 'limit', 'org'],
  merge: ['help', 'live', 'org', 'take-live', 'take-mine'],
  pull: ['branch', 'folder', 'help', 'org', 'route', 'source'],
  sync: ['help', 'org', 'route'],
};

function isSubcommand(value: string): value is keyof typeof SUBCOMMAND_FLAGS {
  return Object.hasOwn(SUBCOMMAND_FLAGS, value);
}

function versionNumber(raw: string): number | null {
  const ref = parseVersionNumberOrId(raw);

  return ref && 'version' in ref ? ref.version : null;
}

function choicesFrom(raw: string | undefined, take: MergeChoice['take']): MergeChoice[] {
  return (raw ?? '')
    .split(',')
    .map((file) => file.trim())
    .filter((file) => file !== '')
    .map((file) => ({ path: file, take }));
}

async function pullVersion(
  args: Extract<SiteArgs, { kind: 'pull' }>,
  secretKey: string,
  io: SiteIo,
): Promise<void> {
  const root = await repositoryRoot(process.cwd());

  if (!root) throw new UsageError('site pull works inside a git repository.');

  const git = gitIn(root);

  if ((await git('status', '--porcelain')) !== '') {
    throw new UsageError('This repository has uncommitted changes. Commit or stash them, then pull again.');
  }

  const written = await readRecord(root);
  const folder = args.folder ? safeFolder(args.folder) : written?.folder;

  if (!folder) {
    throw new UsageError('Say which folder the site lives in: --folder site');
  }

  const { organizationId, versions } = await recentVersions(args.organizationSlug, secretKey);
  const record = written && recordFor(written, organizationId);
  const version =
    args.version === 'live'
      ? liveVersion(versions, args.route)
      : versions.find((entry) => entry.version === args.version);

  if (!version) {
    throw new UsageError(
      args.version === 'live'
        ? 'No version is live.'
        : `No version v${args.version} in ${args.organizationSlug}. Run \`teachfluence site history --org ${args.organizationSlug}\` to list them.`,
    );
  }

  const branch = args.branch ?? `teachfluence/site-v${version.version}`;

  if (await succeeds(git('rev-parse', '--verify', '--quiet', `refs/heads/${branch}`))) {
    throw new UsageError(`Branch ${branch} exists already. Delete it or pass another name with --branch.`);
  }

  await git('check-ref-format', `refs/heads/${branch}`).catch(() => {
    throw new UsageError(`"${branch}" is not a valid branch name.`);
  });
  await completeHistory(root);

  const headSha = await git('rev-parse', 'HEAD');
  const content = await versionContent(args.organizationSlug, secretKey, version, {
    folder,
    isSourceWanted: args.isSourceWanted,
    print: io.print,
    readsSource: true,
  });
  const place = await placeInRepository({
    contentFrom: content.from,
    folder,
    headSha,
    organizationId,
    organizationSlug: args.organizationSlug,
    record,
    root,
    secretKey,
    version,
    versions,
  });

  if (place.kind === 'HELD') {
    throw new UsageError(
      `v${version.version} is already in this repository, so there is nothing to bring in. To go back to it, use git.`,
    );
  }

  const outcome = await commitVersion({
    bases: place.bases,
    content,
    folder,
    headSha,
    identity: await identityFor(root),
    organizationId,
    record,
    root,
    undoes: place.undoes,
    version,
  });

  await git('update-ref', `refs/heads/${branch}`, outcome.commit, '0'.repeat(outcome.commit.length));

  io.print(
    content.from === 'SOURCE'
      ? `v${version.version} is on branch ${branch}: ${content.files.length} files of the source stored with it, in ${folder}/.`
      : `v${version.version} is on branch ${branch}: its ${content.files.length} published files, in ${folder}/. ${version.source ? 'Its source was not used.' : 'No source was stored with this version.'}`,
  );

  if (!outcome.isBaseKnown) {
    io.print(
      'It is not known which version this one was started from, so the branch may also undo newer work in that folder. Read the difference closely before merging.',
    );
  }
  if (place.undoes !== null) {
    io.print(`The site was rolled back from v${place.undoes}. This branch undoes v${place.undoes} here too.`);
  }
  if (outcome.conflicts.length > 0) {
    io.print(
      [
        'These files changed here too. The branch holds the version from the site, so combine them before you merge:',
        ...outcome.conflicts.map((file) => `  ${folder}/${file}`),
        `When everything from v${version.version} is in, set "lastPulledVersion": ${version.version} in ${RECORD_FILE}. Until then a deploy from here stops.`,
      ].join('\n'),
    );
  }

  io.print(`Your current branch was not changed. Next: git diff HEAD ${branch}, then open a pull request.`);
}

function parseSiteArgs(argv: string[]): SiteArgs {
  const [subcommand, ...rest] = argv;

  if (subcommand === undefined || subcommand === '--help' || subcommand === 'help') {
    return { kind: 'help' };
  }
  if (!isSubcommand(subcommand)) {
    throw new UsageError(`Unknown site command "${subcommand}".\n\n${SITE_USAGE}`);
  }

  const knownFlags = SUBCOMMAND_FLAGS[subcommand];
  const flags = new Map<string, string>();
  const positionals: string[] = [];

  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index];

    if (!token.startsWith('--')) {
      positionals.push(token);

      continue;
    }

    const name = token.slice(2);

    if (!knownFlags.includes(name)) {
      throw new UsageError(
        `Unknown option "${token}" for site ${subcommand}. Known options: ${knownFlags
          .map((known) => `--${known}`)
          .join(', ')}.`,
      );
    }
    if (name === 'help' || name === 'json' || name === 'source') {
      flags.set(name, 'true');

      continue;
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith('--')) {
      throw new UsageError(`Option "${token}" needs a value.`);
    }

    flags.set(name, value);
    index += 1;
  }

  if (flags.get('help') === 'true') return { kind: 'help' };

  const organizationSlug = flags.get('org');

  if (!organizationSlug) throw new UsageError('Missing required --org <slug>.');

  const json = flags.get('json') === 'true';

  if (subcommand === 'history') {
    if (positionals.length > 0) {
      throw new UsageError(`site history takes no arguments (got "${positionals.join(' ')}").`);
    }

    return { json, kind: 'history', limit: parseLimit(flags.get('limit')), organizationSlug };
  }
  if (subcommand === 'sync') {
    if (positionals.length > 0) {
      throw new UsageError(`site sync takes no arguments (got "${positionals.join(' ')}").`);
    }

    return { kind: 'sync', organizationSlug, route: flags.get('route') ?? null };
  }
  if (subcommand === 'merge') {
    const version = positionals.length === 1 ? versionNumber(positionals[0]) : null;
    const live = flags.get('live');
    const liveVersion = live === undefined ? null : versionNumber(live);

    if (version === null || (live !== undefined && liveVersion === null)) {
      throw new UsageError('site merge needs one version number: teachfluence site merge <version> --org <slug>.');
    }

    return {
      choices: [
        ...choicesFrom(flags.get('take-live'), 'LIVE'),
        ...choicesFrom(flags.get('take-mine'), 'MINE'),
      ],
      kind: 'merge',
      liveVersion,
      organizationSlug,
      version,
    };
  }
  if (subcommand === 'pull') {
    const [wanted] = positionals;
    const ref = wanted === undefined ? null : parseVersionNumberOrId(wanted);

    if (positionals.length !== 1 || !ref || (wanted !== 'live' && !('version' in ref))) {
      throw new UsageError('site pull needs one version: teachfluence site pull <version|live> --org <slug>.');
    }

    return {
      branch: flags.get('branch') ?? null,
      folder: flags.get('folder') ?? null,
      isSourceWanted: flags.has('source'),
      kind: 'pull',
      organizationSlug,
      route: flags.get('route') ?? null,
      version: 'version' in ref ? ref.version : 'live',
    };
  }
  if (positionals.length !== 2) {
    throw new UsageError('site diff needs two versions: teachfluence site diff <a> <b> --org <slug>.');
  }

  const refs: [VersionRef, VersionRef] = [parseVersionNumberOrId(positionals[0]), parseVersionNumberOrId(positionals[1])];

  if (refLabel(refs[0]) === refLabel(refs[1])) {
    throw new UsageError('site diff needs two different versions.');
  }

  return { json, kind: 'diff', organizationSlug, refs };
}

function parseLimit(raw: string | undefined): number {
  if (raw === undefined) return DEFAULT_LIMIT;

  const limit = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;

  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    throw new UsageError(`--limit must be a whole number from 1 to ${MAX_LIMIT} (got "${raw}").`);
  }

  return limit;
}

function parseVersionNumberOrId(raw: string): VersionRef {
  const match = /^v?(\d+)$/i.exec(raw);

  return match ? { version: Number(match[1]) } : { id: raw };
}

function refLabel(ref: VersionRef): string {
  return 'version' in ref ? `v${ref.version}` : ref.id;
}

function readSecretKey(env: Record<string, string | undefined>): string {
  const secretKey = env.TEACHFLUENCE_SECRET_KEY;

  if (!secretKey) {
    throw new UsageError(
      'Set TEACHFLUENCE_SECRET_KEY (a tf_sk_… key that may view the site). Passing it as a flag would leak it into shell history and the process list.',
    );
  }
  if (!secretKey.startsWith('tf_sk_')) {
    throw new UsageError('Reading site versions needs a SECRET key (tf_sk_…).');
  }

  return secretKey;
}

async function collectVersionsNewestFirst(
  organizationSlug: string,
  secretKey: string,
  done: (versions: SiteVersion[]) => boolean,
  pageSize: number,
): Promise<{ totalCount: number; versions: SiteVersion[] }> {
  const versions: SiteVersion[] = [];
  let after: string | null = null;
  let totalCount = 0;

  for (;;) {
    const data: HistoryData = await graphql<HistoryData>(
      SdkSiteBundleHistory.id,
      { after, first: pageSize, slug: organizationSlug },
      secretKey,
    );

    if (!data.organization) {
      throw new UsageError(`No organization found for --org ${organizationSlug}.`);
    }

    const { edges, pageInfo } = data.organization.siteBundles;

    totalCount = data.organization.siteBundles.totalCount;
    versions.push(...edges.map((edge) => edge.node));

    if (done(versions) || !pageInfo.hasNextPage || !pageInfo.endCursor) {
      return { totalCount, versions };
    }

    after = pageInfo.endCursor;
  }
}

async function fetchDiff(
  organizationSlug: string,
  secretKey: string,
  from: SiteVersion,
  to: SiteVersion,
): Promise<SiteDiff | null> {
  const data = await graphql<DiffData>(
    SdkSiteBundleDiff.id,
    { fromBundleId: from.id, slug: organizationSlug, toBundleId: to.id },
    secretKey,
  );

  return data.organization?.siteBundleDiff ?? null;
}

async function printHistory(
  args: Extract<SiteArgs, { kind: 'history' }>,
  secretKey: string,
  io: SiteIo,
): Promise<void> {
  const wantedWithPredecessor = args.limit + 1;
  const { totalCount, versions } = await collectVersionsNewestFirst(
    args.organizationSlug,
    secretKey,
    (collected) => collected.length >= wantedWithPredecessor,
    Math.min(wantedWithPredecessor, MAX_LIMIT),
  );
  const shown = versions.slice(0, args.limit);
  const diffs = new Map<string, SiteDiff | null>();

  await mapWithConcurrency(shown, SUMMARY_DIFFS_IN_FLIGHT, async (version) => {
    const predecessor = versions[versions.indexOf(version) + 1];

    if (predecessor) {
      diffs.set(
        version.id,
        await fetchDiff(args.organizationSlug, secretKey, predecessor, version).catch(
          () => null,
        ),
      );
    }
  });

  const rows = shown.map((version, index) => {
    const predecessor = versions[index + 1];
    const diff = diffs.get(version.id) ?? null;

    return {
      actorLabel: formatActor(version.actor),
      change: predecessor
        ? {
            addedCount: diff?.addedCount ?? null,
            changedCount: diff?.changedCount ?? null,
            fromVersion: predecessor.version,
            incompleteVersions: diff?.incompleteVersions ?? [],
            removedCount: diff?.removedCount ?? null,
            state: diff?.state ?? null,
            summary: diff?.summary ?? null,
          }
        : null,
      changeLabel: predecessor ? summaryLabel(diff) : 'first version',
      stateLabel: currentStateLabel(version),
      version,
    };
  });

  if (args.json) {
    io.print(
      JSON.stringify(
        {
          organization: args.organizationSlug,
          totalCount,
          versions: rows.map((row) => ({
            ...row.version,
            actorLabel: row.actorLabel,
            change: row.change,
            stateLabel: row.stateLabel,
          })),
        },
        null,
        2,
      ),
    );

    return;
  }
  if (rows.length === 0) {
    io.print(
      `No versions found for ${args.organizationSlug}. A key without permission to view the site also sees none.`,
    );

    return;
  }

  const table = [
    ['VERSION', 'STATE', 'CREATED (UTC)', 'BY', 'CHANGES'],
    ...rows.map((row) => [
      `v${row.version.version}`,
      row.stateLabel,
      formatDate(row.version.createdAt),
      row.actorLabel,
      row.changeLabel,
    ].map(withoutControlCharacters)),
  ];
  const widths = table[0].map((_, column) =>
    Math.max(...table.map((cells) => cells[column].length)),
  );

  for (const cells of table) {
    io.print(
      cells
        .map((cell, column) => (column === cells.length - 1 ? cell : cell.padEnd(widths[column])))
        .join('  '),
    );
  }

  if (totalCount > rows.length) {
    io.print(`\nShowing ${rows.length} of ${totalCount} versions. Use --limit to see more.`);
  }
}

async function printDiff(
  args: Extract<SiteArgs, { kind: 'diff' }>,
  secretKey: string,
  io: SiteIo,
): Promise<void> {
  const [fromRef, toRef] = args.refs;
  const find = (versions: SiteVersion[], ref: VersionRef) =>
    versions.find((version) =>
      'version' in ref ? version.version === ref.version : version.id === ref.id,
    );
  const lowestWantedVersion = args.refs.every((ref) => 'version' in ref)
    ? Math.min(...args.refs.map((ref) => ('version' in ref ? ref.version : 0)))
    : null;

  const { versions } = await collectVersionsNewestFirst(
    args.organizationSlug,
    secretKey,
    (collected) =>
      (find(collected, fromRef) !== undefined && find(collected, toRef) !== undefined) ||
      (lowestWantedVersion !== null && (collected.at(-1)?.version ?? lowestWantedVersion) < lowestWantedVersion),
    HISTORY_PAGE_SIZE,
  );

  const notFound = (ref: VersionRef) =>
    new UsageError(
      `No version ${refLabel(ref)} in ${args.organizationSlug}. Run \`teachfluence site history --org ${args.organizationSlug}\` to list them.`,
    );
  const from = find(versions, fromRef);

  if (!from) throw notFound(fromRef);

  const to = find(versions, toRef);

  if (!to) throw notFound(toRef);

  const diff = await fetchDiff(args.organizationSlug, secretKey, from, to);

  if (!diff) {
    throw new Error(
      `The API did not compare v${from.version} and v${to.version}; check that this key may view the site.`,
    );
  }
  if (args.json) {
    io.print(
      JSON.stringify(
        {
          organization: args.organizationSlug,
          ...diff,
          from: { id: from.id, version: from.version },
          to: { id: to.id, version: to.version },
        },
        null,
        2,
      ),
    );

    return;
  }

  const heading = `v${from.version} → v${to.version}`;

  if (diff.state !== 'COMPUTED') {
    io.print(`${heading}: ${notComparedLabel(diff)}`);

    return;
  }

  io.print(`${heading}: ${withoutControlCharacters(diff.summary ?? 'no summary')}`);
  io.print(`${diff.addedCount} added, ${diff.changedCount} changed, ${diff.removedCount} removed`);

  if (diff.files.length === 0) return;

  io.print('');

  const pathWidth = Math.max(
    ...diff.files.map((file) => fileLabel(file).length),
  );

  for (const file of diff.files) {
    io.print(
      `${CHANGE_SYMBOL[file.change]} ${fileLabel(file).padEnd(pathWidth)}  ${formatBytes(file.sizeBefore)} → ${formatBytes(file.sizeAfter)}`,
    );
  }
}

const CHANGE_SYMBOL: Record<DiffFile['change'], string> = {
  ADDED: '+',
  CHANGED: '~',
  REMOVED: '-',
};

function fileLabel(file: DiffFile): string {
  const path = withoutControlCharacters(file.path);

  return file.route ? `${path} (${withoutControlCharacters(file.route)})` : path;
}

function withoutControlCharacters(text: string): string {
  return [...text]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;

      return code >= 0x20 && (code < 0x7F || code > 0x9F);
    })
    .join('');
}

function versionsLabel(diff: SiteDiff): string {
  return diff.incompleteVersions.map((version) => `v${version}`).join(' and ') || 'a version';
}

function notComparedLabel(diff: SiteDiff): string {
  switch (diff.state) {
    case 'MANIFEST_MISSING': {
      return `cannot be compared: ${versionsLabel(diff)} was deleted before its file list was recorded.`;
    }
    case 'MANIFEST_PENDING': {
      return `not compared yet: the file list of ${versionsLabel(diff)} is still being recorded. Try again later.`;
    }
    case 'NOT_FINALIZED': {
      return `not compared yet: ${versionsLabel(diff)} is still uploading or being checked.`;
    }
    default: {
      return `not compared (${diff.state}).`;
    }
  }
}

function summaryLabel(diff: SiteDiff | null): string {
  if (!diff) return 'summary unavailable';

  switch (diff.state) {
    case 'COMPUTED': {
      return diff.summary ?? 'summary unavailable';
    }
    case 'MANIFEST_MISSING': {
      return 'summary unavailable (file list missing)';
    }
    case 'MANIFEST_PENDING': {
      return 'summary pending';
    }
    case 'NOT_FINALIZED': {
      return 'summary pending (not finalized)';
    }
    default: {
      return 'summary unavailable';
    }
  }
}

function currentStateLabel(version: SiteVersion): string {
  if (version.servedClaims.length > 0) {
    return version.status === 'ARCHIVED' ? 'archived' : 'live';
  }
  if (version.status === 'UPLOADING') return 'uploading';
  if (version.status === 'SCANNING' || version.checkStatus === 'PENDING') return 'checking';
  if (version.checkStatus === 'FAIL') return 'check failed';
  if (version.filesPurgedAt) return 'files purged';
  if (version.status === 'ARCHIVED') return 'archived';
  if (version.isTaslak) return 'draft';

  return 'not live';
}

export function formatActor(actor: DeployActor | null): string {
  if (!actor) return '—';

  switch (actor.__typename) {
    case 'DeployActorApiKey': {
      return actor.name ? `API key ${actor.name}` : 'API key';
    }
    case 'DeployActorGitHub': {
      return actor.commitSha ? `GitHub ${actor.commitSha.slice(0, 7)}` : 'GitHub';
    }
    case 'DeployActorMcpClient': {
      return `MCP ${actor.clientName ?? actor.clientId}`;
    }
    case 'DeployActorUser': {
      return actor.isFormerMember ? 'former member' : (actor.name ?? 'team member');
    }
    default: {
      return '—';
    }
  }
}

function formatDate(iso: string): string {
  const date = new Date(iso);

  if (Number.isNaN(date.getTime())) return iso;

  const text = date.toISOString();

  return `${text.slice(0, 10)} ${text.slice(11, 16)} UTC`;
}

function formatBytes(bytes: number | null): string {
  if (bytes === null) return '—';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;

  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
