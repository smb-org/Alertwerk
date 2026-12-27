/** Stelle im fertigen Text, in UTF-16-Einheiten: Anfang und Ende (ausschließlich). */
export type TextRange = [start: number, end: number];

export interface FilledTemplate {
  text: string;
  /** Was Platzhalter eingesetzt haben, aufsteigend, ohne Überschneidung und nie leer. */
  inserted: TextRange[];
}

/** Zuschauertext und KI-Text zählen nicht als eingesetzt; `{args}` ist ein Teil der Nachricht. */
const NOT_MARKED: ReadonlySet<string> = new Set(["message", "args", "ai"]);

const collapse = (value: string): string => value.replace(/\s+/gu, " ");

/** Setzt die Platzhalter einer Vorlage ein; die Stellen der Werte gelten für den rohen Text. */
function fill(template: string, values: Record<string, string>): { raw: string; marks: TextRange[] } {
  let raw = "";
  let last = 0;
  const marks: TextRange[] = [];
  for (const match of template.matchAll(/\{([a-z_]+)\}/giu)) {
    raw += template.slice(last, match.index);
    last = match.index + match[0].length;
    const name = match[1]!;
    const value = values[name] ?? "";
    if (value && !NOT_MARKED.has(name)) marks.push([raw.length, raw.length + value.length]);
    raw += value;
  }
  return { raw: raw + template.slice(last), marks };
}

export function renderTemplate(template: string, values: Record<string, string>): string {
  return collapse(fill(template, values).raw).trim();
}

/** Wie `renderTemplate`, dazu die Stellen der Werte. Ohne `Intl.Segmenter` (ältere Browser) gibt es keine Stellen. */
export function fillTemplate(template: string, values: Record<string, string>): FilledTemplate {
  const { raw, marks } = fill(template, values);
  const text = collapse(raw).trim();
  const Segmenter = (Intl as Partial<typeof Intl>).Segmenter;
  return { text, inserted: Segmenter && marks.length > 0 ? finalRanges(raw, text, marks, Segmenter) : [] };
}

/** Überträgt Stellen aus dem rohen Text auf den mit zusammengefasstem Leerraum, an Grenzen ganzer Zeichen. */
function finalRanges(raw: string, text: string, marks: TextRange[], Segmenter: typeof Intl.Segmenter): TextRange[] {
  const parts = [...new Segmenter(undefined, { granularity: "grapheme" }).segment(text)];
  // Ein Zeichen über einer Grenze gehört ganz zu dem Teil, in dem es beginnt.
  const partAt = (index: number): number => {
    const offset = collapse(raw.slice(0, index)).trimStart().length;
    const found = parts.findIndex((part) => part.index >= offset);
    return found < 0 ? parts.length : found;
  };
  const ranges: TextRange[] = [];
  for (const mark of marks) {
    let [first, end] = [partAt(mark[0]), partAt(mark[1])];
    while (first < end && parts[first]!.segment === " ") first += 1;
    while (end > first && parts[end - 1]!.segment === " ") end -= 1;
    if (first === end) continue;
    const range: TextRange = [parts[first]!.index, parts[end]?.index ?? text.length];
    const previous = ranges.at(-1);
    if (previous && previous[1] === range[0]) previous[1] = range[1];
    else ranges.push(range);
  }
  return ranges;
}
