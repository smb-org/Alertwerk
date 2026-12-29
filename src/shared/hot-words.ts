/** Hot Words ohne Zustand: Einstellungen, welches Wort einer Nachricht zählt, der Command, Füllwörter und Grenzen. */
import { capCharacters, hasUrlOrDomain, matchesBlockTerms, startsWithChatCommand } from "../text-policy";

export interface HotWordsSettings {
  /** Zeilen der Rangliste. */
  entries: number;
  /** Ab so vielen Personen erscheint ein Wort. */
  min_persons: number;
  /** Wer im Chat ein- und ausblendet. */
  operators: "mods" | "broadcaster";
  auto_hide_min: number | null;
  /** Wie Schlüssel geschrieben, siehe `HotWordPick`. */
  extra_fillers: string[];
  ignored_logins: string[];
}

/** Ein Emote von 7TV. Nur von einem animierten gibt es ein eigenes Standbild. */
export interface SevenTvEmote { id: string; animated: boolean }

/** Das Emote von 7TV mit genau diesem Namen. */
export type SevenTvLookup = (name: string) => SevenTvEmote | undefined;

/** Was das Overlay von einer Runde bekommt. */
export interface HotWordsData {
  persons: number;
  /** `seventv` gibt es nur bei einem Emote von 7TV, `emote_id` nur bei einem von Twitch. */
  rows: Array<{ label: string; emote_id: string | null; seventv?: SevenTvEmote; n: number }>;
  /** Die Zeilen sind vorgegebene Antworten: Es erscheinen alle, auch die mit 0. */
  fixed?: boolean;
}

export const HOT_WORDS_SAMPLE: HotWordsData = {
  persons: 42,
  rows: [
    { label: "ja", emote_id: null, n: 23 }, { label: "Kappa", emote_id: "25", n: 14 }, { label: "nein", emote_id: null, n: 8 },
    { label: "2", emote_id: null, n: 4 }, { label: "vielleicht", emote_id: null, n: 2 }
  ]
};

const EXTRA_FILLERS_MAX = 100;
const IGNORED_LOGINS_MAX = 50;
const LOGIN = /^[a-z0-9_]{1,25}$/;
/** So lang darf ein Eintrag beider Listen ankommen, mit Leerraum und Satzzeichen. Ein Import begrenzt ihn sonst nicht. */
const RAW_ENTRY_MAX = 200;
/** So viele Einträge je erlaubtem dürfen ankommen, bevor leere und doppelte wegfallen. */
const RAW_ENTRIES_FACTOR = 10;

/**
 * Grenzen einer Runde, `wordLength` in Zeichen, für das Wort wie für seinen Schlüssel, `candidates` je Nachricht, `removed` für
 * die Schlüssel, die `!hotwords weg` sperrt, und `answers` für vorgegebene Antworten.
 */
export const HOT_WORDS_LIMITS = {
  persons: 3000, wordsPerPerson: 10, words: 500, wordLength: 25, candidates: 10, removed: 50, answers: 10
};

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
  /** Das Wort in Kleinbuchstaben, bei einem Emote `EMOTE_KEY` oder `SEVENTV_KEY` und seine ID. */
  key: string;
  /** Wie die Person es geschrieben hat, bei einem Emote sein Name. */
  label: string;
  emote_id: string | null;
  seventv?: SevenTvEmote;
}

/** Text und Fragmente einer Nachricht, wie Twitch sie liefert. */
interface ChatText { text: string; fragments: unknown[] }

export type HotWordsCommand =
  | { type: "toggle" | "stop" }
  /** `typed` in Kleinbuchstaben, wenn es mehr ist als das Wort, etwa mit Satzzeichen: So könnte noch ein Emote heißen. */
  | { type: "remove"; word: HotWordPick; typed?: string }
  /** Zwei bis `HOT_WORDS_LIMITS.answers` verschiedene, wie getippt. */
  | { type: "answers"; answers: HotWordPick[] };

/** Stehen nur hier vor einer ID. Ein Wort enthält nie Leerraum, also kann kein Text und kein Füllwort einem Emote gleichen. */
const EMOTE_KEY = "emote ";
const SEVENTV_KEY = "7tv ";
const EMOTE_ID = /^[A-Za-z0-9_]{1,64}$/;
/** Was niemand sieht: Steuerzeichen, Zeichen ohne Breite, halbe Surrogate, leere Blindenschrift. */
const INVISIBLE = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}\u2800]/gu;
/** Satzzeichen, Emojis, „^“ und „~“ am Rand eines Worts. Andere Symbole bleiben, sonst würde „<3“ zur Stimme für 3. */
const EDGE = "\\p{P}^~\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\p{Regional_Indicator}";
/** Das Wort ohne seine Ränder in Gruppe 1. In einem Zug vom Ende her, damit lange Texte nicht quadratisch kosten. */
const WITHOUT_EDGES = new RegExp(`^[\\p{M}${EDGE}]*(.*[^\\p{Me}${EDGE}])?`, "su");
/** „:D“, „:3“ oder „;-P“: Ohne Satzzeichen bliebe ein Buchstabe oder eine Zahl, die niemand gemeint hat. */
const SMILEY = /^[:;=]-?[\p{L}\p{N}]$/u;
const LETTER_OR_NUMBER = /[\p{L}\p{N}]/u;
/** Flagge, Landesteil oder Bild, auch aus bis zu vier Bildern zusammengesetzt wie eine Familie. */
const PICTURE = "\\p{Extended_Pictographic}[\\uFE0F\\p{Emoji_Modifier}]{0,2}";
const EMOJI = new RegExp("\\p{Regional_Indicator}{2}|\\u{1F3F4}[\\u{E0020}-\\u{E007E}]{1,6}\\u{E007F}|" +
  `${PICTURE}(?:\\u200D${PICTURE}){0,3}`, "u");
/** Hautton und Darstellung machen aus einem Emoji kein anderes Wort. */
const EMOJI_VARIANT = /[\uFE0E\uFE0F\p{Emoji_Modifier}]/gu;

export function defaultHotWordsSettings(): HotWordsSettings {
  return { entries: 5, min_persons: 2, operators: "mods", auto_hide_min: null, extra_fillers: [], ignored_logins: ["fossabot"] };
}

/** Verlangt alle Felder. Leere und doppelte Einträge der Listen fallen weg. */
export function validateHotWordsSettings(raw: unknown):
  | { ok: true; settings: HotWordsSettings }
  | { ok: false; fields: Array<{ field: string; code: string }> } {
  if (!isRecord(raw)) return { ok: false, fields: [{ field: "settings", code: "object_required" }] };
  const known = Object.keys(defaultHotWordsSettings());
  const fields = Object.keys(raw).filter((field) => !known.includes(field)).map((field) => ({ field, code: "unknown" }));
  const { entries, min_persons, operators, auto_hide_min } = raw;
  if (!isIntegerIn(entries, 3, 10)) fields.push({ field: "entries", code: "range" });
  if (!isIntegerIn(min_persons, 1, 10)) fields.push({ field: "min_persons", code: "range" });
  if (operators !== "mods" && operators !== "broadcaster") fields.push({ field: "operators", code: "enum" });
  if (auto_hide_min !== null && !isIntegerIn(auto_hide_min, 1, 120)) fields.push({ field: "auto_hide_min", code: "range" });
  const readList = (field: "extra_fillers" | "ignored_logins", max: number, read: (entry: string) => string | null): string[] => {
    const list = cleanList(raw[field], max, read);
    if (Array.isArray(list)) return list;
    fields.push({ field, code: list });
    return [];
  };
  const extra_fillers = readList("extra_fillers", EXTRA_FILLERS_MAX, readFiller);
  const ignored_logins = readList("ignored_logins", IGNORED_LOGINS_MAX, readLogin);
  if (fields.length > 0) return { ok: false, fields };
  return { ok: true, settings: { entries, min_persons, operators, auto_hide_min, extra_fillers, ignored_logins } as HotWordsSettings };
}

/** Die Einträge, wie `read` sie schreibt, sonst der Code des Fehlers. */
function cleanList(raw: unknown, max: number, read: (entry: string) => string | null): string[] | string {
  if (!Array.isArray(raw)) return "array_required";
  if (raw.length > max * RAW_ENTRIES_FACTOR) return "limit_reached";
  const entries = new Set<string>();
  for (const value of raw as unknown[]) {
    if (typeof value !== "string" || value.length > RAW_ENTRY_MAX) return "text";
    if (value.trim() === "") continue;
    const entry = read(value);
    if (entry === null) return "text";
    entries.add(entry);
  }
  return entries.size > max ? "limit_reached" : [...entries];
}

/**
 * Als Schlüssel, damit der Eintrag genau das trifft, was im Chat gezählt würde. Nur, wenn der Schlüssel selbst wieder so
 * gelesen wird: Aus „=D!“ würde „=d“, ein Smiley, und die gespeicherten Einstellungen wären beim nächsten Mal ungültig.
 */
function readFiller(entry: string): string | null {
  const key = readKey(entry);
  return key !== null && readKey(key) === key ? key : null;
}

function readKey(entry: string): string | null {
  const [token, ...rest] = splitWords(entry);
  return token === undefined || rest.length > 0 ? null : readWord(token)?.key ?? null;
}

function readLogin(entry: string): string | null {
  const login = entry.trim().replace(/^@/, "").toLowerCase();
  return LOGIN.test(login) ? login : null;
}

/**
 * Das erste Wort, das kein Füllwort ist. Es fehlt bei einem Command und wenn unter den ersten Kandidaten keines ist.
 * Sperrbegriffe prüft der Aufrufer am Ergebnis mit `matchesHotWordBlockTerms`: Hinter einem gesperrten Wort darf kein
 * späteres nachrücken.
 */
export function pickHotWord(message: ChatText, fillers: ReadonlySet<string>, seventv?: SevenTvLookup): HotWordPick | null {
  if (startsWithChatCommand(withoutInvisible(message.text))) return null;
  let seen = 0;
  for (const candidate of candidates(message.fragments, seventv)) {
    if (candidate && !fillers.has(candidate.key)) return candidate;
    seen += 1;
    if (seen >= HOT_WORDS_LIMITS.candidates) return null;
  }
  return null;
}

/**
 * Ob ein gezeigtes Wort einen Sperrbegriff trifft. Beide Seiten werden so vereinheitlicht wie ein Wort aus dem Chat, dazu
 * ohne Zeichen, die nur auf einem Buchstaben liegen. Schriften mit eigenen Vokalzeichen werden dadurch gröber verglichen.
 */
export function matchesHotWordBlockTerms(label: string, terms: readonly string[]): boolean {
  // Kleinbuchstaben vor den Zeichen: Erst sie trennen den Punkt vom „İ“. Und davor NFKC, das ihn erst mit „I“ verbindet.
  const unify = (text: string): string =>
    withoutMarks(withoutInvisible(foldApostrophes(text)).normalize("NFKC").toLowerCase());
  return matchesBlockTerms(unify(label), terms.map(unify));
}

/**
 * Die erste vorgegebene Antwort der Nachricht, die noch erlaubt ist, wo immer sie steht. Füllwörter gibt es hier nicht. Als
 * Emote von 7TV gilt nur, was unter den Antworten eines ist: „D:“ bleibt sonst Text, auch wenn die Liste es inzwischen kennt.
 */
export function pickHotWordAnswer(message: ChatText, answers: readonly HotWordPick[],
  isAllowed: (answer: HotWordPick) => boolean = () => true): HotWordPick | null {
  if (startsWithChatCommand(withoutInvisible(message.text))) return null;
  for (const candidate of candidates(message.fragments, withKnownEmotes(answers))) {
    const answer = candidate && answers.find((other) => isAllowed(other) && isSameAnswer(other, candidate));
    if (answer) return answer;
  }
  return null;
}

/** Als Antwort sind ein Emote und das Wort, das so heißt wie es, dasselbe. */
function isSameAnswer(left: HotWordPick, right: HotWordPick): boolean {
  return left.key === right.key || left.label.toLowerCase() === right.label.toLowerCase();
}

/**
 * Sucht zuerst unter Wörtern, die es schon gibt, nach einem Emote von 7TV mit diesem Namen, ohne Groß- und Kleinschreibung.
 * Das getippte „d:“ meint dann „D:“ und nicht das Wort „d“, auch wenn der Satz das Emote nicht mehr hat.
 */
function withKnownEmotes(known: ReadonlyArray<Pick<HotWordPick, "label" | "seventv">>, seventv?: SevenTvLookup): SevenTvLookup {
  return (name) => {
    const label = withoutInvisible(name).toLowerCase();
    return known.find((word) => word.seventv && word.label.toLowerCase() === label)?.seventv ?? seventv?.(name);
  };
}

/**
 * `!hotwords`, `!hotwords stop`, `!hotwords weg <Wort>` und `!hotwords <Antwort> <Antwort> …`. Jeder andere Zusatz ist kein
 * Command, auch eine einzelne Antwort: Ein Tippfehler startet nie eine Runde. `counted` liefert die Wörter der laufenden Runde
 * und wird nur für `weg` gefragt.
 */
export function parseHotWordsCommand({ text, fragments }: ChatText, seventv?: SevenTvLookup,
  counted: () => Parameters<typeof withKnownEmotes>[0] = () => []): HotWordsCommand | null {
  const [command, first, ...rest] = splitWords(text).map((token) => withoutInvisible(token).toLowerCase()).filter(Boolean);
  if (command !== "!hotwords") return null;
  if (first === undefined) return { type: "toggle" };
  if (first === "stop") return rest.length === 0 ? { type: "stop" } : null;
  if (!fragments.every((fragment) => isRecord(fragment) && (fragment.type === "text" || fragment.type === "emote"))) return null;
  const answers: HotWordPick[] = [];
  const words = candidates(fragments, withKnownEmotes(first === "weg" ? counted() : answers, seventv));
  // Der Command selbst.
  words.next();
  if (first === "weg") {
    words.next();
    const word = words.next().value;
    if (!word || !words.next().done) return null;
    const [typed] = rest;
    // Länger als ein Wort ist kein Name, der zählt.
    if (typed === undefined || typed === word.label.toLowerCase() || isTooLong(typed)) return { type: "remove", word };
    return { type: "remove", word, typed };
  }
  for (const word of words) {
    if (!word) return null;
    if (answers.some((answer) => isSameAnswer(answer, word))) continue;
    // Jede Person kann das schreiben, also hier abbrechen und nicht erst am Ende der Nachricht.
    if (answers.length >= HOT_WORDS_LIMITS.answers) return null;
    answers.push(word);
  }
  // Auch mit Satzzeichen, etwa „weg:“, ist das keine Antwort.
  if (answers[0]?.key === "stop" || answers[0]?.key === "weg") return null;
  return answers.length >= 2 ? { type: "answers", answers } : null;
}

/** Jedes Emote und jedes Stück Text, `null` für eines, das kein Wort ist. Erwähnungen, Cheers, GIFs und Unsichtbares fehlen. */
function* candidates(fragments: unknown[], seventv?: SevenTvLookup): Generator<HotWordPick | null, undefined> {
  for (const fragment of fragments) {
    if (!isRecord(fragment) || typeof fragment.text !== "string") continue;
    const emoteId = fragment.type === "emote" && isRecord(fragment.emote) ? fragment.emote.id : null;
    if (isEmoteId(emoteId)) {
      yield { key: EMOTE_KEY + emoteId, label: emoteLabel(fragment.text) || emoteId, emote_id: emoteId };
    } else if (fragment.type === "text" || fragment.type === "emote") {
      // Der Name bei 7TV gilt so, wie er getippt ist, auch mit Satzzeichen wie in „D:“.
      for (const typed of fragment.text.split(/\s+/u)) {
        const emote = seventv?.(typed);
        if (emote) yield { key: SEVENTV_KEY + emote.id, label: emoteLabel(typed) || emote.id, emote_id: null, seventv: emote };
        else for (const token of splitWords(typed)) if (withoutInvisible(token)) yield readWord(token);
      }
    }
  }
}

function emoteLabel(name: string): string {
  return capCharacters(withoutInvisible(name).trim(), HOT_WORDS_LIMITS.wordLength);
}

/** Ob das Overlay daraus die Adresse des Bilds bauen darf. */
export function isEmoteId(value: unknown): value is string {
  return typeof value === "string" && EMOTE_ID.test(value);
}

function withoutInvisible(text: string): string {
  return text.replace(INVISIBLE, "");
}

/** Erst NFKC: Die Punkte von „ö“ gehören zum Buchstaben und bleiben, ein Strich darunter nicht. */
function withoutMarks(text: string): string {
  return text.normalize("NFKC").replace(/\p{M}/gu, "");
}

function foldApostrophes(text: string): string {
  return text.replace(/[´`’‘ʼ]/gu, "'");
}

/** Vereinheitlicht vor dem Trennen: NFKC macht aus „´“ sonst ein Leerzeichen und zerlegt „geht´s“. */
function splitWords(text: string): string[] {
  return foldApostrophes(text).normalize("NFKC").split(/\s+/u).filter(Boolean);
}

function readWord(token: string): HotWordPick | null {
  // Noch einmal beides: Zwischen einem Buchstaben und seinen Punkten kann etwas Unsichtbares gestanden haben, und NFKC macht
  // aus „｀“ und „ŉ“ erst jetzt einen Apostroph.
  const visible = foldApostrophes(withoutInvisible(token).normalize("NFKC"));
  if (SMILEY.test(visible)) return null;
  const word = WITHOUT_EDGES.exec(visible)?.[1] ?? "";
  if (!LETTER_OR_NUMBER.test(word)) {
    const emoji = EMOJI.exec(token)?.[0];
    return emoji === undefined ? null : { key: emoji.replace(EMOJI_VARIANT, ""), label: emoji, emote_id: null };
  }
  // Kleinbuchstaben können mehr Zeichen haben: Aus „İ“ werden zwei.
  const key = word.toLowerCase();
  if (isTooLong(word) || isTooLong(key)) return null;
  // Geprüft wird, was zu lesen wäre, nicht das Token: Unsichtbares und Striche an Buchstaben können einen Link tarnen.
  // Browser lesen „。“ als Punkt.
  if (hasUrlOrDomain(withoutMarks(word).replaceAll("。", "."))) return null;
  return { key, label: word, emote_id: null };
}

function isTooLong(text: string): boolean {
  return Array.from(text).length > HOT_WORDS_LIMITS.wordLength;
}

function isIntegerIn(value: unknown, min: number, max: number): boolean {
  return Number.isInteger(value) && (value as number) >= min && (value as number) <= max;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
