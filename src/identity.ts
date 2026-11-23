import { SealedLoopError } from './errors.ts';

export type IdentityKind = 'human' | 'assistant';

export interface Identity {
  readonly id: string;
  readonly kind?: IdentityKind;
}

export type ActorRef = string | Identity;

export function identityOf(actor: ActorRef, field: string, code: string): Identity {
  if (typeof actor === 'string') {
    return Object.freeze({ id: requireText(actor, field, code), kind: 'human' as const });
  }
  if (typeof actor !== 'object' || actor === null) {
    throw new SealedLoopError(code, `${field} must be an id or { id, kind }`);
  }
  const kind = actor.kind ?? 'human';
  if (kind !== 'human' && kind !== 'assistant') {
    throw new SealedLoopError(code, `${field}.kind must be human or assistant`);
  }
  return Object.freeze({ id: requireText(actor.id, field, code), kind });
}

export function requireHuman(actor: ActorRef, act: string, field: string, code: string): string {
  const identity = identityOf(actor, field, code);
  if (identity.kind === 'assistant') {
    throw new SealedLoopError(
      'ASSISTANT_NOT_ALLOWED',
      `${identity.id} is an assistant; ${act} is a human act`,
    );
  }
  return identity.id;
}

function requireText(value: unknown, field: string, code: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SealedLoopError(code, `${field} must be a non-empty string`);
  }
  return value.normalize('NFC');
}
