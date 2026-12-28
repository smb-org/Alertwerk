import { HOT_WORDS_LIMITS, isEmoteId, type HotWordPick, type HotWordsData, type HotWordsSettings } from "../../shared/hot-words";
import { matchesBlockTerms } from "../../text-policy";
import { isRecord } from "../helpers";

interface HotWord {
  n: number;
  label: string;
  emote_id: string | null;
  /** When it was counted first, a different time for every word: it decides between words with the same number. */
  first_at: number;
}

/**
 * One round, also as it is stored in `widget_live.data`. Persons are Twitch ids, so nothing but `roundView` may leave the
 * server. Both records are without a prototype, because viewers choose the words. The order of their keys means nothing.
 */
export interface HotWordsRound {
  v: 1;
  /** The keys of the words that each person has been counted for. */
  persons: Record<string, string[]>;
  words: Record<string, HotWord>;
  /** Whether a limit of `HOT_WORDS_LIMITS` is reached. */
  capped: boolean;
}

export function startRound(): HotWordsRound {
  return { v: 1, persons: emptyRecord(), words: emptyRecord(), capped: false };
}

/** Counts a person once for each word. Returns whether it did; if not, the round is unchanged. */
export function countWord(round: HotWordsRound, userId: string, pick: HotWordPick, now: number): boolean {
  const own = round.persons[userId];
  const word = round.words[pick.key];
  if (own?.includes(pick.key)) return false;
  if (own && own.length >= HOT_WORDS_LIMITS.wordsPerPerson) return false;
  const persons = own ? 0 : Object.keys(round.persons).length;
  if (!own && persons >= HOT_WORDS_LIMITS.persons) return false;
  const others = word ? [] : Object.values(round.words);
  if (!word && others.length >= HOT_WORDS_LIMITS.words) return false;

  if (word) word.n += 1;
  else {
    const first_at = others.reduce((latest, { first_at: time }) => Math.max(latest, time + 1), now);
    round.words[pick.key] = { n: 1, label: pick.label, emote_id: pick.emote_id, first_at };
  }
  const counted = own ?? (round.persons[userId] = []);
  counted.push(pick.key);
  // Set with the count that reaches the limit, not with the first one refused: only a count is saved.
  if (counted.length >= HOT_WORDS_LIMITS.wordsPerPerson || persons + 1 >= HOT_WORDS_LIMITS.persons ||
    others.length + 1 >= HOT_WORDS_LIMITS.words) round.capped = true;
  return true;
}

/** What the overlay gets. A term that was blocked after a word was counted hides it as well. */
export function roundView(round: HotWordsRound, settings: HotWordsSettings, blockTerms: readonly string[]): HotWordsData {
  const terms = [...blockTerms];
  const rows: HotWordsData["rows"] = [];
  const ranking = Object.values(round.words).filter(({ n }) => n >= settings.min_persons)
    .sort((a, b) => b.n - a.n || a.first_at - b.first_at);
  for (const { label, emote_id, n } of ranking) {
    if (rows.length >= settings.entries) break;
    if (!matchesBlockTerms(label, terms)) rows.push({ label, emote_id, n });
  }
  return { persons: Object.keys(round.persons).length, rows };
}

/** A copy of a stored round, or null if it is none. */
export function parseRound(raw: unknown): HotWordsRound | null {
  if (!isRecord(raw) || raw.v !== 1 || typeof raw.capped !== "boolean" || !isRecord(raw.persons) || !isRecord(raw.words)) return null;
  const round = { ...startRound(), capped: raw.capped };
  for (const [id, keys] of Object.entries(raw.persons)) {
    if (!Array.isArray(keys) || !keys.every((key) => typeof key === "string")) return null;
    round.persons[id] = [...keys];
  }
  for (const [key, word] of Object.entries(raw.words)) {
    if (!isRecord(word)) return null;
    const { n, label, emote_id, first_at } = word;
    if (!Number.isSafeInteger(n) || (n as number) < 1 || typeof label !== "string" || label === "" ||
      (emote_id !== null && !isEmoteId(emote_id)) || typeof first_at !== "number" || !Number.isFinite(first_at)) return null;
    round.words[key] = { n: n as number, label, emote_id, first_at };
  }
  return round;
}

function emptyRecord<T>(): Record<string, T> {
  return Object.create(null) as Record<string, T>;
}
