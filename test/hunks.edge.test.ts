import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SealedLoopError } from '../src/errors.ts';
import {
  DEFAULT_WALKTHROUGH_HUNKS,
  parseHunks,
  pickWalkthroughHunks,
} from '../src/takehome/hunks.ts';
import type { Hunk, WalkthroughOptions } from '../src/takehome/hunks.ts';

const BASE = '9f1c0b5';

function text(...lines: readonly string[]): string {
  return `${lines.join('\n')}\n`;
}

function fileHeader(path: string): string[] {
  return [`diff --git a/${path} b/${path}`, `--- a/${path}`, `+++ b/${path}`];
}

function additions(path: string, offset: number, lines: readonly string[]): string[] {
  return [
    ...fileHeader(path),
    `@@ -${offset},0 +${offset},${lines.length} @@`,
    ...lines.map((line) => `+${line}`),
  ];
}

function places(hunks: readonly Hunk[]): string[] {
  return hunks.map((hunk) => `${hunk.path}:${hunk.offset}`);
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('changed lines that look like diff headers are counted, not read as headers', () => {
  const hunks = parseHunks(
    text(
      ...fileHeader('db/notes.sql'),
      '@@ -1,2 +1,2 @@',
      '--- drop the old index',
      '+++ counter',
      ' @@ -9 +9 @@',
      '@@ -20 +20 @@',
      '-a',
      '+b',
    ),
  );
  assert.deepEqual(places(hunks), ['db/notes.sql:1', 'db/notes.sql:20']);
  assert.equal(hunks[0]!.added, 1);
  assert.equal(hunks[0]!.removed, 1);
  assert.equal(hunks[1]!.changed, 2);
});

test('a missing final newline marker is neither a change nor the end of a hunk', () => {
  const hunks = parseHunks(
    text(
      ...fileHeader('a.ts'),
      '@@ -1 +1 @@',
      '-old',
      '\\ No newline at end of file',
      '+new',
      '\\ No newline at end of file',
      ...additions('b.ts', 4, ['x']),
    ),
  );
  assert.deepEqual(places(hunks), ['a.ts:1', 'b.ts:4']);
  assert.equal(hunks[0]!.added, 1);
  assert.equal(hunks[0]!.removed, 1);
});

test('a hunk cut short keeps what it held and does not swallow the next file', () => {
  const cut = [...fileHeader('a.ts'), '@@ -1,5 +1,6 @@', ' kept', '+added'];
  const followed = parseHunks(text(...cut, ...additions('b.ts', 7, ['x', 'y'])));
  assert.deepEqual(places(followed), ['a.ts:1', 'b.ts:7']);
  assert.equal(followed[0]!.changed, 1);
  assert.equal(followed[1]!.changed, 2);

  const last = parseHunks(cut.join('\n'));
  assert.deepEqual(places(last), ['a.ts:1']);
  assert.equal(last[0]!.changed, 1);
});

test('a deleted file reads by its old path, a created and a renamed one by the new path', () => {
  const hunks = parseHunks(
    text(
      'diff --git a/src/old.ts b/src/old.ts',
      'deleted file mode 100644',
      '--- a/src/old.ts',
      '+++ /dev/null',
      '@@ -1,2 +0,0 @@',
      '-one',
      '-two',
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1 @@',
      '+one',
      'diff --git a/src/before.ts b/src/after.ts',
      'similarity index 90%',
      'rename from src/before.ts',
      'rename to src/after.ts',
      '--- a/src/before.ts',
      '+++ b/src/after.ts',
      '@@ -3 +3 @@',
      '-a',
      '+b',
    ),
  );
  assert.deepEqual(places(hunks), ['src/old.ts:0', 'src/new.ts:1', 'src/after.ts:3']);
  assert.equal(hunks[0]!.removed, 2);
  assert.equal(hunks[0]!.added, 0);
});

test('files that change no line carry no hunk and leave the next file readable', () => {
  const lineless = [
    'diff --git a/logo.png b/logo.png',
    'index 1111111..2222222 100644',
    'Binary files a/logo.png and b/logo.png differ',
    'diff --git a/run.sh b/run.sh',
    'old mode 100644',
    'new mode 100755',
    'diff --git a/x.ts b/y.ts',
    'similarity index 100%',
    'rename from x.ts',
    'rename to y.ts',
  ];
  assert.deepEqual(parseHunks(text(...lineless)), []);
  refusal(() => pickWalkthroughHunks(text(...lineless), { base: BASE }), 'CANNOT_ISOLATE');
  assert.deepEqual(
    places(parseHunks(text(...lineless, ...additions('src/a.ts', 2, ['x'])))),
    ['src/a.ts:2'],
  );
});

test('depth is measured over changed lines that hold text, with tabs as stops of four', () => {
  const hunks = parseHunks(
    text(
      ...fileHeader('a.ts'),
      '@@ -1 +1,4 @@',
      '                    context',
      '+if (ready) {',
      '+\t\tstart();',
      '+                ',
      '@@ -10,0 +14,2 @@',
      '+a',
      '+  \tb',
      '@@ -20,0 +26,2 @@',
      '+',
      '+        ',
    ),
  );
  assert.deepEqual(
    hunks.map((hunk) => hunk.depthDelta),
    [8, 4, 0],
  );
});

test('ties fall through size, depth, path and offset whatever order the diff came in', () => {
  const blocks = [
    additions('b.ts', 9, ['x']),
    additions('b.ts', 2, ['x']),
    additions('y.ts', 1, ['x', 'y']),
    additions('a.ts', 5, ['x']),
    additions('z.ts', 1, ['x', '    y']),
  ];
  const expected = ['z.ts:1', 'y.ts:1', 'a.ts:5', 'b.ts:2', 'b.ts:9'];
  const forward = text(...blocks.flat());
  const backward = text(...[...blocks].reverse().flat());

  assert.deepEqual(places(pickWalkthroughHunks(forward, { base: BASE, n: 50 })), expected);
  assert.deepEqual(places(pickWalkthroughHunks(backward, { base: BASE, n: 50 })), expected);
  assert.deepEqual(places(pickWalkthroughHunks(forward, { base: BASE, n: 1 })), ['z.ts:1']);

  const byDefault = pickWalkthroughHunks(forward, { base: BASE });
  assert.deepEqual(places(byDefault), expected.slice(0, DEFAULT_WALKTHROUGH_HUNKS));
  assert.ok(Object.isFrozen(byDefault));
  assert.ok(Object.isFrozen(byDefault[0]));
});

test('a scaffold path covers whole path segments, not a shared prefix', () => {
  const diff = text(
    ...additions('src/gen/client.ts', 1, ['a', 'b', 'c']),
    ...additions('src/generated.ts', 1, ['a']),
    ...additions('package.json', 1, ['a', 'b']),
    ...additions('tools/package.json', 1, ['a', 'b']),
  );
  assert.deepEqual(
    places(
      pickWalkthroughHunks(diff, { base: BASE, scaffoldPaths: ['./src/gen/', 'package.json'] }),
    ),
    ['tools/package.json:1', 'src/generated.ts:1'],
  );
});

test('a diff that is scaffold only, or empty, is refused and names the base', () => {
  const diff = text(...additions('src/gen/client.ts', 1, ['a']));
  assert.throws(
    () => pickWalkthroughHunks(diff, { base: BASE, scaffoldPaths: ['src'] }),
    (error: unknown) =>
      error instanceof SealedLoopError &&
      error.code === 'CANNOT_ISOLATE' &&
      error.message.includes(BASE),
  );
  assert.deepEqual(parseHunks(''), []);
  refusal(() => pickWalkthroughHunks('', { base: BASE }), 'CANNOT_ISOLATE');
});

test('a walk-through that cannot be picked as asked is refused', () => {
  const diff = text(...additions('a.ts', 1, ['x']));
  const pick = (options: unknown): (() => unknown) => () =>
    pickWalkthroughHunks(diff, options as WalkthroughOptions);

  for (const options of [undefined, null, {}, { base: ' ' }, { base: 7 }, { n: 0 }]) {
    refusal(pick(options), 'BASE_REQUIRED');
  }
  for (const n of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, '3', null]) {
    refusal(pick({ base: BASE, n }), 'INVALID_WALKTHROUGH');
  }
  for (const scaffoldPaths of ['src', [''], ['./'], ['/'], ['src', 3]]) {
    refusal(pick({ base: BASE, scaffoldPaths }), 'INVALID_WALKTHROUGH');
  }
  refusal(() => parseHunks(undefined as unknown as string), 'INVALID_WALKTHROUGH');
  refusal(
    () => pickWalkthroughHunks(null as unknown as string, { base: BASE }),
    'INVALID_WALKTHROUGH',
  );
});
