/** Hot Words ohne Zustand: Welches Wort einer Nachricht zählt, der Command, Füllwörter und Grenzen. */
import { capCharacters, hasUrlOrDomain, startsWithChatCommand } from "../text-policy";

/** Grenzen einer Runde, `wordLength` in Zeichen und `candidates` je Nachricht. */
export const HOT_WORDS_LIMITS = { persons: 3000, wordsPerPerson: 10, words: 500, wordLength: 25, candidates: 10 };

export const HOT_WORDS_TIMING = { sendMs: 1000, saveMs: 5000, toggleLockMs: 3000 };

/**
 * Artikel, Pronomen, Präpositionen, Konjunktionen und Laute. Nie hinein gehört, womit jemand antworten kann: „ja“, „nein“,
 * „vielleicht“, Zahlen, einzelne Buchstaben, auch nicht „an“, „aus“, „auf“ und „zu“.
 */
export const HOT_WORDS_FILLERS: readonly string[] = [
  "der", "die", "das", "den", "dem", "des", "ein", "eine", "einen", "einem", "einer", "eines",
  "ich", "du", "er", "sie", "es", "wir", "ihr", "mich", "dich", "mir", "dir", "uns", "euch", "ihm", "ihn", "mein", "dein", "sein",
  "in", "im", "am", "mit", "von", "vom", "zum", "zur", "für", "bei", "beim", "nach", "um",
  "und", "oder", "aber", "denn", "dass", "weil", "wenn", "als", "ist", "bin", "sind",
  "äh", "ähm", "öh", "hm", "hmm", "oh", "ah", "uh", "uhm",
  "the", "and", "or", "but", "if", "of", "to", "at", "for", "with", "from", "is", "are",
  "it", "its", "my", "your", "you", "he", "she", "we", "they", "me", "this", "that"
];

export interface HotWordPick {
  key: string;
  /** Wie die Person es geschrieben hat, bei einem Emote sein Name. */
  label: string;
  emote_id: string | null;
}

const EMOTE_ID = /^[A-Za-z0-9_]{1,64}$/;
/** Was niemand sieht: Steuerzeichen, Zeichen ohne Breite, halbe Surrogate, leere Blindenschrift. */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}\u2800]/gu;
/** Satzzeichen, Emojis, „^“ und „~“ am Rand eines Worts. Andere Symbole bleiben, sonst würde „<3“ zur Stimme für 3. */
const EDGE = "\\p{P}^~\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\p{Regional_Indicator}";
const EDGES = new RegExp(`^[\\p{M}${EDGE}]+|[\\p{Me}${EDGE}]+$`, "gu");
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
/** Flagge, Landesteil oder Bild, auch aus bis zu vier Bildern zusammengesetzt wie eine Familie. */
const PICTURE = "\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]{0,2}";
const EMOJI = new RegExp("\\p{Regional_Indicator}{2}|\\u{1F3F4}[\\u{E0020}-\\u{E007E}]{1,6}\\u{E007F}|" +
  `${PICTURE}(?:\\u200D${PICTURE}){0,3}`, "u");
/** Hautton und Darstellung machen aus einem Emoji kein anderes Wort. */
const EMOJI_VARIANT = /[\uFE0E\uFE0F\p{Emoji_Modifier}]/gu;

/**
 * Das erste Wort, das kein Füllwort ist. Es fehlt bei einem Command und wenn unter den ersten Kandidaten keines ist.
 * Sperrbegriffe prüft der Aufrufer am Ergebnis: Hinter einem gesperrten Wort darf kein späteres nachrücken.
 */
export function pickHotWord(message: { text: string; fragments: unknown[] }, fillers: ReadonlySet<string>): HotWordPick | null {
  if (startsWithChatCommand(message.text)) return null;
  let seen = 0;
  for (const candidate of candidates(message.fragments)) {
    if (candidate && !fillers.has(candidate.key)) return candidate;
    seen += 1;
    if (seen >= HOT_WORDS_LIMITS.candidates) return null;
  }
  return null;
}

/** Nur `!hotwords` und `!hotwords stop`. Jeder andere Zusatz bleibt frei für später. */
export function parseHotWordsCommand(text: string): "toggle" | "stop" | null {
  const [command, addition, ...rest] = splitWords(text).map((token) => token.replace(INVISIBLE, "").toLowerCase()).filter(Boolean);
  if (command !== "!hotwords" || rest.length > 0) return null;
  if (addition === undefined) return "toggle";
  return addition === "stop" ? "stop" : null;
}

/** Jedes Emote und jedes Stück Text, `null` für eines, das kein Wort ist. Erwähnungen, Cheers und GIFs zählen nicht mit. */
function* candidates(fragments: unknown[]): Generator<HotWordPick | null> {
  for (const fragment of fragments) {
    if (!isRecord(fragment) || typeof fragment.text !== "string") continue;
    const emoteId = fragment.type === "emote" && isRecord(fragment.emote) ? fragment.emote.id : null;
    if (isEmoteId(emoteId)) {
      const name = capCharacters(fragment.text.replace(INVISIBLE, "").trim(), HOT_WORDS_LIMITS.wordLength);
      yield { key: `e:${emoteId}`, label: name || emoteId, emote_id: emoteId };
    } else if (fragment.type === "text" || fragment.type === "emote") {
      for (const token of splitWords(fragment.text)) yield readWord(token);
    }
  }
}

/** Ob das Overlay daraus die Adresse des Bilds bauen darf. */
export function isEmoteId(value: unknown): value is string {
  return typeof value === "string" && EMOTE_ID.test(value);
}

/** Vereinheitlicht vor dem Trennen: NFKC macht aus „´“ sonst ein Leerzeichen und zerlegt „geht´s“. */
function splitWords(text: string): string[] {
  return text.replace(/[´`’‘ʼ]/gu, "'").normalize("NFKC").split(/\s+/u).filter(Boolean);
}

function readWord(token: string): HotWordPick | null {
  const word = token.replace(INVISIBLE, "").replace(EDGES, "");
  if (!LETTER_OR_NUMBER.test(word)) {
    const emoji = EMOJI.exec(token)?.[0];
    return emoji === undefined ? null : { key: emoji.replace(EMOJI_VARIANT, ""), label: emoji, emote_id: null };
  }
  if (Array.from(word).length > HOT_WORDS_LIMITS.wordLength || hasUrlOrDomain(token)) return null;
  // „e:25“ als Text ist nicht das Emote 25. Ein Leerzeichen steht sonst in keinem Schlüssel.
  return { key: word.toLowerCase().replace(/^e:/u, "e :"), label: word, emote_id: null };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
