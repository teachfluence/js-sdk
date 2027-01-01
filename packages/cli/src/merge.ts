import { SdkMergeLiveSiteBundle, SdkOrganizationIdBySlug } from './__generated__/operations.js';
import { graphql } from './api.js';
import { UsageError } from './errors.js';
import { recentVersions } from './versions.js';

const MAX_LISTED_FILES = 50;

export interface MergeChoice {
  path: string;
  take: 'LIVE' | 'MINE';
}

type ConflictReason = 'BOTH_CHANGED' | 'DELETED_IN_LIVE' | 'DELETED_IN_MINE' | 'SITE_SETTINGS';

const REASONS: Record<ConflictReason, string> = {
  BOTH_CHANGED: 'both changed it',
  DELETED_IN_LIVE: 'live deleted it, yours changed it',
  DELETED_IN_MINE: 'yours deleted it, live changed it',
  SITE_SETTINGS: 'the site settings differ',
};

export async function mergeWithLive(
  args: {
    choices: MergeChoice[];
    liveVersion: number | null;
    organizationSlug: string;
    version: number;
  },
  secretKey: string,
  print: (line: string) => void,
): Promise<void> {
  const { organizationSlug } = args;
  const { versions } = await recentVersions(organizationSlug, secretKey);
  const mine = versions.find((entry) => entry.version === args.version);
  const serving = versions.filter((entry) => entry.servedClaims.length > 0);

  if (args.liveVersion === null && serving.length > 1) {
    throw new UsageError(
      `Several versions are live: ${serving.map((entry) => `v${entry.version}`).join(', ')}. Say which one to combine with: --live <version>.`,
    );
  }

  const live = args.liveVersion ?? serving[0]?.version;

  if (!mine) throw new UsageError(`No version v${args.version} in ${organizationSlug}.`);
  if (!live) throw new UsageError('No version is live, so there is nothing to combine with.');

  const { organization } = await graphql<{ organization: { id: string } | null }>(
    SdkOrganizationIdBySlug.id,
    { slug: organizationSlug },
    secretKey,
  );
  const { mergeLiveSiteBundle: merged } = await graphql<{
    mergeLiveSiteBundle: {
      conflicts: { path: string; reason: ConflictReason }[];
      removed: string[];
      siteBundle: { checkStatus: string; version: number } | null;
      takenFromLive: string[];
    };
  }>(
    SdkMergeLiveSiteBundle.id,
    {
      input: {
        bundleId: mine.id,
        choices: args.choices,
        liveVersion: live,
        organizationId: organization?.id,
      },
    },
    secretKey,
  );

  if (merged.conflicts.length > 0) {
    throw new UsageError(
      [
        `v${args.version} and the live v${live} both changed these files. Nothing was created:`,
        ...merged.conflicts
          .slice(0, MAX_LISTED_FILES)
          .map(({ path, reason }) => `  ${path}  (${REASONS[reason] ?? reason})`),
        ...(merged.conflicts.length > MAX_LISTED_FILES
          ? [`  and ${merged.conflicts.length - MAX_LISTED_FILES} more`]
          : []),
        'Run it again with --take-live <files> and --take-mine <files>, separated by commas.',
      ].join('\n'),
    );
  }

  const draft = merged.siteBundle;

  print(
    `v${draft?.version} holds v${args.version} and the live v${live}: ${merged.takenFromLive.length} files from live, ${merged.removed.length} removed as in live.`,
  );
  print(
    draft?.checkStatus === 'FAIL'
      ? 'Its content check failed; see the findings in the admin panel.'
      : 'It is a draft and is not published. Preview it in the admin panel, then publish it there.',
  );
}
