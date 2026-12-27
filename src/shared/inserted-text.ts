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

/** Setzt die Platzhalter einer Vorlage ein und merkt sich dabei, wo ihre Werte im fertigen Text stehen. */
export function fillTemplate(template: string, values: Record<string, string>): FilledTemplate {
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
  raw += template.slice(last);
  const text = collapse(raw).trim();
  return { text, inserted: marks.length > 0 ? finalRanges(raw, text, marks) : [] };
}

/** Überträgt Stellen aus dem rohen Text auf den mit zusammengefasstem Leerraum, an Grenzen ganzer Zeichen. */
function finalRanges(raw: string, text: string, marks: TextRange[]): TextRange[] {
  const bounds = [...new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text)].map((part) => part.index);
  bounds.push(text.length);
  // Ein Zeichen über einer Grenze gehört ganz zu dem Teil, in dem es beginnt.
  const at = (index: number): number => {
    const offset = collapse(raw.slice(0, index)).trimStart().length;
    return bounds.find((bound) => bound >= offset) ?? text.length;
  };
  const ranges: TextRange[] = [];
  for (const mark of marks) {
    let [start, end] = [at(mark[0]), at(mark[1])];
    while (start < end && text[start] === " ") start += 1;
    while (end > start && text[end - 1] === " ") end -= 1;
    if (start === end) continue;
    const previous = ranges.at(-1);
    if (previous && previous[1] === start) previous[1] = end;
    else ranges.push([start, end]);
  }
  return ranges;
}
