import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyChain } from '../src/chain.ts';
import { SealedLoopError } from '../src/errors.ts';
import { Loop } from '../src/loop.ts';
import { evaluateRule } from '../src/outcome.ts';
import { NOT_ASSESSED } from '../src/rating.ts';
import type { Rating } from '../src/rating.ts';
import { createRubric } from '../src/rubric.ts';
import type { Rubric } from '../src/rubric.ts';
import { addEvidence, draftScorecard, setRating } from '../src/scorecard.ts';
import type { Scorecard } from '../src/scorecard.ts';
import { MemoryStore } from '../src/store.ts';
import type { DecisionKind } from '../src/store.ts';
import { digestOf } from '../src/vault.ts';

const LOOP = 'loop-31';
const CAND = 'cand-17';
const NOTE = 'Walked the retry path on the whiteboard and named the failing case.';
const REASON = 'The reference call named a pattern this team cannot carry right now.';
const SHORT = 'Gut feel.';

type Ratings = Readonly<Record<string, Rating>>;
type Filing = readonly [string, Ratings];

const TOP: Ratings = { 'systems-design': 'sd-strong', testing: 'te-strong' };
const LOW: Ratings = { 'systems-design': 'sd-strong', testing: 'te-novice' };

function rubric(): Rubric {
  return createRubric({
    role: 'Backend Engineer',
    minEvidenceChars: 20,
    minReasonChars: 20,
    competencies: [
      {
        id: 'systems-design',
        mustHave: true,
        bar: 2,
        anchors: [
          { id: 'sd-novice', level: 1, label: 'Novice', description: 'Sketches one service.' },
          { id: 'sd-working', level: 2, label: 'Working', description: 'Names the tradeoff.' },
          { id: 'sd-strong', level: 3, label: 'Strong', description: 'Designs for failure.' },
        ],
      },
      {
        id: 'testing',
        mustHave: true,
        bar: 2,
        anchors: [
          { id: 'te-novice', level: 1, label: 'Novice', description: 'Tests the happy path.' },
          { id: 'te-working', level: 2, label: 'Working', description: 'Names a failing case.' },
          { id: 'te-strong', level: 3, label: 'Strong', description: 'Tests the boundaries.' },
        ],
      },
    ],
  });
}

function card(of: Rubric, interviewerId: string, ratings: Ratings): Scorecard {
  let built = draftScorecard(of, { loopId: LOOP, candidateRef: CAND, interviewerId });
  for (const [competencyId, rating] of Object.entries(ratings)) {
    built = setRating(built, competencyId, rating);
    if (rating !== NOT_ASSESSED) {
      built = addEvidence(built, competencyId, NOTE);
    }
  }
  return built;
}

function panelOf(filings: readonly Filing[]): Loop {
  const of = rubric();
  const loop = new Loop({ loopId: LOOP, store: new MemoryStore() });
  loop.assign(
    CAND,
    filings.map(([interviewerId]) => interviewerId),
  );
  for (const [interviewerId, ratings] of filings) {
    loop.submit(card(of, interviewerId, ratings));
  }
  return loop;
}

function opened(filings: readonly Filing[]): Loop {
  const loop = panelOf(filings);
  loop.openDebrief(CAND, 'hm-1');
  return loop;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('a decision that agrees with the rule is stored as it stands', () => {
  const loop = opened([
    ['eng-3', TOP],
    ['eng-4', TOP],
  ]);
  assert.equal(evaluateRule(loop, CAND).status, 'meets-rule');

  const filed = loop.finalize(CAND, { by: 'hm-1', decision: 'hire' });
  assert.deepEqual(filed, {
    candidateRef: CAND,
    by: 'hm-1',
    decision: 'hire',
    reasonDigest: null,
    departed: false,
    ruleStatus: 'meets-rule',
    seq: loop.chain(CAND).length - 1,
  });
  assert.ok(Object.isFrozen(filed));
  assert.equal(loop.chain(CAND)[filed.seq]?.kind, 'finalize');
  assert.deepEqual(verifyChain(loop.chain(CAND)), { ok: true });
  assert.deepEqual(loop.decision(CAND), filed);

  refusal(
    () => loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: REASON }),
    'ALREADY_FINALIZED',
  );
  assert.deepEqual(loop.decision(CAND), filed);
});

test('a no-hire beside a below-rule outcome agrees and may still carry a reason', () => {
  const loop = opened([
    ['eng-3', LOW],
    ['eng-4', LOW],
  ]);
  assert.equal(evaluateRule(loop, CAND).status, 'below-rule');

  const filed = loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: REASON });
  assert.equal(filed.departed, false);
  assert.equal(filed.ruleStatus, 'below-rule');
  assert.equal(filed.reasonDigest, digestOf(REASON));
  assert.equal(loop.readText(CAND, digestOf(REASON)).status, 'PRESENT');
});

test('a departure from the rule stands when the human writes a reason', () => {
  const loop = opened([
    ['eng-3', TOP],
    ['eng-4', TOP],
  ]);

  const filed = loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: REASON });
  assert.equal(filed.by, 'hm-1');
  assert.equal(filed.decision, 'no-hire');
  assert.equal(filed.departed, true);
  assert.equal(filed.ruleStatus, 'meets-rule');
  assert.equal(filed.reasonDigest, digestOf(REASON));
  assert.equal(filed.seq, loop.chain(CAND).length - 1);
  assert.deepEqual(verifyChain(loop.chain(CAND)), { ok: true });
  assert.equal(loop.readText(CAND, digestOf(REASON)).status, 'PRESENT');

  const blocked = opened([['eng-3', TOP]]);
  assert.equal(evaluateRule(blocked, CAND).status, 'blocked');
  const held = blocked.finalize(CAND, { by: 'hm-1', decision: 'hire', reason: REASON });
  assert.equal(held.departed, true);
  assert.equal(held.ruleStatus, 'blocked');
  assert.equal(held.reasonDigest, digestOf(REASON));
});

test('an unexplained departure from the rule is refused', () => {
  const met = opened([
    ['eng-3', TOP],
    ['eng-4', TOP],
  ]);
  const length = met.chain(CAND).length;
  refusal(() => met.finalize(CAND, { by: 'hm-1', decision: 'no-hire' }), 'DEVIATION_UNEXPLAINED');
  refusal(
    () => met.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: SHORT }),
    'DEVIATION_UNEXPLAINED',
  );
  refusal(
    () => met.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: '    ' }),
    'DEVIATION_UNEXPLAINED',
  );
  assert.equal(met.decision(CAND), undefined);
  assert.equal(met.chain(CAND).length, length);

  const below = opened([
    ['eng-3', LOW],
    ['eng-4', LOW],
  ]);
  refusal(() => below.finalize(CAND, { by: 'hm-1', decision: 'hire' }), 'DEVIATION_UNEXPLAINED');
  assert.equal(below.decision(CAND), undefined);

  const blocked = opened([['eng-3', TOP]]);
  refusal(() => blocked.finalize(CAND, { by: 'hm-1', decision: 'hire' }), 'DEVIATION_UNEXPLAINED');
  refusal(
    () => blocked.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: SHORT }),
    'DEVIATION_UNEXPLAINED',
  );
  assert.equal(blocked.decision(CAND), undefined);
});

test('a decision is refused except as a named human reading a revealed panel', () => {
  const loop = panelOf([
    ['eng-3', TOP],
    ['eng-4', TOP],
  ]);

  refusal(
    () =>
      loop.finalize(CAND, {
        by: { id: 'bot-1', kind: 'assistant' },
        decision: 'hire',
        reason: REASON,
      }),
    'ASSISTANT_NOT_ALLOWED',
  );
  refusal(() => loop.finalize(CAND, { by: '  ', decision: 'hire' }), 'INVALID_DECISION');
  refusal(
    () => loop.finalize(CAND, { by: 'hm-1', decision: 'maybe' as unknown as DecisionKind }),
    'INVALID_DECISION',
  );
  refusal(() => loop.finalize(CAND, { by: 'hm-1', decision: 'hire' }), 'NOT_REVEALED');
  refusal(() => loop.finalize('cand-9', { by: 'hm-1', decision: 'hire' }), 'UNKNOWN_CANDIDATE');
  assert.equal(loop.decision(CAND), undefined);
  assert.equal(loop.chain(CAND).length, 3);

  loop.openDebrief(CAND, 'hm-1');
  refusal(
    () => loop.finalize(CAND, { by: { id: 'bot-1', kind: 'assistant' }, decision: 'hire' }),
    'ASSISTANT_NOT_ALLOWED',
  );
  assert.equal(loop.finalize(CAND, { by: 'hm-1', decision: 'hire' }).decision, 'hire');
});
