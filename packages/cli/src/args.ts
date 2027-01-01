import path from 'node:path';

import { UsageError } from './errors.js';

export interface Args {
  acknowledgeShadowing: boolean;
  allowDirty: boolean;
  allowProjectRoot: boolean;
  directory: string;
  organizationSlug: string;
  overwriteVersions: number[];
  publish: boolean;
  rescope: boolean;
  section: boolean;
  storeSource: boolean;
  wholeSite: boolean;
  route?: string;
  sourceLabel?: string;
}

export function scopeForRoute(
  route: string | undefined,
  wholeSite = false,
  section = false,
): 'EXACT' | 'PREFIX' | 'SITE' | 'SITE_SUBTREE' {
  if (!isRootRoute(route)) return section ? 'SITE_SUBTREE' : 'PREFIX';

  return wholeSite ? 'SITE' : 'EXACT';
}

function isRootRoute(route: string | undefined): boolean {
  return route !== undefined && route.replaceAll('/', '').length === 0;
}

export function parseArgs(argv: string[]): Args {
  const [command, directory, ...rest] = argv;

  if (command !== 'deploy' || !directory) {
    throw new UsageError(
      'Usage: teachfluence deploy <directory> --org <slug> [--label <git-sha>]\n' +
        '                                     [--route <path>] [--section] [--site]\n' +
        '                                     [--force] [--publish]\n\n' +
        '  --route  Serve the deploy at this path (e.g. /docs). Without it the\n' +
        '           bundle uploads but receives no traffic. Build with a\n' +
        '           matching base path (Vite base, Next basePath, CRA\n' +
        '           homepage) or every asset will 404. `/` claims the site\n' +
        '           root, serving one URL unless you also pass --site.\n' +
        '  --site   With `--route /`, serve your WHOLE site from the root —\n' +
        '           every path the platform does not own (checkout, sign-in,\n' +
        '           robots.txt keep working). Needs --take-over-site too,\n' +
        '           because it claims every address your organization will\n' +
        '           ever have.\n' +
        '  --section\n' +
        '           With --route, serve the pages this deploy ALREADY publishes\n' +
        '           under that path, instead of republishing the whole deploy\n' +
        '           at it. Use it when the deploy was built for the ROOT and\n' +
        '           you are mounting one section of it; without it the claim\n' +
        '           strips its own segments and looks for files that are not\n' +
        '           there. NOTE: a root-built deploy usually links its assets\n' +
        '           from /assets or /_astro, which a section claim does NOT\n' +
        '           cover — claim those paths too, or the page renders\n' +
        '           unstyled. The section path is also matched case-\n' +
        '           insensitively but fetched case-sensitively, so type it\n' +
        "           exactly as the deploy spells it.\n" +
        '  --rescope\n' +
        '           Confirm changing an EXISTING claim between --section and\n' +
        '           the default. Both serve the same addresses, so nothing is\n' +
        '           given up — but a different file answers each one, so a\n' +
        '           deploy will not do it silently.\n' +
        '  --take-over-site\n' +
        '           Confirm the whole-site scope. Kept apart from --force so\n' +
        '           the first run still SHOWS you which pages the claim would\n' +
        '           hide, instead of assuming you already agreed.\n' +
        '  --force  Publish the route even if it shadows existing pages.\n' +
        '  --publish\n' +
        '           Upload and publish a demo whole-site bundle in one command.\n' +
        '           Requires --route / --site --take-over-site and browser login.\n' +
        '  --allow-dirty\n' +
        '           Deploy although changes are not committed or not pushed. The\n' +
        '           version is marked as not in the repository.\n' +
        '  --source\n' +
        '           Store the source with the version, privately: the files git\n' +
        '           tracks, without secrets. Only site managers can download it.\n' +
        '  --overwrite <versions>\n' +
        '           Publish although it removes these live versions, which this\n' +
        '           deploy does not contain, such as 166 or 166,168.\n' +
        '  --allow-project-root\n' +
        '           Deploy a directory that looks like a project root. Only if\n' +
        '           your generator copies a package.json into its output.\n\n' +
        'Site history: teachfluence site history --org <slug>\n' +
        '              teachfluence site diff <a> <b> --org <slug>\n' +
        '              (teachfluence site --help for details)',
    );
  }

  const flags = new Map<string, string>();
  const BOOLEAN_FLAGS = new Set([
    'allow-dirty',
    'allow-project-root',
    'force',
    'publish',
    'rescope',
    'section',
    'site',
    'source',
    'take-over-site',
  ]);
  const KNOWN_FLAGS = new Set(['label', 'org', 'overwrite', 'route', ...BOOLEAN_FLAGS]);

  for (let index = 0; index < rest.length; index += 1) {
    const flag = rest[index];

    if (!flag?.startsWith('--')) {
      throw new UsageError(`Malformed option near "${flag ?? ''}".`);
    }

    const name = flag.slice(2);

    if (!KNOWN_FLAGS.has(name)) {
      throw new UsageError(
        `Unknown option "${flag}". Known options: ${[...KNOWN_FLAGS]
          .sort()
          .map((known) => `--${known}`)
          .join(', ')}.`,
      );
    }
    if (BOOLEAN_FLAGS.has(name)) {
      flags.set(name, 'true');

      continue;
    }

    const value = rest[index + 1];

    if (value === undefined || value.startsWith('--')) {
      throw new UsageError(`Option "${flag}" needs a value.`);
    }

    flags.set(name, value);
    index += 1;
  }

  const rawRoute = flags.get('route');

  if (rawRoute !== undefined && !rawRoute.startsWith('/')) {
    throw new UsageError(`--route must start with "/" (got "${rawRoute}").`);
  }

  const route = isRootRoute(rawRoute) ? '/' : rawRoute;

  const organizationSlug = flags.get('org');

  if (!organizationSlug) throw new UsageError('Missing required --org <slug>.');

  const wholeSite = flags.get('site') === 'true';

  if (wholeSite && !isRootRoute(route)) {
    throw new UsageError(
      '--site applies to `--route /`. Under a path, the deploy already serves every page below it.',
    );
  }
  if (wholeSite && flags.get('take-over-site') !== 'true') {
    throw new UsageError(
      '--site claims every address your organization will ever have, so it needs --take-over-site as well.',
    );
  }

  const section = flags.get('section') === 'true';

  if (section && isRootRoute(route)) {
    throw new UsageError(
      '--section applies under a path. At the root, use --site (which keeps checkout and sign-in ours).',
    );
  }
  if (section && route === undefined) {
    throw new UsageError('--section needs --route <path>.');
  }

  const publish = flags.get('publish') === 'true';

  if (publish && (route !== '/' || !wholeSite)) {
    throw new UsageError(
      '--publish needs --route / --site --take-over-site; MCP draft publishing currently supports a demo whole-site mount.',
    );
  }
  if (publish && (section || flags.get('rescope') === 'true')) {
    throw new UsageError('--publish cannot be combined with --section or --rescope.');
  }

  return {
    acknowledgeShadowing: flags.get('force') === 'true',
    allowDirty: flags.get('allow-dirty') === 'true',
    allowProjectRoot: flags.get('allow-project-root') === 'true',
    directory: path.resolve(directory),
    organizationSlug,
    overwriteVersions: parseVersionList(flags.get('overwrite')),
    publish,
    rescope: flags.get('rescope') === 'true',
    route,
    section,
    sourceLabel: flags.get('label'),
    storeSource: flags.get('source') === 'true',
    wholeSite,
  };
}

function parseVersionList(raw: string | undefined): number[] {
  if (raw === undefined) return [];

  return raw.split(',').map((entry) => {
    const match = /^v?([1-9]\d*)$/i.exec(entry.trim());

    if (!match) {
      throw new UsageError(`--overwrite needs version numbers such as 166 or 166,168 (got "${raw}").`);
    }

    return Number(match[1]);
  });
}
