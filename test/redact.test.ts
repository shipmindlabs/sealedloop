import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SealedLoopError } from '../src/errors.ts';
import { redactSeries } from '../src/takehome/redact.ts';
import type { RedactOptions } from '../src/takehome/redact.ts';

const KEY = 'loop-14 take-home key';

const DENY = [
  'Ada Lovelace',
  'ada@example.com',
  'adalovelace',
  'Grace Hopper',
  'grace@example.com',
];

const REVIEWERS = ['eng-3', 'eng-4'];

const SERIES = [
  'From 9f1c0b5e3c0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b Mon Sep 17 00:00:00 2001',
  'From: Ada Lovelace <ada@example.com>',
  'Date: Tue, 3 Nov 2026 10:04:11 +0100',
  'Subject: [PATCH 1/2] feat: hold the retry budget in one place',
  'MIME-Version: 1.0',
  '',
  'The budget is read once per call instead of once per attempt.',
  '',
  'Signed-off-by: Ada Lovelace <ada@example.com>',
  'Co-authored-by: Grace Hopper <grace@example.com>',
  '---',
  ' src/retry.ts | 2 +-',
  '',
  'diff --git a/src/retry.ts b/src/retry.ts',
  '--- a/src/retry.ts',
  '+++ b/src/retry.ts',
  '@@ -1 +1 @@',
  '-const budget = 1;',
  '+const budget = 3;',
  '-----BEGIN PGP SIGNATURE-----',
  '',
  'iQIzBAABCgAdFiEEa0ff9d',
  '-----END PGP SIGNATURE-----',
  '',
  'From 0a1b2c3d4e5f60718293a4b5c6d7e8f901a2b3c4 Mon Sep 17 00:00:00 2001',
  'From: ada@example.com',
  'Date: Wed, 4 Nov 2026 22:41:09 +0100',
  'Subject: [PATCH 2/2] test: cover the ceiling',
  '',
  'Signed-off-by: ADA@example.com',
  '-----BEGIN SSH SIGNATURE-----',
  'U1NIU0lHAAAAA',
  '-----END SSH SIGNATURE-----',
  '',
].join('\n');

function redacted(at?: string): ReturnType<typeof redactSeries> {
  const options: RedactOptions =
    at === undefined
      ? { key: KEY, denyList: DENY, reviewerIds: REVIEWERS }
      : { key: KEY, denyList: DENY, reviewerIds: REVIEWERS, at };
  return redactSeries(SERIES, options);
}

function occurrences(text: string, needle: string): number {
  return text.split(needle).length - 1;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('every identity in the series reads as a stable pseudonym', () => {
  const series = redacted();
  assert.equal(series.pseudonyms.length, 2);
  for (const pseudonym of series.pseudonyms) {
    assert.match(pseudonym, /^candidate-[0-9a-f]{4}$/);
  }
  const author = series.pseudonyms[0]!;
  const coauthor = series.pseudonyms[1]!;
  assert.ok(series.patch.includes(`From: ${author} <${author}@example.invalid>`));
  assert.ok(series.patch.includes(`Co-authored-by: ${coauthor} <${coauthor}@example.invalid>`));
  // The bare address in the second patch and the shouted one in its trailer are one person.
  assert.equal(occurrences(series.patch, `From: ${author} <`), 2);
  assert.equal(occurrences(series.patch, `Signed-off-by: ${author} <`), 2);
  assert.ok(Object.isFrozen(series));
  assert.ok(Object.isFrozen(series.pseudonyms));
});

test('the dates are one fixed instant and the signature blocks are gone', () => {
  const series = redacted();
  assert.equal(occurrences(series.patch, 'Date: Thu, 1 Jan 1970 00:00:00 +0000'), 2);
  assert.ok(!series.patch.includes('+0100'));
  assert.ok(!series.patch.includes('SIGNATURE'));
  assert.ok(!series.patch.includes('iQIzBAABCgAdFiEEa0ff9d'));
  assert.ok(!series.patch.includes('U1NIU0lHAAAAA'));
  assert.equal(
    occurrences(redacted('2001-09-17T00:00:00.000Z').patch, 'Date: Mon, 17 Sep 2001 00:00:00 +0000'),
    2,
  );
});

test('everything that is not an identity, a date or a signature is passed through', () => {
  const series = redacted();
  assert.ok(series.patch.startsWith('From 9f1c0b5e3c0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b Mon Sep 17'));
  assert.ok(series.patch.includes('Subject: [PATCH 1/2] feat: hold the retry budget in one place'));
  assert.ok(series.patch.includes('diff --git a/src/retry.ts b/src/retry.ts'));
  assert.ok(series.patch.includes('-const budget = 1;\n+const budget = 3;'));
  assert.ok(series.patch.includes('The budget is read once per call instead of once per attempt.'));
});

test('a pseudonym is stable under one key and unrelated under another', () => {
  assert.equal(redacted().patch, redacted().patch);
  const other = redactSeries(SERIES, {
    key: 'loop-15 take-home key',
    denyList: DENY,
    reviewerIds: REVIEWERS,
  });
  assert.equal(other.pseudonyms.length, 2);
  assert.notDeepEqual([...other.pseudonyms], [...redacted().pseudonyms]);
});

test('nothing is returned while a declared name still reads in the output', () => {
  const leaky = [
    'From 9f1c0b5e3c0f1a2b3c4d5e6f7a8b9c0d1e2f3a4b Mon Sep 17 00:00:00 2001',
    'From: Ada Lovelace <ada@example.com>',
    'Date: Tue, 3 Nov 2026 10:04:11 +0100',
    'Subject: [PATCH] feat: hold the retry budget in one place',
    'Message-Id: <20261103090411.1-1-ada@example.com>',
    '',
    'Signed-off-by: Ada Lovelace <ada@example.com>',
    '',
  ].join('\n');
  assert.throws(
    () => redactSeries(leaky, { key: KEY, denyList: DENY, reviewerIds: REVIEWERS }),
    (error: unknown) =>
      error instanceof SealedLoopError &&
      error.code === 'REDACTION_INCOMPLETE' &&
      error.message.includes('ada@example.com') &&
      error.message.includes('line 5'),
  );
  const shouted = leaky.replace('Message-Id: <20261103090411.1-1-ada@example.com>', 'X-Note: ADALOVELACE wrote this');
  refusal(
    () => redactSeries(shouted, { key: KEY, denyList: DENY, reviewerIds: REVIEWERS }),
    'REDACTION_INCOMPLETE',
  );
});

test('the pseudonym map stays sealed until every reviewer has submitted', () => {
  const series = redacted();
  const author = series.pseudonyms[0]!;
  refusal(() => series.identityFor(author, []), 'IDENTITY_SEALED');
  refusal(() => series.identityFor(author, ['eng-3']), 'IDENTITY_SEALED');
  refusal(() => series.identityFor('candidate-nobody', ['eng-3']), 'IDENTITY_SEALED');
  assert.equal(series.identityFor(author, ['eng-4', 'eng-3']), 'Ada Lovelace <ada@example.com>');
  refusal(() => series.identityFor('candidate-nobody', REVIEWERS), 'UNKNOWN_PSEUDONYM');
});

test('a redaction that cannot be run as given is refused', () => {
  const of = (options: RedactOptions): (() => unknown) => () => redactSeries(SERIES, options);
  refusal(() => redactSeries('', { key: KEY, denyList: DENY, reviewerIds: REVIEWERS }), 'INVALID_REDACTION');
  refusal(of({ key: ' ', denyList: DENY, reviewerIds: REVIEWERS }), 'INVALID_REDACTION');
  refusal(of({ key: KEY, denyList: [], reviewerIds: REVIEWERS }), 'INVALID_REDACTION');
  refusal(of({ key: KEY, denyList: [' '], reviewerIds: REVIEWERS }), 'INVALID_REDACTION');
  refusal(of({ key: KEY, denyList: DENY, reviewerIds: [] }), 'INVALID_REDACTION');
  refusal(of({ key: KEY, denyList: DENY, reviewerIds: REVIEWERS, at: 'yesterday' }), 'INVALID_REDACTION');
  refusal(of(undefined as unknown as RedactOptions), 'INVALID_REDACTION');
});
