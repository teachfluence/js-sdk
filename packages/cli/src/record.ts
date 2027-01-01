import { readFile } from 'node:fs/promises';
import path from 'node:path';

import { UsageError } from './errors.js';

export const RECORD_FILE = 'teachfluence-site.json';

export interface SiteRecord {
  folder: string;
  lastPulledFrom: 'PUBLISHED' | 'SOURCE';
  lastPulledVersion: number | null;
  organizationId?: string;
  undoneVersion?: number;
}

export function recordFor(record: SiteRecord, organizationId: string): SiteRecord {
  return record.organizationId === undefined || record.organizationId === organizationId
    ? record
    : {
        folder: record.folder,
        lastPulledFrom: 'PUBLISHED',
        lastPulledVersion: null,
        organizationId,
      };
}

export async function readRecord(root: string): Promise<SiteRecord | null> {
  let text: string;

  try {
    text = await readFile(path.join(root, RECORD_FILE), 'utf8');
  } catch {
    return null;
  }

  return parseRecord(text);
}

export function parseRecord(text: string): SiteRecord {
  let value: Partial<Record<keyof SiteRecord, unknown>> | null;

  try {
    value = JSON.parse(text) as typeof value;
  } catch {
    throw new UsageError(`${RECORD_FILE} is not valid JSON.`);
  }

  const version = value?.lastPulledVersion ?? null;

  if (
    typeof value?.folder !== 'string' ||
    !(version === null || (Number.isInteger(version) && Number(version) > 0))
  ) {
    throw new UsageError(
      `${RECORD_FILE} needs "folder" (the folder the site lives in) and, once a version was pulled, "lastPulledVersion".`,
    );
  }

  return {
    folder: safeFolder(value.folder),
    lastPulledFrom: value.lastPulledFrom === 'SOURCE' ? 'SOURCE' : 'PUBLISHED',
    lastPulledVersion: version as number | null,
    ...(typeof value.organizationId === 'string' ? { organizationId: value.organizationId } : {}),
    ...(Number.isInteger(value.undoneVersion) ? { undoneVersion: Number(value.undoneVersion) } : {}),
  };
}

export function recordText(record: SiteRecord): string {
  return `${JSON.stringify(record, null, 2)}\n`;
}

export function safeFolder(raw: string): string {
  const folder = raw.replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const segments = folder.split('/');

  if (
    folder === '' ||
    folder === '.' ||
    folder.startsWith('/') ||
    /^[A-Za-z]:/.test(folder) ||
    segments.some((segment) => segment === '' || segment === '.' || segment === '..') ||
    isGitOwned(segments)
  ) {
    throw new UsageError(
      `"${raw}" cannot hold the site. Use a folder inside the repository, such as site or public.`,
    );
  }

  return folder;
}

export function isGitOwned(segments: readonly string[]): boolean {
  return segments.some((segment) => /^\.git(hub|modules)?$/i.test(segment));
}
