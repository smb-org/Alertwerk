/** Deutsche Ordnungszahlen ausschreiben, damit die Stimme den Punkt nicht als Satzende liest.
 *  Ersetzt wird nur, wo ein Beugungswort davor die Endung festlegt und ein Wort folgt. */

const WEAK_N = new Set(["im", "am", "vom", "zum", "zur", "beim", "dem", "den", "des", "diesem", "diesen", "jedem",
  "jeden", "einem", "einen", "meinem", "meinen", "deinem", "deinen", "seinem", "seinen", "ihrem", "ihren",
  "unserem", "unseren", "eurem", "euren"]);
const WEAK_E = new Set(["das", "ins"]);
/** Nur nach diesen steht bei „der“ die Endung fest. „die“ fehlt: „die 50. Danke“ ist ein Satzende, im Plural endet es auf „-en“. */
const BEFORE_DATIVE_DER = /(?<![\p{L}\p{N}_-])(?:in|an|auf|aus|bei|mit|nach|seit|von|vor|zu|ab|über|unter|hinter|neben|zwischen)\s+$/iu;
/** Wort, Zahl von 1 bis 999, Punkt; dahinter muss ein Buchstabe folgen. */
const CANDIDATE = /(?<![\p{L}\p{N}_-])(\p{L}+)(\s+)([1-9]\d{0,2})\.(?=\s+\p{L})/gu;

const UNITS = ["", "ein", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun"];
const TENS = ["", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig"];
const UP_TO_19 = ["", "erste", "zweite", "dritte", "vierte", "fünfte", "sechste", "siebte", "achte", "neunte", "zehnte",
  "elfte", "zwölfte", "dreizehnte", "vierzehnte", "fünfzehnte", "sechzehnte", "siebzehnte", "achtzehnte", "neunzehnte"];

export function spellOrdinals(text: string): string {
  return text.replace(CANDIDATE, (match, word: string, space: string, digits: string, offset: number) => {
    const key = word.toLowerCase();
    const isDative = WEAK_N.has(key) || (key === "der" && BEFORE_DATIVE_DER.test(text.slice(0, offset)));
    if (!isDative && !WEAK_E.has(key)) return match;
    const ending = isDative ? "n" : "";
    return `${word}${space}${ordinal(Number(digits))}${ending}`;
  });
}

/** Grundform auf „-e“ für 1 bis 999. */
function ordinal(value: number): string {
  const rest = value % 100;
  const hundreds = value < 100 ? "" : `${value < 200 ? "" : UNITS[Math.floor(value / 100)]}hundert`;
  if (rest === 0) return `${hundreds}ste`;
  if (rest < 20) return `${hundreds}${UP_TO_19[rest]}`;
  const unit = rest % 10;
  return `${hundreds}${unit ? `${UNITS[unit]}und` : ""}${TENS[Math.floor(rest / 10)]}ste`;
}
