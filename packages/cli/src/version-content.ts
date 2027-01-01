import { UsageError } from './errors.js';
import { type VersionContent, downloadFiles } from './pull.js';
import { downloadSource } from './source-archive.js';
import { type SiteVersionSummary, versionFiles } from './versions.js';

export async function versionContent(
  organizationSlug: string,
  secretKey: string,
  version: SiteVersionSummary,
  options: {
    fetch?: typeof fetch;
    folder?: string;
    isSourceWanted?: boolean;
    readsSource?: boolean;
    print?: (line: string) => void;
  } = {},
): Promise<VersionContent> {
  if (options.isSourceWanted && !version.source) {
    throw new UsageError(`No source was stored with v${version.version}.`);
  }
  if (options.readsSource && version.source && version.hasUncommittedChanges && !options.isSourceWanted) {
    options.print?.(`v${version.version} was deployed with changes that are not in its stored source, so the published files are used.`);
  } else if (options.readsSource && version.source) {
    try {
      const source = await downloadSource({
        bundleId: version.id,
        fetch: options.fetch,
        organizationSlug,
        secretKey,
      });

      if (options.isSourceWanted || source.folder === options.folder) {
        return { files: source.files, from: 'SOURCE' };
      }

      options.print?.(
        `A source is stored with v${version.version}, but it was made from ${source.folder === null ? 'an unknown folder' : source.folder === '' ? 'a whole repository' : source.folder}, not from ${options.folder}. The published files are used. Pass --source to put that source into ${options.folder} anyway.`,
      );
    } catch (error) {
      if (options.isSourceWanted) throw error;

      options.print?.(
        `The stored source could not be read, so the published files are used. ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  return {
    files: await downloadFiles(
      await versionFiles(organizationSlug, secretKey, version),
      options.fetch,
    ),
    from: 'PUBLISHED',
  };
}
