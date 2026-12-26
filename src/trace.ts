import { SealedLoopError } from './errors.ts';
import type { Loop } from './loop.ts';
import { NOT_ASSESSED } from './rating.ts';
import type { Rating } from './rating.ts';
import type { Competency } from './rubric.ts';
import type { AssistantNote, Scorecard } from './scorecard.ts';
import type { Amendment, Arbitration, Decision, VetoOverride } from './store.ts';
import type { TextRead } from './vault.ts';

export type Reasoned<T> = T & { readonly reason: TextRead };

export interface ObservedNote {
  readonly digest: string;
  readonly text: TextRead;
  readonly assistant: AssistantNote | null;
}

export interface Observation {
  readonly interviewerId: string;
  readonly cardId: string;
  readonly filed: Rating;
  readonly stood: Rating;
  readonly amendments: readonly Reasoned<Amendment>[];
  readonly evidence: readonly ObservedNote[];
}

export interface CompetencyObservations {
  readonly competencyId: string;
  readonly mustHave: boolean;
  readonly observations: readonly Observation[];
  readonly arbitrations: readonly Reasoned<Arbitration>[];
  readonly vetoOverrides: readonly Reasoned<VetoOverride>[];
}

export interface DecisionTrace {
  readonly candidateRef: string;
  readonly rubricHash: string | null;
  readonly decision: Decision;
  readonly reason: TextRead | null;
  readonly competencies: readonly CompetencyObservations[];
}

export function traceDecision(loop: Loop, candidateRef: string): DecisionTrace {
  const decision = loop.decision(candidateRef);
  if (decision === undefined) {
    throw new SealedLoopError(
      'NOT_FINALIZED',
      `${candidateRef} carries no decision yet; there is nothing to trace`,
    );
  }
  const ref = decision.candidateRef;
  // Reopening a revealed debrief changes nothing and rechecks the chain and every commitment.
  const debrief = loop.openDebrief(ref, decision.by);
  // The loop still accepts amendments after a decision; only what preceded it was decided on.
  const amendments = before(loop.amendmentsAfterReveal(ref), decision.seq);
  const arbitrations = before(loop.arbitrations(ref), decision.seq);
  const overrides = before(loop.vetoOverrides(ref), decision.seq);
  const competencies = (debrief.cards[0]?.rubric.competencies ?? []).map((competency) => {
    const traced: CompetencyObservations = {
      competencyId: competency.id,
      mustHave: competency.mustHave,
      observations: Object.freeze(
        debrief.cards.map((card) => observationOf(loop, card, competency, amendments)),
      ),
      arbitrations: reasonedOn(loop, ref, competency, arbitrations),
      vetoOverrides: reasonedOn(loop, ref, competency, overrides),
    };
    return Object.freeze(traced);
  });
  const trace: DecisionTrace = {
    candidateRef: ref,
    rubricHash: debrief.rubricHash,
    decision,
    reason: decision.reasonDigest === null ? null : loop.readText(ref, decision.reasonDigest),
    competencies: Object.freeze(competencies),
  };
  return Object.freeze(trace);
}

function observationOf(
  loop: Loop,
  card: Scorecard,
  competency: Competency,
  amendments: readonly Amendment[],
): Observation {
  const moves = reasonedOn(
    loop,
    card.candidateRef,
    competency,
    amendments.filter((amendment) => amendment.cardId === card.cardId),
  );
  const filed = card.ratings[competency.id] ?? NOT_ASSESSED;
  const evidence = card.evidence
    .filter((note) => note.competencyId === competency.id)
    .map((note) => {
      const observed: ObservedNote = {
        digest: note.digest,
        text: loop.readText(card.candidateRef, note.digest),
        assistant: card.assistantDrafted.find((drafted) => drafted.digest === note.digest) ?? null,
      };
      return Object.freeze(observed);
    });
  const observation: Observation = {
    interviewerId: card.interviewerId,
    cardId: card.cardId,
    filed,
    stood: moves[moves.length - 1]?.level ?? filed,
    amendments: moves,
    evidence: Object.freeze(evidence),
  };
  return Object.freeze(observation);
}

function before<T extends { readonly seq: number }>(records: readonly T[], seq: number): readonly T[] {
  return records.filter((record) => record.seq < seq);
}

function reasonedOn<T extends { readonly competencyId: string; readonly reasonDigest: string }>(
  loop: Loop,
  candidateRef: string,
  competency: Competency,
  records: readonly T[],
): readonly Reasoned<T>[] {
  const reasoned = records
    .filter((record) => record.competencyId === competency.id)
    .map((record) => {
      const read: Reasoned<T> = {
        ...record,
        reason: loop.readText(candidateRef, record.reasonDigest),
      };
      Object.freeze(read);
      return read;
    });
  return Object.freeze(reasoned);
}
