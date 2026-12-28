import {
  HOT_WORDS_LIMITS, isEmoteId, matchesHotWordBlockTerms, type HotWordPick, type HotWordsData, type HotWordsSettings
} from "../../shared/hot-words";
import { isRecord } from "../helpers";

interface HotWord {
  /** Its number in the round. The lower one was counted first: it decides between words with the same `n`. */
  id: number;
  n: number;
  label: string;
  emote_id: string | null;
}

/**
 * One round, also as it is stored in `widget_live.data`. Persons are Twitch ids, so nothing but `roundView` may leave the
 * server. Both records are without a prototype, because viewers choose the words. The order of their keys means nothing.
 */
export interface HotWordsRound {
  v: 1;
  /** The number for the next new word. It only grows, so that the number of a word that lost its place never comes back. */
  next: number;
  /**
   * The numbers of the words that each person has been counted for, instead of the words, which can be long. One that belongs
   * to no word is of a word that lost its place. It still counts for `wordsPerPerson`: otherwise a single person could push
   * out words without end.
   */
  persons: Record<string, number[]>;
  words: Record<string, HotWord>;
  /** Whether votes were lost: there was no room for another person or another word, or a word lost its place. */
  capped: boolean;
}

export function startRound(): HotWordsRound {
  return { v: 1, next: 0, persons: emptyRecord(), words: emptyRecord(), capped: false };
}

/** Whether the person is one of those that `n` of this word stands for. */
export function hasCounted(round: HotWordsRound, userId: string, key: string): boolean {
  const word = round.words[key];
  return word !== undefined && round.persons[userId]?.includes(word.id) === true;
}

/**
 * Counts a person once for each word. Returns whether it did; if not, nothing but `capped` can have changed. If there is no
 * room for a new word, the oldest one that only one person wrote loses its place, but never for a vote that does not count.
 */
export function countWord(round: HotWordsRound, userId: string, pick: HotWordPick): boolean {
  const own = round.persons[userId];
  if (hasCounted(round, userId, pick.key)) return false;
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
    word = { id: round.next, n: 0, label: pick.label, emote_id: pick.emote_id };
    round.words[pick.key] = word;
    round.next += 1;
  }

  word.n += 1;
  if (own) own.push(word.id);
  else round.persons[userId] = [word.id];
  return true;
}

/** Returns whether there was a word that only one person wrote. */
function dropOldestSingle({ words }: HotWordsRound): boolean {
  let oldest: { key: string; id: number } | null = null;
  for (const [key, { id, n }] of Object.entries(words)) if (n === 1 && (!oldest || id < oldest.id)) oldest = { key, id };
  return oldest !== null && Reflect.deleteProperty(words, oldest.key);
}

/** What the overlay gets. A term that was blocked after a word was counted hides it as well. */
export function roundView(round: HotWordsRound, settings: HotWordsSettings, blockTerms: readonly string[]): HotWordsData {
  const rows: HotWordsData["rows"] = [];
  const ranking = Object.values(round.words).filter(({ n }) => n >= settings.min_persons)
    .sort((a, b) => b.n - a.n || a.id - b.id);
  for (const { label, emote_id, n } of ranking) {
    if (rows.length >= settings.entries) break;
    if (!matchesHotWordBlockTerms(label, blockTerms)) rows.push({ label, emote_id, n });
  }
  return { persons: Object.keys(round.persons).length, rows };
}

/** A copy of a stored round, or null if it is none. */
export function parseRound(raw: unknown): HotWordsRound | null {
  if (!isRecord(raw) || raw.v !== 1 || typeof raw.capped !== "boolean" || !isRecord(raw.persons) || !isRecord(raw.words)) return null;
  const { next } = raw;
  if (!isCount(next)) return null;
  const isId = (value: unknown): value is number => isCount(value) && value < next;
  const round: HotWordsRound = { ...startRound(), next, capped: raw.capped };
  for (const [person, ids] of Object.entries(raw.persons)) {
    if (!Array.isArray(ids) || !ids.every(isId)) return null;
    round.persons[person] = [...ids];
  }
  const known = new Set<number>();
  for (const [key, word] of Object.entries(raw.words)) {
    if (!isRecord(word)) return null;
    const { id, n, label, emote_id } = word;
    if (!isId(id) || known.has(id) || !isCount(n) || n < 1 || typeof label !== "string" || label === "" ||
      (emote_id !== null && !isEmoteId(emote_id))) return null;
    known.add(id);
    round.words[key] = { id, n, label, emote_id };
  }
  return round;
}

function isCount(value: unknown): value is number {
  return Number.isSafeInteger(value) && (value as number) >= 0;
}

function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
