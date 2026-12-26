import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  Loop,
  MemoryStore,
  SealedLoopError,
  addEvidence,
  createRubric,
  digestOf,
  draftScorecard,
  setRating,
  traceDecision,
} from '../src/index.ts';
import type { ActorRef, DecisionTrace, Observation, Scorecard, TextRead } from '../src/index.ts';

const CANDIDATE = 'cand-7';
const COMPETENCY = 'systems-design';
const NOTE = 'Walked a rollback plan for the payment path.';
const OTHER_NOTE = 'Compared a queue with a cron job and named the cost.';
const REASON = 'Re-read the transcript and the level moved with it.';

const rubric = createRubric({
  role: 'Backend Engineer',
  minEvidenceChars: 20,
  minReasonChars: 20,
  competencies: [
    {
      id: COMPETENCY,
      mustHave: true,
      bar: 2,
      veto: 'sd-novice',
      anchors: [
        { id: 'sd-novice', level: 1, label: 'Novice', description: 'Sketches one service.' },
        { id: 'sd-working', level: 2, label: 'Working', description: 'Weighs two designs.' },
        { id: 'sd-strong', level: 3, label: 'Strong', description: 'Designs for failure.' },
      ],
    },
  ],
});

class EditableStore extends MemoryStore {
  edited = false;

  override readCards(candidateRef: string): readonly Scorecard[] {
    const cards = super.readCards(candidateRef);
    return this.edited
      ? cards.map((card) => ({ ...card, ratings: { [COMPETENCY]: 'sd-working' } }))
      : cards;
  }
}

function openLoop(store: MemoryStore = new MemoryStore()): Loop {
  const loop = new Loop({ loopId: 'loop-14', store });
  loop.assign(CANDIDATE, ['eng-3', 'eng-4']);
  return loop;
}

function file(loop: Loop, interviewerId: string, rating: string, note: string, by?: ActorRef): string {
  const draft = draftScorecard(rubric, {
    loopId: loop.loopId,
    candidateRef: CANDIDATE,
    interviewerId,
  });
  return loop.submit(addEvidence(setRating(draft, COMPETENCY, rating), COMPETENCY, note, by)).cardId;
}

function observed(trace: DecisionTrace, interviewerId: string): Observation {
  const found = trace.competencies[0]?.observations.find(
    (observation) => observation.interviewerId === interviewerId,
  );
  assert.ok(found);
  return found;
}

function textOf(read: TextRead | null | undefined): string | null {
  return read?.status === 'PRESENT' ? read.text : null;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('a decision reads back to the note each interviewer filed', () => {
  const loop = openLoop();
  file(loop, 'eng-3', 'sd-strong', NOTE);
  file(loop, 'eng-4', 'sd-working', OTHER_NOTE, { id: 'bot-1', kind: 'assistant' });
  loop.openDebrief(CANDIDATE, 'hm-1');
  const decision = loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  const trace = traceDecision(loop, CANDIDATE);
  assert.deepEqual(trace.decision, decision);
  assert.equal(trace.rubricHash, rubric.rubricHash);
  assert.equal(trace.reason, null);

  const strong = observed(trace, 'eng-3');
  assert.equal(strong.filed, 'sd-strong');
  assert.equal(strong.stood, 'sd-strong');
  assert.equal(textOf(strong.evidence[0]?.text), NOTE);
  assert.equal(strong.evidence[0]?.assistant, null);

  const working = observed(trace, 'eng-4');
  assert.equal(textOf(working.evidence[0]?.text), OTHER_NOTE);
  assert.deepEqual(working.evidence[0]?.assistant, {
    digest: digestOf(OTHER_NOTE),
    draftedBy: 'bot-1',
    confirmedBy: null,
  });
});

test('an amendment filed after the decision is not part of what was decided on', () => {
  const loop = openLoop();
  const cardId = file(loop, 'eng-3', 'sd-strong', NOTE);
  file(loop, 'eng-4', 'sd-working', OTHER_NOTE);
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.amend(cardId, COMPETENCY, 'sd-working', { by: 'eng-3', reason: REASON });
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });
  loop.amend(cardId, COMPETENCY, 'sd-novice', { by: 'eng-3', reason: 'Second thoughts.' });

  const seen = observed(traceDecision(loop, CANDIDATE), 'eng-3');
  assert.equal(loop.currentRatings(cardId)[COMPETENCY], 'sd-novice');
  assert.equal(seen.filed, 'sd-strong');
  assert.equal(seen.stood, 'sd-working');
  assert.equal(seen.amendments.length, 1);
  assert.equal(textOf(seen.amendments[0]?.reason), REASON);
});

test('the override, the arbitration and the decision carry their written reasons', () => {
  const loop = openLoop();
  const cardId = file(loop, 'eng-3', 'sd-novice', NOTE);
  file(loop, 'eng-4', 'sd-strong', OTHER_NOTE);
  loop.openDebrief(CANDIDATE, 'hm-1');
  const overridden = 'The concern came from a misread diagram.';
  const settled = 'The follow-up on the retry path settled it.';
  const decided = 'The panel agreed on the follow-up reading.';
  loop.overrideVeto(cardId, COMPETENCY, { by: 'hm-1', reason: overridden });
  loop.arbitrate(CANDIDATE, COMPETENCY, { by: 'hm-2', resolution: 'meets-bar', reason: settled });
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire', reason: decided });

  const trace = traceDecision(loop, CANDIDATE);
  const competency = trace.competencies[0];
  assert.equal(competency?.vetoOverrides[0]?.by, 'hm-1');
  assert.equal(textOf(competency?.vetoOverrides[0]?.reason), overridden);
  assert.equal(competency?.arbitrations[0]?.by, 'hm-2');
  assert.equal(textOf(competency?.arbitrations[0]?.reason), settled);
  assert.equal(textOf(trace.reason), decided);
});

test('an erased note is traced as erased and keeps its digest', () => {
  const loop = openLoop();
  file(loop, 'eng-3', 'sd-strong', NOTE);
  file(loop, 'eng-4', 'sd-working', OTHER_NOTE);
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });
  loop.eraseCandidate(CANDIDATE, { by: 'dpo-1', reason: 'The candidate asked for erasure.' });

  const note = observed(traceDecision(loop, CANDIDATE), 'eng-3').evidence[0];
  assert.equal(note?.digest, digestOf(NOTE));
  assert.equal(note?.text.status, 'ERASED');
});

test('a loop with no decision has nothing to trace', () => {
  const loop = openLoop();
  refusal(() => traceDecision(loop, CANDIDATE), 'NOT_FINALIZED');
  refusal(() => traceDecision(loop, 'cand-8'), 'UNKNOWN_CANDIDATE');
});

test('a card edited behind the API after the decision is named instead of traced', () => {
  const store = new EditableStore();
  const loop = openLoop(store);
  file(loop, 'eng-3', 'sd-strong', NOTE);
  file(loop, 'eng-4', 'sd-working', OTHER_NOTE);
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });
  store.edited = true;
  refusal(() => traceDecision(loop, CANDIDATE), 'TAMPERED');
});
