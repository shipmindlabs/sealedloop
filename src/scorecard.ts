import { canonicalize } from './canonical.ts';
import { SealedLoopError } from './errors.ts';
import { identityOf, requireHuman } from './identity.ts';
import type { ActorRef } from './identity.ts';
import { NOT_ASSESSED } from './rating.ts';
import type { Rating } from './rating.ts';
import type { Competency, Rubric } from './rubric.ts';
import { digestOf, missingText, presentText } from './vault.ts';
import type { TextRead, TextResolver } from './vault.ts';

export interface ScorecardIdentity {
  readonly loopId: string;
  readonly candidateRef: string;
  readonly interviewerId: string;
}

export interface EvidenceNote {
  readonly competencyId: string;
  readonly digest: string;
}

export interface AssistantNote {
  readonly digest: string;
  readonly draftedBy: string;
  readonly confirmedBy: string | null;
}

export interface ResolvedRating {
  readonly competencyId: string;
  readonly rating: Rating;
}

export interface Scorecard {
  readonly cardId: string;
  readonly rubric: Rubric;
  readonly rubricHash: string;
  readonly loopId: string;
  readonly candidateRef: string;
  readonly interviewerId: string;
  readonly revealedAt: string | null;
  readonly ratings: Readonly<Record<string, Rating>>;
  readonly evidence: readonly EvidenceNote[];
  readonly assistantDrafted: readonly AssistantNote[];
  readonly texts: Readonly<Record<string, string>>;
}

export function draftScorecard(rubric: Rubric, identity: ScorecardIdentity): Scorecard {
  if (typeof rubric.rubricHash !== 'string' || rubric.rubricHash === '') {
    throw new SealedLoopError('MISSING_RUBRIC_HASH', 'the rubric carries no rubricHash');
  }
  const loopId = requireText(identity.loopId, 'loopId');
  const candidateRef = requireText(identity.candidateRef, 'candidateRef');
  const interviewerId = requireText(identity.interviewerId, 'interviewerId');
  return freezeCard({
    cardId: digestOf(canonicalize({ loopId, candidateRef, interviewerId })),
    rubric,
    rubricHash: rubric.rubricHash,
    loopId,
    candidateRef,
    interviewerId,
    revealedAt: null,
    ratings: {},
    evidence: [],
    assistantDrafted: [],
    texts: {},
  });
}

export function resolveRating(
  rubric: Rubric,
  competencyId: string,
  rating: Rating,
): ResolvedRating {
  const competency = requireCompetency(rubric, competencyId);
  const value = typeof rating === 'string' ? rating.normalize('NFC') : rating;
  if (value !== NOT_ASSESSED && !competency.anchors.some((anchor) => anchor.id === value)) {
    throw new SealedLoopError(
      'OFF_SCALE',
      `${display(rating)} is not an anchor of ${competency.id}; rate on an anchor id or NOT_ASSESSED`,
    );
  }
  return { competencyId: competency.id, rating: value };
}

export function setRating(card: Scorecard, competencyId: string, rating: Rating): Scorecard {
  checkOpen(card);
  const resolved = resolveRating(card.rubric, competencyId, rating);
  return freezeCard({
    ...card,
    ratings: { ...card.ratings, [resolved.competencyId]: resolved.rating },
  });
}

export function addEvidence(
  card: Scorecard,
  competencyId: string,
  text: string,
  by?: ActorRef,
): Scorecard {
  checkOpen(card);
  const competency = requireCompetency(card.rubric, competencyId);
  if (typeof text !== 'string') {
    throw new SealedLoopError('INVALID_EVIDENCE', `evidence for ${competency.id} must be a string`);
  }
  const written = text.normalize('NFC');
  const digest = digestOf(written);
  const note: EvidenceNote = { competencyId: competency.id, digest };
  const author = by === undefined ? null : identityOf(by, 'by', 'INVALID_EVIDENCE');
  const drafted =
    author === null ||
    author.kind !== 'assistant' ||
    card.assistantDrafted.some((filed) => filed.digest === digest)
      ? card.assistantDrafted
      : [...card.assistantDrafted, { digest, draftedBy: author.id, confirmedBy: null }];
  return freezeCard({
    ...card,
    evidence: [...card.evidence, note],
    assistantDrafted: drafted,
    texts: { ...card.texts, [digest]: written },
  });
}

export function confirmNote(card: Scorecard, digest: string, by: ActorRef): Scorecard {
  checkOpen(card);
  const id = requireHuman(by, 'confirming a note', 'by', 'INVALID_CONFIRMATION');
  if (id !== card.interviewerId) {
    throw new SealedLoopError(
      'NOT_AUTHOR',
      `${id} is not the author of the card ${card.interviewerId} is writing for ${card.candidateRef}`,
    );
  }
  const key = typeof digest === 'string' ? digest.normalize('NFC') : '';
  const note = card.assistantDrafted.find((filed) => filed.digest === key);
  if (note === undefined) {
    throw new SealedLoopError(
      'UNKNOWN_NOTE',
      `no assistant-drafted note on this card carries the digest ${display(digest)}`,
    );
  }
  if (note.confirmedBy !== null) {
    return card;
  }
  return freezeCard({
    ...card,
    assistantDrafted: card.assistantDrafted.map((filed) =>
      filed.digest === key ? { ...filed, confirmedBy: id } : filed,
    ),
  });
}

export function readDraftText(card: Scorecard, digest: string): TextRead {
  const text = card.texts[digest];
  return text === undefined ? missingText(digest) : presentText(digest, text);
}

export function redactScorecard(card: Scorecard): Scorecard {
  return freezeCard({ ...card, texts: {} });
}

export function freezeAfterReveal(card: Scorecard, revealedAt: string): Scorecard {
  return card.revealedAt === revealedAt ? card : freezeCard({ ...card, revealedAt });
}

export function checkSubmittable(
  card: Scorecard,
  resolve: TextResolver = (digest) => readDraftText(card, digest),
): void {
  const minChars = card.rubric.minEvidenceChars;
  const pending = new Set(
    card.assistantDrafted.filter((note) => note.confirmedBy === null).map((note) => note.digest),
  );
  for (const competency of card.rubric.competencies) {
    const rating = card.ratings[competency.id];
    if (rating === undefined) {
      throw new SealedLoopError(
        'MISSING_RATING',
        `${competency.id} has no rating; an unrated competency must say ${NOT_ASSESSED}`,
      );
    }
    const edge = edgeName(competency, rating);
    if (edge === null) {
      continue;
    }
    const notes = card.evidence.filter((note) => note.competencyId === competency.id);
    const unconfirmed = notes.some((note) => pending.has(note.digest));
    const filed = notes
      .filter((note) => !pending.has(note.digest))
      .map((note) => resolve(note.digest));
    const backed = filed.some(
      (read) => read.status === 'PRESENT' && countChars(read.text) >= minChars,
    );
    if (backed) {
      continue;
    }
    throw new SealedLoopError(
      'EVIDENCE_REQUIRED',
      unbacked(competency, rating, edge, filed, unconfirmed, minChars),
    );
  }
}

export function anchorPosition(rating: Rating, competency?: Competency): number | null {
  if (rating === NOT_ASSESSED) {
    return null;
  }
  if (competency === undefined) {
    throw new SealedLoopError(
      'UNKNOWN_COMPETENCY',
      `placing ${display(rating)} needs the competency it was rated on`,
    );
  }
  const anchor = competency.anchors.find((candidate) => candidate.id === rating);
  if (anchor === undefined) {
    throw new SealedLoopError('OFF_SCALE', `${display(rating)} is not an anchor of ${competency.id}`);
  }
  return anchor.level;
}

function unbacked(
  competency: Competency,
  rating: Rating,
  edge: string,
  filed: readonly TextRead[],
  unconfirmed: boolean,
  minChars: number,
): string {
  const rests = `${competency.id} rests on the ${edge} anchor ${rating}`;
  if (filed.some((read) => read.status === 'ERASED')) {
    return `${rests} and the evidence note behind it has been erased`;
  }
  if (unconfirmed) {
    return `${rests} and the note behind it is an assistant draft its author has not confirmed`;
  }
  return `${rests} with no evidence note of ${minChars} characters or more`;
}

function checkOpen(card: Scorecard): void {
  if (card.revealedAt !== null) {
    throw new SealedLoopError(
      'FROZEN_AFTER_REVEAL',
      `the cards for ${card.candidateRef} were revealed at ${card.revealedAt}; amend the card instead of changing it`,
    );
  }
}

function edgeName(competency: Competency, rating: Rating): string | null {
  if (rating === NOT_ASSESSED) {
    return null;
  }
  const anchors = competency.anchors;
  if (anchors[anchors.length - 1]?.id === rating) {
    return 'top';
  }
  return anchors[0]?.id === rating ? 'bottom' : null;
}

function countChars(text: string): number {
  return [...text.trim()].length;
}

function requireCompetency(rubric: Rubric, competencyId: unknown): Competency {
  const id = typeof competencyId === 'string' ? competencyId.normalize('NFC') : '';
  const competency = rubric.competencies.find((candidate) => candidate.id === id);
  if (competency === undefined) {
    throw new SealedLoopError(
      'UNKNOWN_COMPETENCY',
      `${display(competencyId)} is not a competency of this rubric`,
    );
  }
  return competency;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SealedLoopError('INVALID_SCORECARD', `${field} must be a non-empty string`);
  }
  return value.normalize('NFC');
}

function display(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}

function freezeCard(card: Scorecard): Scorecard {
  Object.freeze(card.ratings);
  Object.freeze(card.texts);
  for (const note of card.evidence) {
    Object.freeze(note);
  }
  Object.freeze(card.evidence);
  for (const note of card.assistantDrafted) {
    Object.freeze(note);
  }
  Object.freeze(card.assistantDrafted);
  return Object.freeze(card);
}
