import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  Loop,
  MemoryStore,
  NOT_ASSESSED,
  SealedLoopError,
  addEvidence,
  createRubric,
  digestOf,
  draftScorecard,
  setRating,
  traceDecision,
} from '../src/index.ts';
import type {
  ActorRef,
  CompetencyObservations,
  DecisionTrace,
  Observation,
} from '../src/index.ts';

const CANDIDATE = 'cand-7';
const DESIGN = 'systems-design';
const COLLABORATION = 'collaboration';
const NOTE = 'Walked a rollback plan for the payment path.';
const OTHER_NOTE = 'Wrote the disagreement down before the meeting.';
const REASON = 'Re-read the transcript and the level moved with it.';
const DECIDED = 'The panel agreed on the follow-up reading.';

const rubric = createRubric({
  role: 'Backend Engineer',
  minEvidenceChars: 20,
  minReasonChars: 20,
  competencies: [
    {
      id: DESIGN,
      mustHave: true,
      bar: 2,
      anchors: [
        { id: 'sd-novice', level: 1, label: 'Novice', description: 'Sketches one service.' },
        { id: 'sd-working', level: 2, label: 'Working', description: 'Weighs two designs.' },
        { id: 'sd-strong', level: 3, label: 'Strong', description: 'Designs for failure.' },
      ],
    },
    {
      id: COLLABORATION,
      mustHave: false,
      bar: 2,
      anchors: [
        { id: 'co-novice', level: 1, label: 'Novice', description: 'Answers when asked.' },
        { id: 'co-working', level: 2, label: 'Working', description: 'Writes disagreement.' },
      ],
    },
  ],
});

interface Note {
  readonly on: string;
  readonly text: string;
  readonly by?: ActorRef;
}

function openLoop(panel: readonly string[] = ['eng-3', 'eng-4']): Loop {
  const loop = new Loop({ loopId: 'loop-14', store: new MemoryStore() });
  loop.assign(CANDIDATE, [...panel]);
  return loop;
}

function file(
  loop: Loop,
  interviewerId: string,
  design: string,
  notes: readonly Note[] = [],
  collaboration: string = NOT_ASSESSED,
): string {
  let card = draftScorecard(rubric, {
    loopId: loop.loopId,
    candidateRef: CANDIDATE,
    interviewerId,
  });
  card = setRating(card, DESIGN, design);
  card = setRating(card, COLLABORATION, collaboration);
  for (const note of notes) {
    card = addEvidence(card, note.on, note.text, note.by);
  }
  return loop.submit(card).cardId;
}

function competencyOf(trace: DecisionTrace, competencyId: string): CompetencyObservations {
  const found = trace.competencies.find((competency) => competency.competencyId === competencyId);
  assert.ok(found);
  return found;
}

function observed(trace: DecisionTrace, competencyId: string, interviewerId: string): Observation {
  const found = competencyOf(trace, competencyId).observations.find(
    (observation) => observation.interviewerId === interviewerId,
  );
  assert.ok(found);
  return found;
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('each note is traced under the competency it was filed for and nowhere else', () => {
  const loop = openLoop();
  file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  file(loop, 'eng-4', 'sd-working', [{ on: COLLABORATION, text: OTHER_NOTE }], 'co-working');
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  const trace = traceDecision(loop, CANDIDATE);
  assert.deepEqual(
    trace.competencies.map((competency) => [competency.competencyId, competency.mustHave]),
    [
      [DESIGN, true],
      [COLLABORATION, false],
    ],
  );
  assert.deepEqual(
    observed(trace, DESIGN, 'eng-3').evidence.map((note) => note.digest),
    [digestOf(NOTE)],
  );
  assert.deepEqual(observed(trace, DESIGN, 'eng-4').evidence, []);
  assert.deepEqual(
    observed(trace, COLLABORATION, 'eng-4').evidence.map((note) => note.digest),
    [digestOf(OTHER_NOTE)],
  );

  const silent = observed(trace, COLLABORATION, 'eng-3');
  assert.equal(silent.filed, NOT_ASSESSED);
  assert.equal(silent.stood, NOT_ASSESSED);
  assert.deepEqual(silent.evidence, []);
});

test('the same words on two cards keep the assistant mark on the drafted one only', () => {
  const loop = openLoop();
  file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  file(loop, 'eng-4', 'sd-working', [
    { on: DESIGN, text: NOTE, by: { id: 'bot-1', kind: 'assistant' } },
  ]);
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  const trace = traceDecision(loop, CANDIDATE);
  const written = observed(trace, DESIGN, 'eng-3').evidence[0];
  const drafted = observed(trace, DESIGN, 'eng-4').evidence[0];
  assert.equal(written?.digest, drafted?.digest);
  assert.equal(written?.assistant, null);
  assert.equal(drafted?.assistant?.draftedBy, 'bot-1');
});

test('the last of several amendments stands and moves only the card it names', () => {
  const loop = openLoop();
  file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  const cardId = file(loop, 'eng-4', 'sd-working');
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.amend(cardId, DESIGN, 'sd-strong', { by: 'eng-4', reason: REASON });
  loop.amend(cardId, DESIGN, 'sd-working', { by: 'eng-4', reason: 'The first reading was right.' });
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  const trace = traceDecision(loop, CANDIDATE);
  const moved = observed(trace, DESIGN, 'eng-4');
  assert.equal(moved.cardId, cardId);
  assert.equal(moved.filed, 'sd-working');
  assert.equal(moved.stood, 'sd-working');
  assert.deepEqual(
    moved.amendments.map((amendment) => amendment.level),
    ['sd-strong', 'sd-working'],
  );
  assert.deepEqual(observed(trace, DESIGN, 'eng-3').amendments, []);
  assert.equal(observed(trace, DESIGN, 'eng-3').stood, 'sd-strong');
  assert.deepEqual(observed(trace, COLLABORATION, 'eng-4').amendments, []);
});

test('a recused interviewer is not traced as an observer', () => {
  const loop = openLoop(['eng-3', 'eng-4', 'eng-5']);
  file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  file(loop, 'eng-4', 'sd-working');
  loop.recuse('eng-5', CANDIDATE, 'I managed this candidate for two years.');
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  for (const competency of traceDecision(loop, CANDIDATE).competencies) {
    assert.deepEqual(
      competency.observations.map((observation) => observation.interviewerId).sort(),
      ['eng-3', 'eng-4'],
    );
  }
});

test('erased reasons read as erased while the levels they moved still stand', () => {
  const loop = openLoop();
  const cardId = file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  file(loop, 'eng-4', 'sd-working');
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.amend(cardId, DESIGN, 'sd-working', { by: 'eng-3', reason: REASON });
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire', reason: DECIDED });
  loop.eraseCandidate(CANDIDATE, { by: 'dpo-1', reason: 'The candidate asked for erasure.' });

  const trace = traceDecision(loop, CANDIDATE);
  const seen = observed(trace, DESIGN, 'eng-3');
  assert.equal(seen.filed, 'sd-strong');
  assert.equal(seen.stood, 'sd-working');
  assert.equal(seen.amendments[0]?.reason.status, 'ERASED');
  assert.equal(seen.amendments[0]?.reasonDigest, digestOf(REASON));
  assert.equal(trace.reason?.status, 'ERASED');
  assert.equal(trace.reason?.digest, digestOf(DECIDED));
});

test('tracing is a read: it repeats, appends nothing and hands back frozen records', () => {
  const loop = openLoop();
  const cardId = file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  file(loop, 'eng-4', 'sd-working');
  loop.openDebrief(CANDIDATE, 'hm-1');
  loop.amend(cardId, DESIGN, 'sd-working', { by: 'eng-3', reason: REASON });
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  const entries = loop.chain(CANDIDATE).length;
  const trace = traceDecision(loop, CANDIDATE);
  assert.deepEqual(traceDecision(loop, CANDIDATE), trace);
  assert.equal(loop.chain(CANDIDATE).length, entries);

  const competency = competencyOf(trace, DESIGN);
  const observation = observed(trace, DESIGN, 'eng-3');
  assert.equal(observation.amendments.length, 1);
  assert.equal(observation.evidence.length, 1);
  for (const value of [
    trace,
    trace.competencies,
    competency,
    competency.observations,
    competency.arbitrations,
    competency.vetoOverrides,
    observation,
    observation.amendments,
    observation.amendments[0],
    observation.evidence,
    observation.evidence[0],
  ]) {
    assert.ok(Object.isFrozen(value));
  }
});

test('a decision on one candidate gives another nothing to trace', () => {
  const loop = openLoop();
  loop.assign('cand-8', ['eng-3', 'eng-4']);
  file(loop, 'eng-3', 'sd-strong', [{ on: DESIGN, text: NOTE }]);
  file(loop, 'eng-4', 'sd-working');
  loop.openDebrief(CANDIDATE, 'hm-1');
  refusal(() => traceDecision(loop, CANDIDATE), 'NOT_FINALIZED');
  loop.finalize(CANDIDATE, { by: 'hm-1', decision: 'hire' });

  assert.equal(traceDecision(loop, CANDIDATE).candidateRef, CANDIDATE);
  refusal(() => traceDecision(loop, 'cand-8'), 'NOT_FINALIZED');
});
