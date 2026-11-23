import assert from 'node:assert/strict';
import { test } from 'node:test';

import { SealedLoopError } from '../src/errors.ts';
import { Loop } from '../src/loop.ts';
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
import { digestOf } from '../src/vault.ts';

const LOOP = 'loop-14';
const CAND = 'cand-7';
const NOTE = 'Named the failing case and walked the rollback path.';
const BOT = { id: 'bot-1', kind: 'assistant' as const };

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
