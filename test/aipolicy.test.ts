import assert from 'node:assert/strict';
import { test } from 'node:test';

import { canonicalize } from '../src/canonical.ts';
import { SealedLoopError } from '../src/errors.ts';
import { createRubric, reviseRubric } from '../src/rubric.ts';
import type { CompetencyInput, Rubric } from '../src/rubric.ts';
import { checkManifest, stageOf } from '../src/takehome/aipolicy.ts';
import type { Manifest, StageInput } from '../src/takehome/aipolicy.ts';

const COMPETENCIES: readonly CompetencyInput[] = [
  {
    id: 'systems-design',
    mustHave: true,
    bar: 2,
    anchors: [
      { id: 'sd-novice', level: 1, label: 'Novice', description: 'Sketches one service.' },
      { id: 'sd-working', level: 2, label: 'Working', description: 'Names the tradeoff.' },
    ],
  },
];

const STAGES: readonly StageInput[] = [
  { id: 'phone-screen', ai: 'allowed' },
  { id: 'take-home', ai: 'declared' },
  { id: 'onsite-coding', ai: 'forbidden' },
];

function rubric(stages: readonly StageInput[] = STAGES): Rubric {
  return createRubric({ role: 'Backend Engineer', competencies: COMPETENCIES, stages });
}

function refusal(block: () => unknown, code: string): void {
  assert.throws(block, (error: unknown) => error instanceof SealedLoopError && error.code === code);
}

test('stages keep their order and sit inside the rubric hash', () => {
  const of = rubric();
  assert.deepEqual([...of.stages], [...STAGES]);
  assert.ok(Object.isFrozen(of.stages));
  assert.equal(of.rubricHash, rubric().rubricHash);

  const moved = rubric([
    { id: 'phone-screen', ai: 'allowed' },
    { id: 'take-home', ai: 'forbidden' },
    { id: 'onsite-coding', ai: 'forbidden' },
  ]);
  assert.notEqual(moved.rubricHash, of.rubricHash);
  assert.notEqual(rubric([STAGES[1]!, STAGES[0]!, STAGES[2]!]).rubricHash, of.rubricHash);

  const bare = createRubric({ role: 'Backend Engineer', competencies: COMPETENCIES });
  assert.deepEqual([...bare.stages], []);
  assert.equal(bare.rubricHash, rubric([]).rubricHash);
  assert.notEqual(bare.rubricHash, of.rubricHash);
});

test('a mid-loop policy change forks the rubric and keeps the old hash as lineage', () => {
  const of = rubric();
  const revised = reviseRubric(of, { stages: [{ id: 'take-home', ai: 'forbidden' }] });
  assert.equal(revised.parent, of.rubricHash);
  assert.notEqual(revised.rubricHash, of.rubricHash);
  assert.deepEqual([...revised.stages], [{ id: 'take-home', ai: 'forbidden' }]);
  assert.deepEqual([...reviseRubric(of, { role: 'Backend Engineer II' }).stages], [...STAGES]);
});

test('a stage that cannot be frozen as given is refused', () => {
  refusal(() => rubric([{ id: 'take-home', ai: 'maybe' } as unknown as StageInput]), 'INVALID_RUBRIC');
  refusal(() => rubric([{ id: ' ', ai: 'allowed' }]), 'INVALID_RUBRIC');
  refusal(() => rubric([STAGES[1]!, STAGES[1]!]), 'INVALID_RUBRIC');
  refusal(() => rubric('take-home' as unknown as readonly StageInput[]), 'INVALID_RUBRIC');
  refusal(() => stageOf(rubric().stages, 'debrief'), 'UNKNOWN_STAGE');
});

test('a manifest that declares nothing is refused on every stage, allowed included', () => {
  for (const stage of rubric().stages) {
    refusal(() => checkManifest(stage, {}), 'DECLARATION_MISSING');
    refusal(() => checkManifest(stage, { tools: ['an assistant'] }), 'DECLARATION_MISSING');
    refusal(() => checkManifest(stage, { aiUse: 'maybe' } as unknown as Manifest), 'DECLARATION_MISSING');
    refusal(() => checkManifest(stage, undefined as unknown as Manifest), 'DECLARATION_MISSING');
  }
});

test('half a declaration is not one', () => {
  const stage = stageOf(rubric().stages, 'take-home');
  refusal(() => checkManifest(stage, { aiUse: 'used' }), 'DECLARATION_MISSING');
  refusal(() => checkManifest(stage, { aiUse: 'used', tools: [] }), 'DECLARATION_MISSING');
  refusal(() => checkManifest(stage, { aiUse: 'used', tools: [' '] }), 'DECLARATION_MISSING');
  refusal(() => checkManifest(stage, { aiUse: 'none', tools: ['an assistant'] }), 'DECLARATION_MISSING');
});

test('a declaration the policy allows reads back as it was declared', () => {
  const stages = rubric().stages;
  assert.deepEqual(
    checkManifest(stageOf(stages, 'take-home'), { aiUse: 'used', tools: ['an assistant'] }),
    {
      ok: true,
      stageId: 'take-home',
      ai: 'declared',
      aiUse: 'used',
      tools: ['an assistant'],
      conflict: null,
    },
  );
  assert.deepEqual(checkManifest(stageOf(stages, 'onsite-coding'), { aiUse: 'none' }), {
    ok: true,
    stageId: 'onsite-coding',
    ai: 'forbidden',
    aiUse: 'none',
    tools: [],
    conflict: null,
  });
});

test('used on a forbidden stage comes back as a conflict, not as a refusal', () => {
  const stage = stageOf(rubric().stages, 'onsite-coding');
  const check = checkManifest(stage, { aiUse: 'used', tools: ['an assistant', 'an autocomplete'] });
  assert.deepEqual(check, {
    ok: false,
    stageId: 'onsite-coding',
    ai: 'forbidden',
    aiUse: 'used',
    tools: ['an assistant', 'an autocomplete'],
    conflict: 'POLICY_CONFLICT',
  });
  assert.ok(Object.isFrozen(check));
  assert.equal(
    canonicalize(check),
    '{"ai":"forbidden","aiUse":"used","conflict":"POLICY_CONFLICT","ok":false,"stageId":"onsite-coding","tools":["an assistant","an autocomplete"]}',
  );
});
