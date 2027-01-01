import { readdir, readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { UsageError } from './errors.js';

const ALLOWED_DOTFILES = new Set(['.well-known']);

const PROJECT_ROOT_MARKERS = ['package.json', 'package-lock.json', 'pnpm-lock.yaml'];

const CONTENT_TYPES: Record<string, string> = {
  '.avif': 'image/avif',
  '.css': 'text/css; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.gif': 'image/gif',
  '.htm': 'text/html; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.pdf': 'application/pdf',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.xml': 'application/xml; charset=utf-8',
};

function contentTypeFor(filePath: string): string {
  return CONTENT_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

export interface DiscoveredFile {
  absolutePath: string;
  bytes: number;
  relativePath: string;
}

export async function discoverFiles(
  root: string,
  { allowProjectRoot = false }: { allowProjectRoot?: boolean } = {},
): Promise<DiscoveredFile[]> {
  const found: DiscoveredFile[] = [];

  async function walk(directory: string): Promise<void> {
    const entries = await readdir(directory, { withFileTypes: true });

    for (const entry of entries) {
      if (entry.name === 'node_modules') continue;
      if (entry.name.startsWith('.') && !ALLOWED_DOTFILES.has(entry.name)) {
        continue;
      }

      const absolutePath = path.join(directory, entry.name);

      if (entry.isDirectory()) {
        await walk(absolutePath);

        continue;
      }
      if (!entry.isFile()) continue;

      const info = await stat(absolutePath);

      found.push({
        absolutePath,
        bytes: info.size,
        relativePath: path
          .relative(root, absolutePath)
          .split(path.sep)
          .join('/'),
      });
    }
  }

  const rootEntries = await readdir(root);
  const marker = PROJECT_ROOT_MARKERS.find((name) => rootEntries.includes(name));

  if (marker && !allowProjectRoot) {
    throw new UsageError(
      `${root} looks like a project root, not a build output (it contains ${marker}). ` +
        `Pass your build output directory — usually dist/ or build/ — as the argument, ` +
        `so source and secrets are not published to your domain. ` +
        `If this really is your build output, re-run with --allow-project-root.`,
    );
  }

  await walk(root);

  return found.sort((a, b) => a.relativePath.localeCompare(b.relativePath));
}

export interface UploadTarget {
  apiUrl: string;
  formFields: Record<string, string>;
}

export async function postSignedForm(
  target: UploadTarget,
  file: { bytes: Buffer; contentType: string; name: string },
  failure: (status: number) => string,
  fetchImpl: typeof fetch,
): Promise<void> {
  const form = new FormData();

  for (const [key, value] of Object.entries(target.formFields)) {
    form.append(key, value);
  }

  form.append(
    'file',
    new Blob([new Uint8Array(file.bytes)], { type: file.contentType }),
    file.name,
  );

  const response = await fetchImpl(target.apiUrl, { body: form, method: 'POST' });

  if (!response.ok) throw new Error(failure(response.status));
}

export async function uploadFile(
  target: UploadTarget,
  file: DiscoveredFile,
  contentType = contentTypeFor(file.relativePath),
  fetchImpl: typeof fetch = fetch,
): Promise<void> {
  await postSignedForm(
    target,
    {
      bytes: await readFile(file.absolutePath),
      contentType,
      name: path.basename(file.relativePath),
    },
    (status) => `Upload failed for ${file.relativePath}: HTTP ${status}`,
    fetchImpl,
  );
}


export { contentTypeFor };
