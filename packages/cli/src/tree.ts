import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { mapWithConcurrency } from './concurrency.js';
import { UsageError } from './errors.js';
import { gitIn } from './git.js';

const WRITES_IN_FLIGHT = 8;

const NEW_FILE_MODE = '100644';

export interface TreeChange {
  bytes: Buffer | null;
  path: string;
}

export interface TreeFile {
  mode: string;
  object: string;
  path: string;
}

function gitWithInput(
  root: string,
  args: string[],
  input: Buffer | string,
  env: Record<string, string> = {},
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, ...args], {
      env: { ...process.env, LC_ALL: 'C', ...env },
    });
    const output: Buffer[] = [];
    const errors: Buffer[] = [];

    child.stdout.on('data', (chunk: Buffer) => output.push(chunk));
    child.stderr.on('data', (chunk: Buffer) => errors.push(chunk));
    child.stdin.on('error', () => {});
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(Buffer.concat(output));
      else reject(new Error(`git ${args[0]} failed: ${Buffer.concat(errors).toString('utf8').trim()}`));
    });
    child.stdin.end(input);
  });
}

export async function filesInTree(
  root: string,
  commit: string,
  folder: string,
): Promise<TreeFile[]> {
  const listed = await gitIn(root)(
    'ls-tree', '-r', '-z', '--full-tree', commit, ...(folder === '' ? [] : ['--', `${folder}/`]),
  );
  const prefix = folder === '' ? '' : `${folder}/`;

  return listed.split('\0').flatMap((entry) => {
    const match = /^(\d+) \w+ ([0-9a-f]+)\t(.+)$/s.exec(entry);

    return match ? [{ mode: match[1], object: match[2], path: match[3].slice(prefix.length) }] : [];
  });
}

export async function readObjects(
  root: string,
  objects: readonly string[],
): Promise<Buffer[]> {
  if (objects.length === 0) return [];

  const output = await gitWithInput(root, ['cat-file', '--batch'], `${objects.join('\n')}\n`);
  const contents: Buffer[] = [];
  let at = 0;

  for (const object of objects) {
    const lineEnd = output.indexOf(0x0A, at);
    const [, type, size] = output.subarray(at, lineEnd).toString('utf8').split(' ');

    if (type !== 'blob') throw new Error(`git has no content for ${object}.`);

    const start = lineEnd + 1;

    contents.push(output.subarray(start, start + Number(size)));
    at = start + Number(size) + 1;
  }

  return contents;
}

export async function digestsInTree(
  root: string,
  files: readonly TreeFile[],
): Promise<Map<string, string>> {
  const contents = await readObjects(root, files.map((file) => file.object));

  return new Map(
    files.map((file, index) => [
      file.path,
      createHash('sha256').update(contents[index]).digest('hex'),
    ]),
  );
}

export async function refuseLinkedPath(
  root: string,
  commit: string,
  target: string,
): Promise<void> {
  const segments = target.split('/');

  for (let length = 1; length <= segments.length; length += 1) {
    const partial = segments.slice(0, length).join('/');
    const listed = await gitIn(root)('ls-tree', '--full-tree', commit, '--', partial);

    if (/^(?:120000|160000) /.test(listed)) {
      throw new UsageError(`${partial} is a symbolic link or a submodule; the site cannot be written through it.`);
    }
    if (length < segments.length && listed.startsWith('100')) {
      throw new UsageError(`${partial} is a file, so it cannot hold the site.`);
    }
  }
}

export async function commitChanges(params: {
  changes: readonly TreeChange[];
  identity: { email: string; name: string } | null;
  message: string;
  parent: string;
  root: string;
}): Promise<string> {
  const { changes, identity, parent, root } = params;
  const git = gitIn(root);
  const index = path.join(tmpdir(), `teachfluence-index-${process.pid}-${Date.now()}`);
  const env = { GIT_INDEX_FILE: index };
  const modes = new Map((await filesInTree(root, parent, '')).map((file) => [file.path, file.mode]));
  const objects = new Map<string, string>();

  await mapWithConcurrency(
    changes.filter((change) => change.bytes !== null),
    WRITES_IN_FLIGHT,
    async (change) => {
      const written = await gitWithInput(
        root,
        ['hash-object', '-w', '--no-filters', '--stdin'],
        change.bytes ?? '',
      );

      objects.set(change.path, written.toString('utf8').trim());
    },
  );

  const unset = '0'.repeat(parent.length);
  const lines = [...changes]
    .sort((a, b) => Number(a.bytes !== null) - Number(b.bytes !== null))
    .map((change) => {
      const object = objects.get(change.path);
      const mode = modes.get(change.path);

      return object
        ? `${mode?.startsWith('100') ? mode : NEW_FILE_MODE} ${object}\t${change.path}\0`
        : `0 ${unset}\t${change.path}\0`;
    });

  try {
    await gitWithInput(root, ['read-tree', parent], '', env);
    await gitWithInput(root, ['update-index', '-z', '--index-info'], lines.join(''), env);

    const tree = (await gitWithInput(root, ['write-tree'], '', env)).toString('utf8').trim();

    return await git(
      ...(identity ? ['-c', `user.name=${identity.name}`, '-c', `user.email=${identity.email}`] : []),
      'commit-tree', tree, '-p', parent, '-m', params.message,
    );
  } finally {
    await rm(index, { force: true });
  }
}
