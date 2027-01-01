import { type PlaceInRepository, placeInRepository } from './base.js';
import { UsageError } from './errors.js';
import { completeHistory, gitIn, repositoryRoot } from './git.js';
import {
  type PullOutcome,
  BOT_IDENTITY,
  commitVersion,
  folderMatches,
  VERSION_TRAILER,
} from './pull.js';
import { type SiteRecord, readRecord, RECORD_FILE, recordFor } from './record.js';
import { versionContent } from './version-content.js';
import { type SiteVersionSummary, liveVersion, recentVersions, versionFiles } from './versions.js';

export const SYNC_BRANCH = 'teachfluence/site-live';

const PERMISSION_HELP =
  'GitHub does not let this workflow open pull requests. Turn on "Allow GitHub Actions to create and approve pull requests" under Settings › Actions › General › Workflow permissions, then run the workflow again.';

export interface SyncIo {
  env: Record<string, string | undefined>;
  print: (line: string) => void;
  fetch?: typeof fetch;
}

interface PullRequest {
  html_url: string;
  number: number;
  head?: { sha: string };
  merged_at?: string | null;
}

class GitHubRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

function gitHubApi(io: SyncIo, repository: string, token: string) {
  const base = `${io.env.GITHUB_API_URL ?? 'https://api.github.com'}/repos/${repository}`;

  return async <T>(method: string, route: string, body?: object): Promise<T> => {
    const response = await (io.fetch ?? fetch)(`${base}${route}`, {
      body: body ? JSON.stringify(body) : undefined,
      headers: {
        accept: 'application/vnd.github+json',
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-github-api-version': '2022-11-28',
      },
      method,
    });
    const text = await response.text();

    if (!response.ok) {
      const { message } = (text.startsWith('{') ? JSON.parse(text) : {}) as { message?: string };

      throw new GitHubRequestError(response.status, message ?? `HTTP ${response.status}`);
    }

    return (text === '' ? null : JSON.parse(text)) as T;
  };
}

const MAX_LISTED_CONFLICTS = 50;

function requestBody(
  live: SiteVersionSummary,
  outcome: PullOutcome,
  record: SiteRecord,
  undoes: number | null,
): string {
  const listed = outcome.conflicts.slice(0, MAX_LISTED_CONFLICTS);
  const hidden = outcome.conflicts.length - listed.length;

  return [
    `Version v${live.version} is live on the site and is not in this repository yet. This pull request brings it in.`,
    `It contains the published files of that version, in \`${record.folder}\`. If this repository builds the site from other files, carry the change over to them as well.`,
    ...(live.source
      ? [`The source of this version is stored too. Somebody who manages the site can bring it in with \`teachfluence site pull ${live.version}\` or download it in the admin panel.`]
      : []),
    ...(outcome.isBaseKnown
      ? []
      : ['It is not known which version this one was started from. The changes below may also undo newer work in that folder, so read them closely.']),
    ...(outcome.conflicts.length > 0
      ? [
          [
            '**These files changed here and on the site. This pull request holds the version from the site, so merging it as it is undoes the change made here:**',
            ...listed.map((file) => `- \`${record.folder}/${file}\``),
            ...(hidden > 0 ? [`- and ${hidden} more`] : []),
          ].join('\n'),
          `Combine them in this branch. When everything from the site is in, set \`"lastPulledVersion": ${live.version}\` in \`${RECORD_FILE}\` in the same branch. Until then a deploy from here stops, because it would remove work from the site.`,
        ]
      : undoes === null
        ? ['Review the changes and merge. The next publish from this repository then contains both.']
        : [`The site was rolled back from v${undoes} to v${live.version}. Merging this undoes v${undoes} here too, so the next publish does not bring it back. Close the pull request if you want to keep v${undoes}.`]),
    'The Teachfluence workflow keeps this pull request up to date and closes it when there is nothing left to bring in. It never merges, and it stops touching the branch once you commit to it.',
  ].join('\n\n');
}

interface RemoteBranch {
  hasPeoplesCommits: boolean;
  sha: string;
  version: string | null;
}

async function readRemoteBranch(root: string, headSha: string): Promise<RemoteBranch | null> {
  const git = gitIn(root);
  const sha = (await git('ls-remote', 'origin', `refs/heads/${SYNC_BRANCH}`)).split('\t')[0];

  if (!sha) return null;

  await git('fetch', '--quiet', 'origin', `+refs/heads/${SYNC_BRANCH}:refs/remotes/origin/${SYNC_BRANCH}`);

  const commits = (
    await git(
      'log',
      `--format=%ce%x09%(trailers:key=${VERSION_TRAILER},valueonly,separator=%x2C)%x00`,
      sha,
      `^${headSha}`,
    )
  )
    .split('\0')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .map((line) => line.split('\t'));

  return {
    hasPeoplesCommits: commits.some(
      ([email, version]) => email !== BOT_IDENTITY.email || !version,
    ),
    sha,
    version: commits[0]?.[1] ?? null,
  };
}

export async function syncLiveSite(
  organizationSlug: string,
  secretKey: string,
  io: SyncIo,
  route: string | null = null,
): Promise<void> {
  const root = await repositoryRoot(process.cwd());
  const token = io.env.GITHUB_TOKEN;
  const repository = io.env.GITHUB_REPOSITORY;

  if (!root || !token || !repository) {
    throw new UsageError(
      'site sync runs inside GitHub Actions, with GITHUB_TOKEN set. To bring a version in by hand, use teachfluence site pull.',
    );
  }

  const written = await readRecord(root);

  if (!written) {
    throw new UsageError(
      `Add ${RECORD_FILE} at the root of the repository, with the folder the site lives in: { "folder": "site" }`,
    );
  }

  await completeHistory(root);

  const api = gitHubApi(io, repository, token);
  const git = gitIn(root);
  const headSha = await git('rev-parse', 'HEAD');
  const { default_branch: baseBranch } = await api<{ default_branch: string }>('GET', '');

  if (io.env.GITHUB_REF_NAME && io.env.GITHUB_REF_NAME !== baseBranch) {
    throw new UsageError(
      `site sync compares the site with ${baseBranch}, but this run checked out ${io.env.GITHUB_REF_NAME}. Run the workflow on ${baseBranch}.`,
    );
  }

  const { organizationId, versions } = await recentVersions(organizationSlug, secretKey);
  const record = recordFor(written, organizationId);

  if (versions.length === 0) {
    throw new UsageError(
      `This key sees no version of ${organizationSlug}. Check that it belongs to that organization and has the "Read the published site" scope.`,
    );
  }

  const live = liveVersion(versions, route);
  const head = encodeURIComponent(`${repository.split('/')[0]}:${SYNC_BRANCH}`);
  const [open] = await api<PullRequest[]>(
    'GET',
    `/pulls?state=open&base=${encodeURIComponent(baseBranch)}&head=${head}`,
  );
  const remote = await readRemoteBranch(root, headSha);
  const placeOf = async (version: SiteVersionSummary): Promise<PlaceInRepository> => {
    const found = await placeInRepository({
      contentFrom: 'PUBLISHED',
      folder: record.folder,
      headSha,
      organizationId,
      organizationSlug,
      record,
      root,
      secretKey,
      version,
      versions,
    });

    if (found.kind === 'HELD') return found;

    const files = await versionFiles(organizationSlug, secretKey, version);

    return (await folderMatches(root, headSha, record.folder, files)) ? { kind: 'HELD' } : found;
  };
  const place = live && (await placeOf(live));

  if (!live || place?.kind !== 'MISSING') {
    if (!open) {
      io.print('The repository contains what is live. Nothing to do.');

      return;
    }

    const reason = live
      ? `v${live.version} is live now and is already in \`${baseBranch}\`, so there is nothing left to bring in.`
      : 'No version is live from this site, so there is nothing to bring in.';

    if (remote?.hasPeoplesCommits) {
      await commentOnce(api, open, `included-${live?.version ?? 'none'}`, `${reason} This branch has your commits, so the pull request stays open. Merge it or close it yourself.`);
      io.print(`${open.html_url} has commits by people, so it was left open.`);

      return;
    }

    await api('POST', `/issues/${open.number}/comments`, { body: reason });
    await api('PATCH', `/pulls/${open.number}`, { state: 'closed' });

    if (remote) {
      await git('push', '--quiet', `--force-with-lease=refs/heads/${SYNC_BRANCH}:${remote.sha}`, 'origin', `:refs/heads/${SYNC_BRANCH}`);
    }

    io.print(`Closed ${open.html_url}: nothing left to bring in.`);

    return;
  }

  const holdsLive = remote?.version === String(live.version);

  if (remote?.hasPeoplesCommits) {
    if (!open) {
      io.print(`::warning title=Branch left alone::${SYNC_BRANCH} has commits by people and no open pull request, so it was not changed. Open a pull request from it, or delete the branch.`);
    } else if (await branchHolds(root, remote.sha, live)) {
      io.print(`${open.html_url} already brings in v${live.version}.`);
    } else {
      await commentOnce(api, open, `v${live.version}`, `v${live.version} is live on the site now. This branch has your commits, so it was not changed. Run \`teachfluence site pull ${live.version}\` to bring that version into a branch of its own, or merge this one first.`);
      io.print(`${open.html_url} has commits by people, so it was left as it is.`);
    }

    return;
  }
  if (open && holdsLive) {
    io.print(`${open.html_url} already brings in v${live.version}.`);

    return;
  }
  if (remote && holdsLive) {
    const [closed] = await api<PullRequest[]>(
      'GET',
      `/pulls?state=closed&sort=updated&direction=desc&per_page=1&base=${encodeURIComponent(baseBranch)}&head=${head}`,
    );

    if (closed && !closed.merged_at && closed.head?.sha === remote.sha) {
      io.print(`${closed.html_url} was closed by hand, so v${live.version} is not offered again. The next publish opens a new pull request.`);

      return;
    }
  }

  const outcome = await commitVersion({
    bases: place.bases,
    content: await versionContent(organizationSlug, secretKey, live, { fetch: io.fetch }),
    folder: record.folder,
    headSha,
    identity: BOT_IDENTITY,
    organizationId,
    record,
    root,
    undoes: place.undoes,
    version: live,
  });

  const isPushed =
    remote !== null &&
    holdsLive &&
    (await git('rev-parse', `${remote.sha}^`)) === headSha;

  if (!isPushed) {
    await git(
      'push',
      '--quiet',
      `--force-with-lease=refs/heads/${SYNC_BRANCH}:${remote?.sha ?? ''}`,
      'origin',
      `${outcome.commit}:refs/heads/${SYNC_BRANCH}`,
    );
  }

  const text = {
    body: requestBody(live, outcome, record, place.undoes),
    title: `Bring the live site (v${live.version}) into the repository`,
  };

  if (open) {
    await api('PATCH', `/pulls/${open.number}`, text);
    io.print(`Updated ${open.html_url} to v${live.version}.`);

    return;
  }

  try {
    const created = await api<PullRequest>('POST', '/pulls', {
      ...text,
      base: baseBranch,
      head: SYNC_BRANCH,
    });

    io.print(`Opened ${created.html_url} for v${live.version}.`);
  } catch (error) {
    if (error instanceof GitHubRequestError && (error.status === 403 || error.status === 422)) {
      io.print(`::warning title=Pull request not opened::${PERMISSION_HELP} The branch ${SYNC_BRANCH} is pushed; you can open the pull request by hand. GitHub said: ${error.message}`);

      return;
    }

    throw error;
  }
}

async function branchHolds(
  root: string,
  sha: string,
  live: SiteVersionSummary,
): Promise<boolean> {
  const trailers = await gitIn(root)(
    'log', '-50', `--format=%(trailers:key=${VERSION_TRAILER},valueonly)`, sha,
  );

  return trailers.split('\n').some((line) => line.trim() === String(live.version));
}

async function commentOnce(
  api: ReturnType<typeof gitHubApi>,
  open: PullRequest,
  topic: string,
  text: string,
): Promise<void> {
  const marker = `<!-- teachfluence-site-${topic} -->`;
  const comments = await api<{ body?: string }[]>(
    'GET',
    `/issues/${open.number}/comments?per_page=100`,
  );

  if (comments.some((comment) => comment.body?.includes(marker))) return;

  await api('POST', `/issues/${open.number}/comments`, { body: `${marker}\n${text}` });
}
