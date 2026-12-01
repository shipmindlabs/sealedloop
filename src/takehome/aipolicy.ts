import { SealedLoopError } from '../errors.ts';

export type AiPolicy = 'allowed' | 'declared' | 'forbidden';

export type AiUse = 'none' | 'used';

export interface Stage {
  readonly id: string;
  readonly ai: AiPolicy;
}

export interface StageInput {
  readonly id: string;
  readonly ai: AiPolicy;
}

export interface Manifest {
  readonly aiUse?: AiUse;
  readonly tools?: readonly string[];
}

export type ManifestCheck =
  | {
      readonly ok: true;
      readonly stageId: string;
      readonly ai: AiPolicy;
      readonly aiUse: AiUse;
      readonly tools: readonly string[];
      readonly conflict: null;
    }
  | {
      readonly ok: false;
      readonly stageId: string;
      readonly ai: 'forbidden';
      readonly aiUse: 'used';
      readonly tools: readonly string[];
      readonly conflict: 'POLICY_CONFLICT';
    };

export function buildStages(value: unknown): Stage[] {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new SealedLoopError('INVALID_RUBRIC', 'stages must be an array');
  }
  const stages: Stage[] = [];
  const seen = new Set<string>();
  for (let index = 0; index < value.length; index += 1) {
    const stage = readStage(value[index], `stages[${index}]`);
    if (seen.has(stage.id)) {
      throw new SealedLoopError(
        'INVALID_RUBRIC',
        `stages[${index}].id repeats an earlier stage: ${stage.id}`,
      );
    }
    seen.add(stage.id);
    stages.push(stage);
  }
  return stages;
}

export function stageOf(stages: readonly Stage[], stageId: string): Stage {
  const id = typeof stageId === 'string' ? stageId.normalize('NFC') : '';
  const stage = stages.find((candidate) => candidate.id === id);
  if (stage === undefined) {
    throw new SealedLoopError('UNKNOWN_STAGE', `${display(stageId)} is not a stage of this rubric`);
  }
  return stage;
}

export function checkManifest(stage: Stage, manifest: Manifest): ManifestCheck {
  const declared = readStage(stage, 'stage');
  const record = readManifest(manifest, declared.id);
  const aiUse = record['aiUse'];
  if (aiUse !== 'none' && aiUse !== 'used') {
    throw new SealedLoopError(
      'DECLARATION_MISSING',
      `the manifest for ${declared.id} declares no aiUse; it says none, or used with the tools it used`,
    );
  }
  const tools = toolsOf(record['tools'], declared.id, aiUse);
  if (declared.ai === 'forbidden' && aiUse === 'used') {
    const conflict: ManifestCheck = {
      ok: false,
      stageId: declared.id,
      ai: 'forbidden',
      aiUse: 'used',
      tools,
      conflict: 'POLICY_CONFLICT',
    };
    return Object.freeze(conflict);
  }
  const held: ManifestCheck = {
    ok: true,
    stageId: declared.id,
    ai: declared.ai,
    aiUse,
    tools,
    conflict: null,
  };
  return Object.freeze(held);
}

function readStage(value: unknown, where: string): Stage {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SealedLoopError('INVALID_RUBRIC', `${where} must be an object`);
  }
  const record = value as Record<string, unknown>;
  const id = requireText(record['id'], `${where}.id`, 'INVALID_RUBRIC');
  const ai = record['ai'];
  if (ai !== 'allowed' && ai !== 'declared' && ai !== 'forbidden') {
    throw new SealedLoopError('INVALID_RUBRIC', `${where}.ai must be allowed, declared or forbidden`);
  }
  return { id, ai };
}

function readManifest(value: unknown, stageId: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SealedLoopError(
      'DECLARATION_MISSING',
      `the submission for ${stageId} carries no manifest to read a declaration from`,
    );
  }
  return value as Record<string, unknown>;
}

function toolsOf(value: unknown, stageId: string, aiUse: AiUse): readonly string[] {
  if (aiUse === 'none') {
    if (value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0)) {
      throw new SealedLoopError(
        'DECLARATION_MISSING',
        `the manifest for ${stageId} says aiUse none and lists tools beside it; only one of the two is the declaration`,
      );
    }
    return Object.freeze([]);
  }
  if (!Array.isArray(value) || value.length === 0) {
    throw new SealedLoopError(
      'DECLARATION_MISSING',
      `the manifest for ${stageId} says aiUse used and names no tools; used is declared with the tools it used`,
    );
  }
  const tools: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    tools.push(requireText(value[index], `tools[${index}]`, 'DECLARATION_MISSING'));
  }
  return Object.freeze(tools);
}

function requireText(value: unknown, field: string, code: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SealedLoopError(code, `${field} must be a non-empty string`);
  }
  return value.normalize('NFC');
}

function display(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}
