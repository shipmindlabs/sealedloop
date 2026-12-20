import { createHmac } from 'node:crypto';

import { SealedLoopError } from '../errors.ts';

export const DEFAULT_REDACTION_DATE = '1970-01-01T00:00:00.000Z';

export const PSEUDONYM_DOMAIN = 'example.invalid';

const PSEUDONYM_PREFIX = 'candidate-';

const TAG_CHARS = 4;

const MBOX_FROM = /^From [0-9a-f]{7,40} /;

const TRAILER = /^(signed-off-by|co-authored-by)[ \t]*:[ \t]*(.+)$/i;

const SIGNATURE_BEGIN = ['-----BEGIN PGP SIGNATURE-----', '-----BEGIN SSH SIGNATURE-----'];

const SIGNATURE_END = ['-----END PGP SIGNATURE-----', '-----END SSH SIGNATURE-----'];

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

const MONTHS = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];

export interface RedactOptions {
  readonly key: string | Uint8Array;
  readonly denyList: readonly string[];
  readonly reviewerIds: readonly string[];
  readonly at?: string | Date;
}

export interface RedactedSeries {
  readonly patch: string;
  readonly pseudonyms: readonly string[];
  readonly identityFor: (pseudonym: string, submittedBy: readonly string[]) => string;
}

interface Names {
  readonly sealed: ReadonlyMap<string, string>;
  render(identity: string): string;
}

interface Leftover {
  readonly token: string;
  readonly line: number;
  readonly column: number;
}

export function redactSeries(mbox: string, options: RedactOptions): RedactedSeries {
  const text = requireText(mbox, 'mbox');
  const record = requireRecord(options, 'options');
  const names = pseudonymMap(keyOf(record['key']));
  const deny = denyListOf(record['denyList']);
  const reviewerIds = idsOf(record['reviewerIds'], 'reviewerIds');
  const date = dateHeaderOf(record['at'] ?? DEFAULT_REDACTION_DATE);
  const patch = rewrite(text, names, date);
  const leftover = firstDenied(patch, deny);
  if (leftover !== null) {
    throw new SealedLoopError(
      'REDACTION_INCOMPLETE',
      `${JSON.stringify(leftover.token)} still reads at line ${leftover.line}, column ${leftover.column}; nothing is returned while a declared name remains`,
    );
  }
  const series: RedactedSeries = {
    patch,
    pseudonyms: Object.freeze([...names.sealed.keys()]),
    identityFor(pseudonym: string, submittedBy: readonly string[]): string {
      const submitted = idsOf(submittedBy, 'submittedBy', true);
      const waiting = reviewerIds.filter((id) => !submitted.includes(id));
      if (waiting.length > 0) {
        throw new SealedLoopError(
          'IDENTITY_SEALED',
          `${waiting.join(', ')} ${waiting.length === 1 ? 'has' : 'have'} not submitted; the pseudonym map stays sealed`,
        );
      }
      const identity = names.sealed.get(requireText(pseudonym, 'pseudonym'));
      if (identity === undefined) {
        throw new SealedLoopError(
          'UNKNOWN_PSEUDONYM',
          `${display(pseudonym)} is not a pseudonym of this series`,
        );
      }
      return identity;
    },
  };
  return Object.freeze(series);
}

function rewrite(text: string, names: Names, date: string): string {
  const kept: string[] = [];
  let inHeaders = true;
  let folded = false;
  let signature = false;
  for (const line of text.split('\n')) {
    if (signature) {
      signature = !closesSignature(line);
      continue;
    }
    if (opensSignature(line)) {
      signature = true;
      folded = false;
      continue;
    }
    if (MBOX_FROM.test(line)) {
      inHeaders = true;
      folded = false;
      kept.push(line);
      continue;
    }
    if (inHeaders) {
      if (line.trim() === '') {
        inHeaders = false;
        folded = false;
        kept.push(line);
        continue;
      }
      if (folded && (line.startsWith(' ') || line.startsWith('\t'))) {
        continue;
      }
      folded = false;
      const from = headerValue(line, 'from');
      if (from !== null && from !== '') {
        kept.push(`From: ${names.render(from)}`);
        folded = true;
        continue;
      }
      if (headerValue(line, 'date') !== null) {
        kept.push(`Date: ${date}`);
        folded = true;
        continue;
      }
      kept.push(line);
      continue;
    }
    const trailer = TRAILER.exec(line);
    if (trailer !== null) {
      const name =
        trailer[1]!.toLowerCase() === 'signed-off-by' ? 'Signed-off-by' : 'Co-authored-by';
      kept.push(`${name}: ${names.render(trailer[2]!)}`);
      continue;
    }
    kept.push(line);
  }
  return kept.join('\n');
}

function pseudonymMap(key: string | Uint8Array): Names {
  const taken = new Map<string, string>();
  const sealed = new Map<string, string>();
  return {
    sealed,
    render(identity: string): string {
      const text = identity.normalize('NFC').trim();
      const handle = identityKey(text);
      const known = taken.get(handle);
      if (known !== undefined) {
        return address(known);
      }
      const mac = createHmac('sha256', key).update(handle, 'utf8').digest('hex');
      // Two identities whose macs share a prefix would otherwise read as one person.
      let width = TAG_CHARS;
      while (width < mac.length && sealed.has(`${PSEUDONYM_PREFIX}${mac.slice(0, width)}`)) {
        width += TAG_CHARS;
      }
      const pseudonym = `${PSEUDONYM_PREFIX}${mac.slice(0, width)}`;
      taken.set(handle, pseudonym);
      sealed.set(pseudonym, text);
      return address(pseudonym);
    },
  };
}

function identityKey(text: string): string {
  const angle = /<([^>]*)>/.exec(text);
  const inner = (angle?.[1] ?? text)
    .trim()
    .replace(/^"(.*)"$/, '$1')
    .trim();
  return inner.includes('@') ? `mailto:${inner.toLowerCase()}` : `name:${inner.toLowerCase()}`;
}

function address(pseudonym: string): string {
  return `${pseudonym} <${pseudonym}@${PSEUDONYM_DOMAIN}>`;
}

function headerValue(line: string, name: string): string | null {
  const colon = line.indexOf(':');
  if (colon === -1 || line.slice(0, colon).trim().toLowerCase() !== name) {
    return null;
  }
  return line.slice(colon + 1).trim();
}

function opensSignature(line: string): boolean {
  const text = line.trim();
  return SIGNATURE_BEGIN.some((marker) => text.endsWith(marker));
}

function closesSignature(line: string): boolean {
  const text = line.trim();
  return SIGNATURE_END.some((marker) => text.endsWith(marker));
}

function firstDenied(patch: string, deny: readonly string[]): Leftover | null {
  const haystack = patch.normalize('NFC').toLowerCase();
  let found: { token: string; index: number } | null = null;
  for (const token of deny) {
    const at = haystack.indexOf(token);
    if (at !== -1 && (found === null || at < found.index)) {
      found = { token, index: at };
    }
  }
  if (found === null) {
    return null;
  }
  const before = haystack.slice(0, found.index).split('\n');
  return {
    token: found.token,
    line: before.length,
    column: (before[before.length - 1] ?? '').length + 1,
  };
}

function keyOf(value: unknown): string | Uint8Array {
  if (value instanceof Uint8Array) {
    if (value.length === 0) {
      throw new SealedLoopError('INVALID_REDACTION', 'key must hold at least one byte');
    }
    return value;
  }
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SealedLoopError('INVALID_REDACTION', 'key must be a non-empty string or a byte array');
  }
  return value.normalize('NFC');
}

function denyListOf(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new SealedLoopError(
      'INVALID_REDACTION',
      'denyList must name at least one token the output may not carry',
    );
  }
  const tokens: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    const entry: unknown = value[index];
    if (typeof entry !== 'string' || entry.trim() === '') {
      throw new SealedLoopError('INVALID_REDACTION', `denyList[${index}] must be a non-empty token`);
    }
    tokens.push(entry.normalize('NFC').trim().toLowerCase());
  }
  return Object.freeze(tokens);
}

function idsOf(value: unknown, field: string, mayBeEmpty = false): readonly string[] {
  if (!Array.isArray(value) || (value.length === 0 && !mayBeEmpty)) {
    throw new SealedLoopError('INVALID_REDACTION', `${field} must be a non-empty array of ids`);
  }
  const ids: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    ids.push(requireText(value[index], `${field}[${index}]`));
  }
  return Object.freeze(ids);
}

function dateHeaderOf(value: unknown): string {
  const at = instantOf(value);
  const day = DAYS[at.getUTCDay()]!;
  const month = MONTHS[at.getUTCMonth()]!;
  const time = [at.getUTCHours(), at.getUTCMinutes(), at.getUTCSeconds()]
    .map((part) => String(part).padStart(2, '0'))
    .join(':');
  return `${day}, ${at.getUTCDate()} ${month} ${at.getUTCFullYear()} ${time} +0000`;
}

function instantOf(value: unknown): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) {
      throw new SealedLoopError('INVALID_REDACTION', 'at must be a valid date');
    }
    return value;
  }
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isNaN(parsed)) {
      throw new SealedLoopError('INVALID_REDACTION', 'at must be an ISO 8601 instant');
    }
    return new Date(parsed);
  }
  throw new SealedLoopError('INVALID_REDACTION', 'at must be an ISO 8601 instant or a Date');
}

function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new SealedLoopError('INVALID_REDACTION', `${field} must be an object`);
  }
  return value as Record<string, unknown>;
}

function requireText(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SealedLoopError('INVALID_REDACTION', `${field} must be a non-empty string`);
  }
  return value.normalize('NFC');
}

function display(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : String(value);
}
