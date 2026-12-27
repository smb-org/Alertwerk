/** Deutsche Ordnungszahlen ausschreiben, damit die Stimme den Punkt nicht als Satzende liest.
 *  Ersetzt wird nur, wo ein Beugungswort davor die Endung festlegt und ein Wort folgt. */

const WEAK_N = new Set(["im", "am", "vom", "zum", "zur", "beim", "dem", "den", "des", "diesem", "diesen", "jedem",
  "jeden", "einem", "einen", "meinem", "meinen", "deinem", "deinen", "seinem", "seinen", "ihrem", "ihren",
  "unserem", "unseren", "eurem", "euren"]);
const WEAK_E = new Set(["die", "das", "ins", "der"]);
/** Nach diesen steht „der“ im Dativ oder Genitiv. */
const BEFORE_DATIVE_DER = /(?<![\p{L}\p{N}_-])(?:in|an|auf|aus|bei|mit|nach|seit|von|vor|zu|während|ab|über|unter|hinter|neben|zwischen)\s+$/iu;
/** Wort, Zahl von 1 bis 999, Punkt; dahinter muss ein Buchstabe folgen. */
const CANDIDATE = /(?<![\p{L}\p{N}_-])(\p{L}+)(\s+)([1-9]\d{0,2})\.(?=\s+\p{L})/gu;

const UNITS = ["", "ein", "zwei", "drei", "vier", "fünf", "sechs", "sieben", "acht", "neun"];
const TENS = ["", "", "zwanzig", "dreißig", "vierzig", "fünfzig", "sechzig", "siebzig", "achtzig", "neunzig"];
const UP_TO_19 = ["", "erste", "zweite", "dritte", "vierte", "fünfte", "sechste", "siebte", "achte", "neunte", "zehnte",
  "elfte", "zwölfte", "dreizehnte", "vierzehnte", "fünfzehnte", "sechzehnte", "siebzehnte", "achtzehnte", "neunzehnte"];

export function spellOrdinals(text: string): string {
  return text.replace(CANDIDATE, (match, word: string, space: string, digits: string, offset: number) => {
    const key = word.toLowerCase();
    let ending: "" | "n";
    if (WEAK_N.has(key)) ending = "n";
    else if (!WEAK_E.has(key)) return match;
    else ending = key === "der" && BEFORE_DATIVE_DER.test(text.slice(0, offset)) ? "n" : "";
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
