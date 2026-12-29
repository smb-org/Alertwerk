import {
  HOT_WORDS_LIMITS, isEmoteId, matchesHotWordBlockTerms, type HotWordPick, type HotWordsData, type HotWordsSettings,
  type SevenTvEmote
} from "../../shared/hot-words";
import { isRecord } from "../helpers";

/** The number of the word, and `messageMark` of the message that the vote was counted for. */
type Vote = [word: number, message: number];

interface HotWord {
  /** Its number in the round. The lower one was counted first: it decides between words with the same `n`. */
  id: number;
  /** At least 1, but 0 for an answer that nobody has given. */
  n: number;
  label: string;
  emote_id: string | null;
  seventv?: SevenTvEmote;
}

/**
 * One round, also as it is stored in `widget_live.data`. Persons are Twitch ids, so nothing but `roundView` may leave the
 * server. Both records are without a prototype, because viewers choose the words. The order of their keys means nothing.
 */
export interface HotWordsRound {
  v: 2;
  /** The number for the next new word. It only grows, so that the number of a word that lost its place never comes back. */
  next: number;
  /**
   * What each person has been counted for, with the numbers of the words instead of the words, which can be long. One that
   * belongs to no word is of a word that lost its place. It still counts for `wordsPerPerson`: otherwise a single person could
   * push out words without end.
   */
  persons: Record<string, Vote[]>;
  words: Record<string, HotWord>;
  /** What does not count until the round ends, the latest last: keys and small labels, see `isRemoved`. */
  removed: string[];
  /** The only words that count, as they were typed, also those removed since; null if every word does. */
  answers: HotWordPick[] | null;
  /** Whether votes were lost: there was no room for another person or another word, or a word lost its place. */
  capped: boolean;
}

export function startRound(answers: HotWordPick[] | null = null): HotWordsRound {
  const round: HotWordsRound = { v: 2, next: 0, persons: emptyRecord(), words: emptyRecord(), removed: [], answers, capped: false };
  for (const answer of answers ?? []) addWord(round, answer);
  return round;
}

/** Whether the person is one of those that `n` of this word stands for. */
export function hasCounted(round: HotWordsRound, userId: string, key: string): boolean {
  const word = round.words[key];
  return word !== undefined && round.persons[userId]?.some(([id]) => id === word.id) === true;
}

/** Whether the word was removed, or one that reads the same: an emote also goes by its name, in capital or small letters. */
export function isRemoved({ removed }: HotWordsRound, { key, label }: Pick<HotWordPick, "key" | "label">): boolean {
  return removed.includes(key) || removed.includes(label.toLowerCase());
}

/**
 * Counts a person once for each word, and at most one word of each message with an id: delivered again, it can read as
 * another one, if the emotes have changed. Returns whether it did; if not, nothing but `capped` can have changed. If there is no
 * room for a new word, the oldest one that only one person wrote loses its place, but never for a vote that does not count.
 * With answers there are no new words, so none of them ever loses its place.
 */
export function countWord(round: HotWordsRound, userId: string, pick: HotWordPick, messageId: string): boolean {
  const own = round.persons[userId];
  if (hasCounted(round, userId, pick.key) || isRemoved(round, pick)) return false;
  if (round.answers && !round.words[pick.key]) return false;
  const mark = messageMark(messageId);
  if (messageId && own?.some(([, message]) => message === mark)) return false;
  if (own && own.length >= HOT_WORDS_LIMITS.wordsPerPerson) return false;
  if (!own && Object.keys(round.persons).length >= HOT_WORDS_LIMITS.persons) {
    round.capped = true;
    return false;
  }
  let word = round.words[pick.key];
  if (!word) {
    if (Object.keys(round.words).length >= HOT_WORDS_LIMITS.words) {
      round.capped = true;
      if (!dropOldestSingle(round)) return false;
    }
    word = addWord(round, pick);
  }

  word.n += 1;
  const vote: Vote = [word.id, mark];
  if (own) own.push(vote);
  else round.persons[userId] = [vote];
  return true;
}

function addWord(round: HotWordsRound, { key, label, emote_id, seventv }: HotWordPick): HotWord {
  const word: HotWord = { id: round.next, n: 0, label, emote_id, ...withSevenTv(seventv) };
  round.words[key] = word;
  round.next += 1;
  return word;
}

/** Takes back the vote that this message was counted for. Returns whether there was one. */
export function withdrawVote(round: HotWordsRound, userId: string, messageId: string): boolean {
  const mark = messageMark(messageId);
  const vote = round.persons[userId]?.find(([, message]) => message === mark);
  if (!vote) return false;
  withdraw(round, userId, [vote]);
  return true;
}

/** Takes back every vote of a person. Returns whether the person took part. */
export function withdrawPerson(round: HotWordsRound, userId: string): boolean {
  const own = round.persons[userId];
  if (!own) return false;
  withdraw(round, userId, own);
  return true;
}

/** A word without a vote is gone, unless it is an answer, and so is a person. A word that lost its place has no `n` any more. */
function withdraw(round: HotWordsRound, userId: string, votes: Vote[]): void {
  const ids = new Set(votes.map(([id]) => id));
  for (const [key, word] of Object.entries(round.words)) {
    if (!ids.has(word.id)) continue;
    word.n -= 1;
    if (word.n < 1 && !round.answers) Reflect.deleteProperty(round.words, key);
  }
  keepVotes(round, userId, (vote) => !votes.includes(vote));
}

/**
 * Removes a word with its votes and keeps it out until the round ends, also if nobody has written it yet. With more than
 * `HOT_WORDS_LIMITS.removed` the oldest may come back. `typed` keeps out an emote of that name as well. If it was removed
 * before, the emote was meant again, and not the word that is left without the punctuation.
 */
export function removeWord(round: HotWordsRound, { key, label }: HotWordPick, typed = label.toLowerCase()): void {
  if (typed !== label.toLowerCase() && round.removed.includes(typed)) return;
  round.removed = [...new Set([...round.removed, key, label.toLowerCase(), typed])].slice(-HOT_WORDS_LIMITS.removed);
  const ids = new Set<number>();
  for (const [other, word] of Object.entries(round.words)) {
    if (!isRemoved(round, { key: other, label: word.label })) continue;
    ids.add(word.id);
    Reflect.deleteProperty(round.words, other);
  }
  if (ids.size === 0) return;
  for (const userId of Object.keys(round.persons)) keepVotes(round, userId, ([id]) => !ids.has(id));
}

function keepVotes({ persons }: HotWordsRound, userId: string, isKept: (vote: Vote) => boolean): void {
  const kept = persons[userId]!.filter(isKept);
  if (kept.length > 0) persons[userId] = kept;
  else Reflect.deleteProperty(persons, userId);
}

/** FNV-1a with 32 bits. Only the few votes of one person are told apart by it, so the whole id is not worth its room. */
function messageMark(messageId: string): number {
  let mark = 0x811c9dc5;
  for (let index = 0; index < messageId.length; index += 1) mark = Math.imul(mark ^ messageId.charCodeAt(index), 0x100_0193) >>> 0;
  return mark;
}

/** Returns whether there was a word that only one person wrote. */
function dropOldestSingle({ words }: HotWordsRound): boolean {
  let oldest: { key: string; id: number } | null = null;
  for (const [key, { id, n }] of Object.entries(words)) if (n === 1 && (!oldest || id < oldest.id)) oldest = { key, id };
  return oldest !== null && Reflect.deleteProperty(words, oldest.key);
}

/**
 * What the overlay gets. A term that was blocked after a word was counted hides it as well. Of answers it gets all, also those
 * without a vote.
 */
export function roundView(round: HotWordsRound, settings: HotWordsSettings, blockTerms: readonly string[]): HotWordsData {
  const rows: HotWordsData["rows"] = [];
  const [least, most] = round.answers ? [0, HOT_WORDS_LIMITS.answers] : [settings.min_persons, settings.entries];
  const ranking = Object.values(round.words).filter(({ n }) => n >= least)
    .sort((a, b) => b.n - a.n || a.id - b.id);
  for (const { label, emote_id, seventv, n } of ranking) {
    if (rows.length >= most) break;
    if (!matchesHotWordBlockTerms(label, blockTerms)) rows.push({ label, emote_id, ...withSevenTv(seventv), n });
  }
  return { persons: Object.keys(round.persons).length, rows, ...(round.answers ? { fixed: true } : {}) };
}

/** A copy of a stored round, or null if it is none. */
export function parseRound(raw: unknown): HotWordsRound | null {
  if (!isRecord(raw) || raw.v !== 2 || typeof raw.capped !== "boolean" || !isRecord(raw.persons) || !isRecord(raw.words)) return null;
  const { next, removed } = raw;
  if (!isCount(next)) return null;
  if (!Array.isArray(removed) || removed.length > HOT_WORDS_LIMITS.removed || !removed.every(isText)) return null;
  const answers = raw.answers === null ? null : parseAnswers(raw.answers);
  if (answers === undefined) return null;
  const isId = (value: unknown): value is number => isCount(value) && value < next;
  const isVote = (value: unknown): value is Vote =>
    Array.isArray(value) && value.length === 2 && isId(value[0]) && isCount(value[1]) && value[1] < 2 ** 32;
  const round: HotWordsRound = { ...startRound(), next, removed: [...removed], answers, capped: raw.capped };
  for (const [person, votes] of Object.entries(raw.persons)) {
    if (!Array.isArray(votes) || !votes.every(isVote)) return null;
    round.persons[person] = votes.map(([id, message]) => [id, message]);
  }
  const known = new Set<number>();
  for (const [key, word] of Object.entries(raw.words)) {
    if (!isRecord(word)) return null;
    const { id, n, label, emote_id, seventv } = word;
    if (!isId(id) || known.has(id) || !isCount(n) || n < (answers ? 0 : 1) || !isText(label) || !isEmote(emote_id) ||
      !isSevenTv(seventv) || (answers && !answers.some((answer) => answer.key === key))) return null;
    known.add(id);
    round.words[key] = { id, n, label, emote_id, ...withSevenTv(seventv) };
  }
  return round;
}

/** Undefined if they are none. */
function parseAnswers(raw: unknown): HotWordPick[] | undefined {
  if (!Array.isArray(raw) || raw.length < 2 || raw.length > HOT_WORDS_LIMITS.answers) return undefined;
  const answers = new Map<string, HotWordPick>();
  for (const answer of raw as unknown[]) {
    if (!isRecord(answer)) return undefined;
    const { key, label, emote_id, seventv } = answer;
    if (!isText(key) || answers.has(key) || !isText(label) || !isEmote(emote_id) || !isSevenTv(seventv)) return undefined;
    answers.set(key, { key, label, emote_id, ...withSevenTv(seventv) });
  }
  return [...answers.values()];
}

function isText(value: unknown): value is string {
  return typeof value === "string" && value !== "";
}

function isEmote(value: unknown): value is string | null {
  return value === null || isEmoteId(value);
}

function isSevenTv(value: unknown): value is SevenTvEmote | undefined {
  return value === undefined || (isRecord(value) && isEmoteId(value.id) && typeof value.animated === "boolean");
}

/** A copy, and only for an emote of 7TV: every other word is stored and sent without the field. */
function withSevenTv(emote: SevenTvEmote | undefined): { seventv?: SevenTvEmote } {
  return emote ? { seventv: { id: emote.id, animated: emote.animated } } : {};
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
