import assert from 'node:assert/strict';
import { test } from 'node:test';

import { verifyChain } from '../src/chain.ts';
import { SealedLoopError } from '../src/errors.ts';
import { Loop } from '../src/loop.ts';
import { evaluateRule } from '../src/outcome.ts';
import type { GateTrace, RuleOutcome } from '../src/outcome.ts';
import { createRubric } from '../src/rubric.ts';
import type { Rubric } from '../src/rubric.ts';
import {
  addEvidence,
  checkSubmittable,
  confirmNote,
  draftScorecard,
  setRating,
} from '../src/scorecard.ts';
import type { Scorecard } from '../src/scorecard.ts';
import { MemoryStore } from '../src/store.ts';
import type { DecisionKind } from '../src/store.ts';
import { digestOf } from '../src/vault.ts';

const LOOP = 'loop-14';
const CAND = 'cand-7';
const NOTE = 'Named the failing case and walked the rollback path.';
const BOT = { id: 'bot-1', kind: 'assistant' as const };
const OVERRIDE_REASON = 'The breach was a misread transcript, checked against the recording.';
const DECISION_REASON = 'The team carries the risk and both references were unambiguous.';
const ARB_REASON = 'The follow-up on ownership settled the disagreement.';
const SHORT = 'Felt fine.';

function rubric(): Rubric {
  return createRubric({
    role: 'Backend Engineer',
    minEvidenceChars: 20,
    minReasonChars: 30,
    competencies: [
      {
        id: 'integrity',
        mustHave: true,
        bar: 2,
        veto: 'in-breach',
        anchors: [
          { id: 'in-breach', level: 1, label: 'Breach', description: 'Misrepresented the work.' },
          { id: 'in-sound', level: 2, label: 'Sound', description: 'Owns the gaps.' },
          { id: 'in-exemplary', level: 3, label: 'Exemplary', description: 'Names mistakes first.' },
        ],
      },
    ],
  });
}

function drafted(of: Rubric): Scorecard {
  const card = draftScorecard(of, { loopId: LOOP, candidateRef: CAND, interviewerId: 'eng-3' });
  return setRating(card, 'integrity', 'in-exemplary');
}

function filled(of: Rubric, interviewerId: string, rating: string): Scorecard {
  const card = draftScorecard(of, { loopId: LOOP, candidateRef: CAND, interviewerId });
  return addEvidence(setRating(card, 'integrity', rating), 'integrity', NOTE, interviewerId);
}

function panelOf(ratings: readonly (readonly [string, string])[]): Loop {
  const of = rubric();
  const loop = new Loop({ loopId: LOOP, store: new MemoryStore() });
  loop.assign(
    CAND,
    ratings.map(([interviewerId]) => interviewerId),
  );
  for (const [interviewerId, rating] of ratings) {
    loop.submit(filled(of, interviewerId, rating));
  }
  return loop;
}

function vetoPanel(): { loop: Loop; cardId: string } {
  const of = rubric();
  const loop = new Loop({ loopId: LOOP, store: new MemoryStore() });
  loop.assign(CAND, ['eng-3', 'eng-4']);
  const filed = loop.submit(filled(of, 'eng-3', 'in-breach'));
  loop.submit(filled(of, 'eng-4', 'in-exemplary'));
  return { loop, cardId: filed.cardId };
}

function gateOf(outcome: RuleOutcome, competencyId: string): GateTrace {
  const gate = outcome.trace.gates.find((filed) => filed.competencyId === competencyId);
  if (gate === undefined) {
    throw new Error(`${competencyId} is not a gate of this rubric`);
  }
  return gate;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('a rubric declares its veto anchor and the length a reason has to reach', () => {
  const of = rubric();
  assert.equal(of.competencies[0]!.veto, 'in-breach');
  assert.equal(of.minReasonChars, 30);
  assert.notEqual(createRubric({ ...describe(of), minReasonChars: 31 }).rubricHash, of.rubricHash);

  refusal(
    () => createRubric({ ...describe(of), competencies: [{ ...plain(of), veto: 'in-absent' }] }),
    'INVALID_RUBRIC',
  );
  refusal(() => createRubric({ ...describe(of), minReasonChars: 0 }), 'INVALID_RUBRIC');
  assert.equal(
    createRubric({ ...describe(of), competencies: [plain(of)] }).competencies[0]!.veto,
    null,
  );
});

test('an assistant-drafted note waits for the human author to confirm it', () => {
  const of = rubric();
  const loop = new Loop({ loopId: LOOP, store: new MemoryStore() });
  loop.assign(CAND, ['eng-3', 'eng-4']);

  const assisted = addEvidence(drafted(of), 'integrity', NOTE, BOT);
  assert.deepEqual(
    assisted.assistantDrafted.map((note) => [note.digest, note.draftedBy, note.confirmedBy]),
    [[digestOf(NOTE), 'bot-1', null]],
  );
  assert.ok(Object.isFrozen(assisted.assistantDrafted));
  refusal(() => checkSubmittable(assisted), 'EVIDENCE_REQUIRED');
  refusal(() => loop.submit(assisted), 'EVIDENCE_REQUIRED');

  refusal(() => confirmNote(assisted, digestOf(NOTE), BOT), 'ASSISTANT_NOT_ALLOWED');
  refusal(() => confirmNote(assisted, digestOf(NOTE), 'eng-4'), 'NOT_AUTHOR');
  refusal(() => confirmNote(assisted, digestOf(NOTE), ' '), 'INVALID_CONFIRMATION');
  refusal(() => confirmNote(assisted, 'nowhere', 'eng-3'), 'UNKNOWN_NOTE');

  const confirmed = confirmNote(assisted, digestOf(NOTE), 'eng-3');
  assert.equal(confirmed.assistantDrafted[0]!.confirmedBy, 'eng-3');
  assert.equal(assisted.assistantDrafted[0]!.confirmedBy, null);
  assert.equal(confirmNote(confirmed, digestOf(NOTE), 'eng-3'), confirmed);

  const filed = loop.submit(confirmed);
  assert.equal(filed.assistantDrafted[0]!.draftedBy, 'bot-1');
  assert.equal(filed.assistantDrafted[0]!.confirmedBy, 'eng-3');
});

test('a note a human files carries no assistant mark', () => {
  const written = addEvidence(drafted(rubric()), 'integrity', NOTE, 'eng-3');
  assert.deepEqual([...written.assistantDrafted], []);
  checkSubmittable(written);
});

test('an assistant may draft but never file, amend, arbitrate, override or decide', () => {
  const of = rubric();
  const loop = new Loop({ loopId: LOOP, store: new MemoryStore() });
  loop.assign(CAND, ['eng-3', 'eng-4']);
  const card = filled(of, 'eng-3', 'in-breach');
  refusal(() => loop.submit(card, BOT), 'ASSISTANT_NOT_ALLOWED');
  refusal(() => loop.submit(card, 'eng-4'), 'NOT_AUTHOR');

  const filed = loop.submit(card);
  loop.submit(filled(of, 'eng-4', 'in-exemplary'));
  loop.openDebrief(CAND, 'hm-1');

  refusal(
    () => loop.amend(filed.cardId, 'integrity', 'in-sound', { by: BOT, reason: ARB_REASON }),
    'ASSISTANT_NOT_ALLOWED',
  );
  refusal(
    () => loop.arbitrate(CAND, 'integrity', { by: BOT, resolution: 'meets-bar', reason: ARB_REASON }),
    'ASSISTANT_NOT_ALLOWED',
  );
  refusal(
    () => loop.overrideVeto(filed.cardId, 'integrity', { by: BOT, reason: OVERRIDE_REASON }),
    'ASSISTANT_NOT_ALLOWED',
  );
  refusal(
    () => loop.finalize(CAND, { by: BOT, decision: 'hire', reason: DECISION_REASON }),
    'ASSISTANT_NOT_ALLOWED',
  );
});

test('a veto holds the outcome below the rule until a named human overrides it', () => {
  const { loop, cardId } = vetoPanel();
  refusal(
    () => loop.overrideVeto(cardId, 'integrity', { by: 'hm-1', reason: OVERRIDE_REASON }),
    'NOT_REVEALED',
  );
  loop.openDebrief(CAND, 'hm-1');

  const held = evaluateRule(loop, CAND);
  assert.equal(held.status, 'below-rule');
  const gate = gateOf(held, 'integrity');
  assert.equal(gate.status, 'below-bar');
  assert.equal(gate.reason, 'UNRESOLVED_VETO');
  assert.equal(gate.veto?.anchor, 'in-breach');
  assert.equal(gate.veto?.resolved, false);
  assert.deepEqual(
    gate.veto?.raised.map((raise) => [raise.interviewerId, raise.cardId, raise.override]),
    [['eng-3', cardId, null]],
  );

  const override = loop.overrideVeto(cardId, 'integrity', {
    by: 'hm-1',
    reason: OVERRIDE_REASON,
  });
  assert.equal(override.by, 'hm-1');
  assert.equal(override.seq, loop.chain(CAND).length - 1);
  assert.deepEqual(verifyChain(loop.chain(CAND)), { ok: true });
  assert.equal(loop.readText(CAND, override.reasonDigest).status, 'PRESENT');
  assert.deepEqual([...loop.vetoOverrides(CAND)], [override]);

  const after = evaluateRule(loop, CAND);
  assert.equal(after.status, 'blocked');
  const settled = gateOf(after, 'integrity');
  assert.equal(settled.reason, 'ARBITRATION_REQUIRED');
  assert.equal(settled.veto?.resolved, true);
  assert.equal(settled.veto?.raised[0]?.override?.seq, override.seq);
  assert.equal(loop.revealedCards(CAND)[0]!.ratings['integrity'], 'in-breach');

  loop.arbitrate(CAND, 'integrity', { by: 'hm-1', resolution: 'meets-bar', reason: ARB_REASON });
  assert.equal(evaluateRule(loop, CAND).status, 'meets-rule');
});

test('a veto override is refused without a human and a reason long enough to read', () => {
  const { loop, cardId } = vetoPanel();
  loop.openDebrief(CAND, 'hm-1');

  refusal(
    () => loop.overrideVeto(cardId, 'integrity', { by: ' ', reason: OVERRIDE_REASON }),
    'INVALID_OVERRIDE',
  );
  refusal(() => loop.overrideVeto(cardId, 'integrity', { by: 'hm-1', reason: SHORT }), 'INVALID_OVERRIDE');
  refusal(() => loop.overrideVeto(cardId, 'integrity', { by: 'hm-1', reason: '   ' }), 'INVALID_OVERRIDE');
  refusal(
    () => loop.overrideVeto('nowhere', 'integrity', { by: 'hm-1', reason: OVERRIDE_REASON }),
    'UNKNOWN_CARD',
  );
  refusal(
    () => loop.overrideVeto(cardId, 'vibes', { by: 'hm-1', reason: OVERRIDE_REASON }),
    'UNKNOWN_COMPETENCY',
  );

  const unvetoed = loop.revealedCards(CAND)[1]!.cardId;
  refusal(
    () => loop.overrideVeto(unvetoed, 'integrity', { by: 'hm-1', reason: OVERRIDE_REASON }),
    'NO_VETO',
  );
});

test('a decision that departs from the rule carries a reason or is refused', () => {
  const { loop } = vetoPanel();
  refusal(() => loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire' }), 'NOT_REVEALED');
  loop.openDebrief(CAND, 'hm-1');
  assert.equal(evaluateRule(loop, CAND).status, 'below-rule');

  refusal(
    () => loop.finalize(CAND, { by: 'hm-1', decision: 'maybe' as unknown as DecisionKind }),
    'INVALID_DECISION',
  );
  refusal(() => loop.finalize('cand-9', { by: 'hm-1', decision: 'no-hire' }), 'UNKNOWN_CANDIDATE');
  refusal(() => loop.finalize(CAND, { by: 'hm-1', decision: 'hire' }), 'DEVIATION_UNEXPLAINED');
  refusal(
    () => loop.finalize(CAND, { by: 'hm-1', decision: 'hire', reason: SHORT }),
    'DEVIATION_UNEXPLAINED',
  );

  const filed = loop.finalize(CAND, { by: 'hm-1', decision: 'hire', reason: DECISION_REASON });
  assert.equal(filed.departed, true);
  assert.equal(filed.ruleStatus, 'below-rule');
  assert.equal(filed.reasonDigest, digestOf(DECISION_REASON));
  assert.equal(filed.seq, loop.chain(CAND).length - 1);
  assert.deepEqual(verifyChain(loop.chain(CAND)), { ok: true });
  assert.equal(loop.readText(CAND, filed.reasonDigest!).status, 'PRESENT');
  assert.deepEqual(loop.decision(CAND), filed);
  assert.ok(Object.isFrozen(filed));

  refusal(
    () => loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: DECISION_REASON }),
    'ALREADY_FINALIZED',
  );
  assert.equal(gateOf(evaluateRule(loop, CAND), 'integrity').reason, 'UNRESOLVED_VETO');
});

test('a decision that follows the rule needs no reason', () => {
  const loop = panelOf([
    ['eng-3', 'in-sound'],
    ['eng-4', 'in-exemplary'],
  ]);
  loop.openDebrief(CAND, 'hm-1');
  assert.equal(evaluateRule(loop, CAND).status, 'meets-rule');

  refusal(() => loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire' }), 'DEVIATION_UNEXPLAINED');
  const filed = loop.finalize(CAND, { by: 'hm-1', decision: 'hire' });
  assert.equal(filed.departed, false);
  assert.equal(filed.reasonDigest, null);
  assert.equal(filed.ruleStatus, 'meets-rule');
});

test('a decision taken while the rule is blocked is a departure too', () => {
  const loop = panelOf([['eng-3', 'in-exemplary']]);
  loop.openDebrief(CAND, 'hm-1');
  assert.equal(evaluateRule(loop, CAND).status, 'blocked');

  refusal(() => loop.finalize(CAND, { by: 'hm-1', decision: 'hire' }), 'DEVIATION_UNEXPLAINED');
  refusal(() => loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire' }), 'DEVIATION_UNEXPLAINED');
  const filed = loop.finalize(CAND, { by: 'hm-1', decision: 'no-hire', reason: DECISION_REASON });
  assert.equal(filed.departed, true);
  assert.equal(filed.ruleStatus, 'blocked');
});

function describe(of: Rubric): { role: string; minEvidenceChars: number; competencies: [ReturnType<typeof plain>] } {
  return { role: of.role, minEvidenceChars: of.minEvidenceChars, competencies: [plain(of)] };
}

function plain(of: Rubric): {
  id: string;
  mustHave: boolean;
  bar: number;
  anchors: { id: string; level: number; label: string; description: string }[];
} {
  const competency = of.competencies[0]!;
  return {
    id: competency.id,
    mustHave: competency.mustHave,
    bar: competency.bar,
    anchors: competency.anchors.map((anchor) => ({ ...anchor })),
  };
}
