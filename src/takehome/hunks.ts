import { SealedLoopError } from '../errors.ts';

export const DEFAULT_WALKTHROUGH_HUNKS = 3;

export interface Hunk {
  readonly path: string;
  readonly offset: number;
  readonly heading: string;
  readonly added: number;
  readonly removed: number;
  readonly changed: number;
  readonly depthDelta: number;
}

export interface WalkthroughOptions {
  readonly base?: string;
  readonly scaffoldPaths?: readonly string[];
  readonly n?: number;
}

const TAB_WIDTH = 4;

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@ ?(.*)$/;

interface Draft {
  path: string;
  offset: number;
  heading: string;
  added: number;
  removed: number;
  oldLeft: number;
  newLeft: number;
  deepest: number;
  shallowest: number;
}

export function parseHunks(diff: string): readonly Hunk[] {
  if (typeof diff !== 'string') {
    throw new SealedLoopError(
      'INVALID_WALKTHROUGH',
      'the diff must be the text of git diff base..head',
    );
  }
  const hunks: Hunk[] = [];
  let newPath: string | null = null;
  let oldPath: string | null = null;
  let binary = false;
  let draft: Draft | null = null;

  for (const line of diff.split('\n')) {
    if (draft !== null) {
      if (consume(draft, line)) {
        if (draft.oldLeft <= 0 && draft.newLeft <= 0) {
          hunks.push(hunkOf(draft));
          draft = null;
        }
        continue;
      }
      hunks.push(hunkOf(draft));
      draft = null;
    }
    if (line.startsWith('diff --git ')) {
      newPath = headerPath(line);
      oldPath = newPath;
      binary = false;
      continue;
    }
    if (line.startsWith('Binary files ') || line === 'GIT binary patch') {
      binary = true;
      continue;
    }
    if (line.startsWith('--- ')) {
      oldPath = sidePath(line.slice(4));
      continue;
    }
    if (line.startsWith('+++ ')) {
      newPath = sidePath(line.slice(4)) ?? oldPath;
      continue;
    }
    const header = HUNK_HEADER.exec(line);
    if (header === null || binary || newPath === null) {
      continue;
    }
    draft = {
      path: newPath,
      offset: Number(header[3] ?? 0),
      heading: (header[5] ?? '').trim(),
      added: 0,
      removed: 0,
      oldLeft: span(header[2]),
      newLeft: span(header[4]),
      deepest: -1,
      shallowest: -1,
    };
  }
  if (draft !== null) {
    hunks.push(hunkOf(draft));
  }
  return Object.freeze(hunks);
}

export function pickWalkthroughHunks(diff: string, options: WalkthroughOptions): readonly Hunk[] {
  const base = baseOf(options);
  const wanted = wantedOf(options.n);
  const scaffold = scaffoldOf(options.scaffoldPaths);
  const authored = parseHunks(diff).filter((hunk) => !isScaffold(hunk.path, scaffold));
  if (authored.length === 0) {
    throw new SealedLoopError(
      'CANNOT_ISOLATE',
      `no hunk between ${base} and head is the candidate's own to walk through`,
    );
  }
  return Object.freeze([...authored].sort(byWalkthroughOrder).slice(0, wanted));
}

function consume(draft: Draft, line: string): boolean {
  if (line.startsWith('+')) {
    draft.added += 1;
    draft.newLeft -= 1;
    measure(draft, line.slice(1));
    return true;
  }
  if (line.startsWith('-')) {
    draft.removed += 1;
    draft.oldLeft -= 1;
    measure(draft, line.slice(1));
    return true;
  }
  if (line.startsWith(' ') || line === '') {
    draft.oldLeft -= 1;
    draft.newLeft -= 1;
    return true;
  }
  return line.startsWith('\\');
}

function measure(draft: Draft, text: string): void {
  if (text.trim() === '') {
    return;
  }
  const width = indentWidth(text);
  if (draft.deepest === -1 || width > draft.deepest) {
    draft.deepest = width;
  }
  if (draft.shallowest === -1 || width < draft.shallowest) {
    draft.shallowest = width;
  }
}

function indentWidth(text: string): number {
  let width = 0;
  for (const character of text) {
    if (character === ' ') {
      width += 1;
    } else if (character === '\t') {
      width += TAB_WIDTH - (width % TAB_WIDTH);
    } else {
      break;
    }
  }
  return width;
}

function hunkOf(draft: Draft): Hunk {
  return Object.freeze({
    path: draft.path,
    offset: draft.offset,
    heading: draft.heading,
    added: draft.added,
    removed: draft.removed,
    changed: draft.added + draft.removed,
    depthDelta: draft.deepest === -1 ? 0 : draft.deepest - draft.shallowest,
  });
}

function byWalkthroughOrder(left: Hunk, right: Hunk): number {
  if (left.changed !== right.changed) {
    return right.changed - left.changed;
  }
  if (left.depthDelta !== right.depthDelta) {
    return right.depthDelta - left.depthDelta;
  }
  if (left.path !== right.path) {
    return left.path < right.path ? -1 : 1;
  }
  return left.offset - right.offset;
}

function span(value: string | undefined): number {
  return value === undefined ? 1 : Number(value);
}

function headerPath(line: string): string | null {
  const rest = line.slice('diff --git '.length);
  const split = rest.indexOf(' b/');
  return sidePath(split === -1 ? rest : rest.slice(split + 1));
}

function sidePath(value: string): string | null {
  const text = value.trim();
  if (text === '' || text === '/dev/null') {
    return null;
  }
  return text.startsWith('a/') || text.startsWith('b/') ? text.slice(2) : text;
}

function isScaffold(path: string, scaffold: readonly string[]): boolean {
  return scaffold.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

function baseOf(options: WalkthroughOptions): string {
  const base = typeof options === 'object' && options !== null ? options.base : undefined;
  if (typeof base !== 'string' || base.trim() === '') {
    throw new SealedLoopError(
      'BASE_REQUIRED',
      'the walk-through needs the base commit the diff was taken against',
    );
  }
  return base;
}

function wantedOf(value: unknown): number {
  if (value === undefined) {
    return DEFAULT_WALKTHROUGH_HUNKS;
  }
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) {
    throw new SealedLoopError('INVALID_WALKTHROUGH', 'n must be a positive whole number of hunks');
  }
  return value;
}

function scaffoldOf(value: unknown): readonly string[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new SealedLoopError('INVALID_WALKTHROUGH', 'scaffoldPaths must be an array of paths');
  }
  const paths: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    const path = typeof entry === 'string' ? normalizePath(entry) : '';
    if (path === '') {
      throw new SealedLoopError(
        'INVALID_WALKTHROUGH',
        `scaffoldPaths[${index}] must be a non-empty path`,
      );
    }
    paths.push(path);
  }
  return paths;
}

function normalizePath(path: string): string {
  let text = path.trim();
  while (text.startsWith('./')) {
    text = text.slice(2);
  }
  while (text.endsWith('/')) {
    text = text.slice(0, -1);
  }
  return text;
}
