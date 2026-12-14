import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SealedLoopError } from '../src/errors.ts';
import { parseHunks, pickWalkthroughHunks } from '../src/takehome/hunks.ts';
import type { WalkthroughOptions } from '../src/takehome/hunks.ts';

const HANDLER = [
  'diff --git a/src/handler.ts b/src/handler.ts',
  'index 1111111..2222222 100644',
  '--- a/src/handler.ts',
  '+++ b/src/handler.ts',
  '@@ -12,3 +12,8 @@ export function handle(event) {',
  '   const parsed = parse(event);',
  '-  return parsed;',
  '+  if (parsed.retry) {',
  '+    for (const step of parsed.steps) {',
  '+        run(step);',
  '+    }',
  '+  }',
  '+  return parsed;',
  ' }',
].join('\n');

const UTIL = [
  'diff --git a/src/util.ts b/src/util.ts',
  'index 3333333..4444444 100644',
  '--- a/src/util.ts',
  '+++ b/src/util.ts',
  '@@ -1,2 +1,5 @@',
  " export const VERSION = '1';",
  '+export function noop() {',
  '+  return undefined;',
  '+}',
  " export const OTHER = '2';",
].join('\n');

const BETA = [
  'diff --git a/src/beta.ts b/src/beta.ts',
  'index 9999999..aaaaaaa 100644',
  '--- a/src/beta.ts',
  '+++ b/src/beta.ts',
  '@@ -5,2 +5,5 @@',
  ' const base = 1;',
  '+function beta() {',
  '+  return base;',
  '+}',
  ' const other = 2;',
].join('\n');

const SCAFFOLD = [
  'diff --git a/scaffold/config.json b/scaffold/config.json',
  'index 5555555..6666666 100644',
  '--- a/scaffold/config.json',
  '+++ b/scaffold/config.json',
  '@@ -1,3 +1,11 @@',
  ' {',
  '+  "a": 1,',
  '+  "b": 2,',
  '+  "c": 3,',
  '+  "d": 4,',
  '+  "e": 5,',
  '+  "f": 6,',
  '+  "g": 7,',
  '+  "h": 8,',
  '   "z": 0',
  ' }',
].join('\n');

const BINARY = [
  'diff --git a/assets/logo.png b/assets/logo.png',
  'index 7777777..8888888 100644',
  'Binary files a/assets/logo.png and b/assets/logo.png differ',
].join('\n');

const SECTIONS: Readonly<Record<string, string>> = {
  handler: HANDLER,
  util: UTIL,
  beta: BETA,
  scaffold: SCAFFOLD,
  binary: BINARY,
};

const OPTIONS: WalkthroughOptions = { base: 'a1b2c3d', scaffoldPaths: ['scaffold/'], n: 3 };

function diffOf(order: readonly string[]): string {
  return `${order.map((name) => SECTIONS[name]!).join('\n')}\n`;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('the widest hunks of the candidate come back, largest first', () => {
  const picks = pickWalkthroughHunks(
    diffOf(['handler', 'util', 'scaffold', 'binary', 'beta']),
    OPTIONS,
  );
  assert.deepEqual(
    picks.map((hunk) => hunk.path),
    ['src/handler.ts', 'src/beta.ts', 'src/util.ts'],
  );
  assert.deepEqual(picks[0], {
    path: 'src/handler.ts',
    offset: 12,
    heading: 'export function handle(event) {',
    added: 6,
    removed: 1,
    changed: 7,
    depthDelta: 6,
  });
  assert.deepEqual(picks[2], {
    path: 'src/util.ts',
    offset: 1,
    heading: '',
    added: 3,
    removed: 0,
    changed: 3,
    depthDelta: 2,
  });
  assert.ok(Object.isFrozen(picks));
  assert.ok(Object.isFrozen(picks[0]!));
});

test('shuffling the file order in the diff gives the same picks', () => {
  const orders = [
    ['handler', 'util', 'beta', 'scaffold', 'binary'],
    ['binary', 'beta', 'scaffold', 'util', 'handler'],
    ['util', 'scaffold', 'handler', 'binary', 'beta'],
    ['scaffold', 'binary', 'handler', 'beta', 'util'],
  ];
  const first = pickWalkthroughHunks(diffOf(orders[0]!), OPTIONS);
  for (const order of orders.slice(1)) {
    assert.deepEqual(pickWalkthroughHunks(diffOf(order), OPTIONS), first);
  }
});

test('a binary file and a scaffold path carry no anchor', () => {
  const scaffoldOnly = diffOf(['scaffold', 'binary']);
  assert.deepEqual(
    parseHunks(scaffoldOnly).map((hunk) => hunk.path),
    ['scaffold/config.json'],
  );
  refusal(() => pickWalkthroughHunks(scaffoldOnly, OPTIONS), 'CANNOT_ISOLATE');

  const every = pickWalkthroughHunks(diffOf(['handler', 'util', 'scaffold', 'binary', 'beta']), {
    base: 'a1b2c3d',
    scaffoldPaths: ['scaffold'],
    n: 10,
  });
  assert.equal(every.length, 3);
  assert.ok(every.every((hunk) => hunk.path.startsWith('src/')));
  assert.equal(every[0]!.changed, 7);
});

test('a tie goes to the deeper change, then to the path, then to the offset', () => {
  const flat = [
    'diff --git a/src/aflat.ts b/src/aflat.ts',
    'index 1212121..3434343 100644',
    '--- a/src/aflat.ts',
    '+++ b/src/aflat.ts',
    '@@ -1,1 +1,4 @@',
    ' const flat = 1;',
    '+const one = 1;',
    '+const two = 2;',
    '+const three = 3;',
  ].join('\n');
  const nested = [
    'diff --git a/src/znested.ts b/src/znested.ts',
    'index 5656565..7878787 100644',
    '--- a/src/znested.ts',
    '+++ b/src/znested.ts',
    '@@ -1,1 +1,4 @@',
    ' const nested = 1;',
    '+function outer() {',
    '+    return nested;',
    '+}',
  ].join('\n');
  const deeperFirst = pickWalkthroughHunks(`${flat}\n${nested}\n`, { base: 'a1b2c3d', n: 2 });
  assert.deepEqual(
    deeperFirst.map((hunk) => [hunk.path, hunk.changed, hunk.depthDelta]),
    [
      ['src/znested.ts', 3, 4],
      ['src/aflat.ts', 3, 0],
    ],
  );

  const twice = [
    'diff --git a/src/twice.ts b/src/twice.ts',
    'index abc1234..def5678 100644',
    '--- a/src/twice.ts',
    '+++ b/src/twice.ts',
    '@@ -1,1 +1,3 @@',
    ' const a = 1;',
    '+const b = 2;',
    '+const c = 3;',
    '@@ -20,1 +22,3 @@',
    ' const z = 26;',
    '+const y = 25;',
    '+const x = 24;',
  ].join('\n');
  const inOrder = pickWalkthroughHunks(`${twice}\n`, { base: 'a1b2c3d', n: 2 });
  assert.deepEqual(
    inOrder.map((hunk) => [hunk.changed, hunk.offset]),
    [
      [2, 1],
      [2, 22],
    ],
  );
});

test('a walk-through needs a base, a count and a diff it can read', () => {
  const diff = diffOf(['handler']);
  refusal(
    () => pickWalkthroughHunks(diff, { scaffoldPaths: ['scaffold/'] }),
    'BASE_REQUIRED',
  );
  refusal(() => pickWalkthroughHunks(diff, { base: '  ' }), 'BASE_REQUIRED');
  refusal(
    () => pickWalkthroughHunks(diff, undefined as unknown as WalkthroughOptions),
    'BASE_REQUIRED',
  );
  refusal(() => pickWalkthroughHunks(diff, { base: 'a1b2c3d', n: 0 }), 'INVALID_WALKTHROUGH');
  refusal(() => pickWalkthroughHunks(diff, { base: 'a1b2c3d', n: 1.5 }), 'INVALID_WALKTHROUGH');
  refusal(
    () =>
      pickWalkthroughHunks(diff, {
        base: 'a1b2c3d',
        scaffoldPaths: [' '] as unknown as readonly string[],
      }),
    'INVALID_WALKTHROUGH',
  );
  refusal(
    () => pickWalkthroughHunks(42 as unknown as string, { base: 'a1b2c3d' }),
    'INVALID_WALKTHROUGH',
  );
  refusal(() => pickWalkthroughHunks('', { base: 'a1b2c3d' }), 'CANNOT_ISOLATE');
});

test('a new file and a deleted file are read off the side that has a path', () => {
  const added = [
    'diff --git a/src/fresh.ts b/src/fresh.ts',
    'new file mode 100644',
    'index 0000000..abcdef1',
    '--- /dev/null',
    '+++ b/src/fresh.ts',
    '@@ -0,0 +1,3 @@',
    '+export function fresh() {',
    '+  return 1;',
    '+}',
  ].join('\n');
  const removed = [
    'diff --git a/src/gone.ts b/src/gone.ts',
    'deleted file mode 100644',
    'index abcdef1..0000000',
    '--- a/src/gone.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-const gone = 1;',
    '-const also = 2;',
  ].join('\n');

  assert.deepEqual(
    parseHunks(`${added}\n${removed}\n`).map((hunk) => [hunk.path, hunk.changed, hunk.offset]),
    [
      ['src/fresh.ts', 3, 1],
      ['src/gone.ts', 2, 0],
    ],
  );
});

test('a changed line that looks like a file header is still a line', () => {
  const tricky = [
    'diff --git a/src/tricky.md b/src/tricky.md',
    'index 1111111..2222222 100644',
    '--- a/src/tricky.md',
    '+++ b/src/tricky.md',
    '@@ -1,3 +1,2 @@',
    '-- a dash list item',
    '--- a header-looking line',
    '-+++ another one',
    '+- one dash item',
    '+--- rewritten header',
  ].join('\n');

  assert.deepEqual(
    parseHunks(`${tricky}\n`).map((hunk) => [hunk.path, hunk.added, hunk.removed]),
    [['src/tricky.md', 2, 3]],
  );
});
