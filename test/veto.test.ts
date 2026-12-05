import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyChain } from '../src/chain.ts';
import { SealedLoopError } from '../src/errors.ts';
import { Loop } from '../src/loop.ts';
import { evaluateRule } from '../src/outcome.ts';
import type { GateTrace, RuleOutcome } from '../src/outcome.ts';
import { NOT_ASSESSED } from '../src/rating.ts';
import type { Rating } from '../src/rating.ts';
import { createRubric } from '../src/rubric.ts';
import type { Rubric } from '../src/rubric.ts';
import { addEvidence, draftScorecard, setRating } from '../src/scorecard.ts';
import type { Scorecard } from '../src/scorecard.ts';
import { MemoryStore } from '../src/store.ts';

const LOOP = 'loop-21';
const CAND = 'cand-11';
const NOTE = 'Claimed the migration as his own; the commit log names two others.';
const REASON = 'Checked the repository with him: the claim was a misreading, not a lie.';
const ARB_REASON = 'The panel split on integrity; the follow-up call settled it.';

type Ratings = Readonly<Record<string, Rating>>;
type Filing = readonly [string, Ratings];

const CLEAR: Ratings = { integrity: 'in-strong', testing: 'te-strong' };
const VETOED: Ratings = { integrity: 'in-concern', testing: 'te-strong' };

function rubric(): Rubric {
  return createRubric({
    role: 'Backend Engineer',
    minEvidenceChars: 20,
    minReasonChars: 20,
    competencies: [
      {
        id: 'integrity',
        mustHave: true,
        bar: 2,
        veto: 'in-concern',
        anchors: [
          { id: 'in-concern', level: 1, label: 'Concern', description: 'Takes credit for other work.' },
          { id: 'in-clear', level: 2, label: 'Clear', description: 'Names what was his.' },
          { id: 'in-strong', level: 3, label: 'Strong', description: 'Names his own mistakes first.' },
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

function gateOf(outcome: RuleOutcome, competencyId: string): GateTrace {
  const gate = outcome.trace.gates.find((filed) => filed.competencyId === competencyId);
  if (gate === undefined) {
    throw new Error(`${competencyId} is not a gate of this rubric`);
  }
  return gate;
}

function cardIdOf(loop: Loop, interviewerId: string): string {
  const filed = loop.revealedCards(CAND).find((read) => read.interviewerId === interviewerId);
  if (filed === undefined) {
    throw new Error(`${interviewerId} filed no card for ${CAND}`);
  }
  return filed.cardId;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('a rating on the veto anchor holds the outcome below-rule', () => {
  const outcome = evaluateRule(
    opened([
      ['eng-3', VETOED],
      ['eng-4', CLEAR],
    ]),
    CAND,
  );

  assert.equal(outcome.status, 'below-rule');
  const integrity = gateOf(outcome, 'integrity');
  assert.equal(integrity.status, 'below-bar');
  assert.equal(integrity.reason, 'UNRESOLVED_VETO');
  assert.equal(integrity.arbitration, null);
  assert.equal(integrity.veto?.anchor, 'in-concern');
  assert.equal(integrity.veto?.resolved, false);
  assert.deepEqual(
    integrity.veto?.raised.map((raise) => [raise.interviewerId, raise.override]),
    [['eng-3', null]],
  );
  assert.deepEqual([...integrity.counted], [1, 3]);

  const testing = gateOf(outcome, 'testing');
  assert.equal(testing.status, 'meets-bar');
  assert.equal(testing.veto, null);
});

test('an override is recorded in a named human name and the veto rating stays', () => {
  const loop = opened([
    ['eng-3', VETOED],
    ['eng-4', CLEAR],
  ]);
  const cardId = cardIdOf(loop, 'eng-3');

  const override = loop.overrideVeto(cardId, 'integrity', { by: 'hm-1', reason: REASON });
  assert.equal(override.by, 'hm-1');
  assert.equal(override.cardId, cardId);
  assert.equal(override.competencyId, 'integrity');
  assert.equal(override.candidateRef, CAND);
  assert.equal(override.seq, loop.chain(CAND).length - 1);
  assert.equal(loop.chain(CAND)[override.seq]?.kind, 'override-veto');
  assert.deepEqual(verifyChain(loop.chain(CAND)), { ok: true });
  assert.equal(loop.readText(CAND, override.reasonDigest).status, 'PRESENT');
  assert.deepEqual([...loop.vetoOverrides(CAND)], [override]);

  const held = evaluateRule(loop, CAND);
  assert.equal(held.status, 'blocked');
  const integrity = gateOf(held, 'integrity');
  assert.equal(integrity.reason, 'ARBITRATION_REQUIRED');
  assert.equal(integrity.veto?.resolved, true);
  assert.equal(integrity.veto?.raised[0]?.override?.by, 'hm-1');
  assert.equal(integrity.veto?.raised[0]?.override?.seq, override.seq);
  assert.equal(integrity.veto?.raised[0]?.override?.reasonDigest, override.reasonDigest);

  loop.arbitrate(CAND, 'integrity', { by: 'hm-1', resolution: 'meets-bar', reason: ARB_REASON });
  assert.equal(evaluateRule(loop, CAND).status, 'meets-rule');
  assert.equal(loop.revealedCards(CAND)[0]!.ratings['integrity'], 'in-concern');
  assert.equal(loop.currentRatings(cardId)['integrity'], 'in-concern');
});

test('a veto override is refused except as a named human with a written reason', () => {
  const of = rubric();
  const loop = new Loop({ loopId: LOOP, store: new MemoryStore() });
  loop.assign(CAND, ['eng-3', 'eng-4']);
  const vetoed = loop.submit(card(of, 'eng-3', VETOED));
  const clear = loop.submit(card(of, 'eng-4', CLEAR));

  refusal(
    () => loop.overrideVeto(vetoed.cardId, 'integrity', { by: 'hm-1', reason: REASON }),
    'NOT_REVEALED',
  );
  loop.openDebrief(CAND, 'hm-1');

  refusal(
    () =>
      loop.overrideVeto(vetoed.cardId, 'integrity', {
        by: { id: 'bot-1', kind: 'assistant' },
        reason: REASON,
      }),
    'ASSISTANT_NOT_ALLOWED',
  );
  refusal(
    () => loop.overrideVeto(vetoed.cardId, 'integrity', { by: '  ', reason: REASON }),
    'INVALID_OVERRIDE',
  );
  refusal(
    () => loop.overrideVeto(vetoed.cardId, 'integrity', { by: 'hm-1', reason: '   ' }),
    'INVALID_OVERRIDE',
  );
  refusal(
    () => loop.overrideVeto(vetoed.cardId, 'integrity', { by: 'hm-1', reason: 'Fine by me.' }),
    'INVALID_OVERRIDE',
  );
  refusal(
    () => loop.overrideVeto(vetoed.cardId, 'vibes', { by: 'hm-1', reason: REASON }),
    'UNKNOWN_COMPETENCY',
  );
  refusal(
    () => loop.overrideVeto(vetoed.cardId, 'testing', { by: 'hm-1', reason: REASON }),
    'NO_VETO',
  );
  refusal(
    () => loop.overrideVeto(clear.cardId, 'integrity', { by: 'hm-1', reason: REASON }),
    'NO_VETO',
  );
  refusal(
    () => loop.overrideVeto('card-9', 'integrity', { by: 'hm-1', reason: REASON }),
    'UNKNOWN_CARD',
  );

  assert.deepEqual([...loop.vetoOverrides(CAND)], []);
  assert.equal(loop.chain(CAND).length, 3);
  assert.equal(evaluateRule(loop, CAND).status, 'below-rule');
});
