/** One route as the source checks it: `POST /lists/*`. `*` is a variable part, `ANY` a path without a check of the method. */
export interface Route { key: string; method: string; matches: (path: string) => boolean }

interface Part { paths: Map<string, (path: string) => boolean>; methods: Set<string>; composite: boolean }
interface Span { from: number; to: number }

const PATH = String.raw`(?:url\.pathname|channelPath|path)`;
const REGEX = String.raw`\/\^(?:\\.|[^\n\\])*?\/u`;
const COMPARED = /request\.method\s*[!=]==/gu;
/** Hands the method on, decides nothing. */
const PASSED_ON = ["requestNeedsActor(request.method, path)",
  "rollbackChatRuleWrite(channel, channelPath, request.method, previousChatRule, response,"];

/**
 * Reads the routes from the source of a routing function, so that a new one cannot be forgotten: from every condition that
 * compares the path or the method. A check of the method alone belongs to the innermost block with a path around it,
 * otherwise to its function. Throws for a use of `request.method` that it does not understand.
 */
export function readRoutes(source: string): Route[] {
  const code = source.replace(/\/\*[\s\S]*?\*\//gu, blank).replace(/(^|\s)\/\/.*$/gmu, blank);
  const named = new Map<string, Part>();
  const routes = new Map<string, Route>();
  const blocks: Array<Span & { part: Part; used: boolean }> = [];
  const seen: Span[] = [];
  const add = (method: string, label: string, matches: (path: string) => boolean): void => {
    routes.set(`${method} ${label}`, { key: `${method} ${label}`, method, matches });
  };

  function enter(span: Span, block: Span | null): Part {
    seen.push(span);
    const whole = emptyPart();
    for (const text of alternatives(code.slice(span.from, span.to))) {
      const part = readPart(text, named);
      if (part.composite) whole.composite = true;
      else if (part.paths.size === 0) {
        for (const method of part.methods) belongsTo(span.from, method);
      } else if (part.methods.size > 0) {
        for (const method of part.methods) for (const [label, matches] of part.paths) add(method, label, matches);
      }
      if (!part.composite) for (const [label, matches] of part.paths) whole.paths.set(label, matches);
      for (const method of part.methods) whole.methods.add(method);
    }
    if (block && (whole.paths.size > 0 || whole.composite)) {
      blocks.push({ ...block, part: whole, used: whole.composite || whole.methods.size > 0 });
    }
    return whole;
  }

  function belongsTo(at: number, method: string): void {
    const around = blocks.filter((block) => block.from <= at && at < block.to).at(-1);
    if (around) {
      around.used = true;
      if (!around.part.composite) for (const [label, matches] of around.part.paths) add(method, label, matches);
      return;
    }
    const functions = [...code.slice(0, at).matchAll(/function (\w+)/gu)];
    add(method, `in ${functions.at(-1)?.[1] ?? "?"}`, () => false);
  }

  for (const match of code.matchAll(/\bif \(|\bconst (\w+) = /gu)) {
    const from = match.index + match[0].length;
    const name = match[1];
    if (name === undefined) {
      const to = closing(code, from);
      const body = code.slice(to + 1).match(/^\s*\{/u);
      const start = to + 1 + (body?.[0].length ?? 0);
      enter({ from, to }, { from: start, to: body ? closing(code, start) : code.indexOf(";", start) });
      continue;
    }
    const to = statementEnd(code, from);
    const value = code.slice(from, to);
    const matched = value.match(new RegExp(String.raw`^${PATH}\.match\((${REGEX})\)$`, "u"));
    if (matched) named.set(name, { ...emptyPart(), paths: new Map([pattern(matched[1]!)]) });
    // A function has its own conditions.
    else if (!value.includes("=>") && !value.includes("{") && (value.includes("request.method") || new RegExp(`${PATH} ===|${REGEX}\\.test`, "u").test(value))) {
      const part = enter({ from, to }, null);
      if (part.paths.size > 0) named.set(name, { ...part, composite: part.methods.size > 0 });
    }
  }
  for (const match of code.matchAll(COMPARED)) {
    if (seen.some((span) => span.from <= match.index && match.index < span.to)) continue;
    const method = code.slice(match.index).match(/^request\.method\s*[!=]==\s*"([A-Z]+)"/u);
    if (!method) throw new Error(`unknown check: ${code.slice(match.index, match.index + 80)}`);
    belongsTo(match.index, method[1]!);
  }
  const rest = PASSED_ON.reduce((text, known) => text.replaceAll(known, ""), code).replace(COMPARED, "");
  const unknown = rest.search(/\b(?:request\.method|method \} = request)\b/u);
  if (unknown >= 0) throw new Error(`unknown use of the method: ${rest.slice(Math.max(0, unknown - 40), unknown + 40)}`);
  for (const block of blocks) {
    const around = blocks.filter((other) => other !== block && other.from <= block.from && block.to <= other.to);
    for (const [label, matches] of block.used ? [] : block.part.paths) {
      if (!around.some((other) => other.part.paths.has(label))) add("ANY", label, matches);
    }
  }
  return [...routes.values()].sort((left, right) => left.key < right.key ? -1 : 1);
}

/** The body of a method or function, from its first line to the next one at the same depth. */
export function readFunction(source: string, declaration: string): string {
  const from = source.indexOf(declaration);
  if (from < 0) throw new Error(`not found: ${declaration}`);
  const indent = source.slice(source.lastIndexOf("\n", from) + 1).match(/^ */u)![0];
  return source.slice(from, source.indexOf(`\n${indent}}`, from));
}

/** Methods that TypeScript lets nobody call from outside. Everything else on the prototype can be called by the Worker. */
export function readHiddenMethods(source: string): string[] {
  return [...source.matchAll(/^ {2}(?:[a-z]+ )*?(?:private|protected) (?:(?:async|override|abstract|get|static) )*(\w+)[(<]/gmu)]
    .map((match) => match[1]!);
}

function readPart(text: string, named: ReadonlyMap<string, Part>): Part {
  const part = emptyPart();
  for (const match of text.matchAll(new RegExp(String.raw`${PATH} === "([^"]+)"`, "gu"))) {
    part.paths.set(match[1]!, (path) => path === match[1]);
  }
  for (const match of text.matchAll(new RegExp(String.raw`${PATH}\.startsWith\("([^"]+)"\)`, "gu"))) {
    part.paths.set(`${match[1]!}*`, (path) => path.startsWith(match[1]!));
  }
  for (const match of text.matchAll(new RegExp(String.raw`(${REGEX})\.test\(${PATH}\)`, "gu"))) {
    const [label, matches] = pattern(match[1]!);
    part.paths.set(label, matches);
  }
  for (const [name, known] of named) {
    if (!new RegExp(String.raw`(?<![.\w])${name}\b`, "u").test(text)) continue;
    if (known.composite) part.composite = true;
    for (const [label, matches] of known.paths) part.paths.set(label, matches);
  }
  if (text.includes("request.method")) {
    for (const match of text.matchAll(/"(GET|HEAD|POST|PUT|PATCH|DELETE)"/gu)) part.methods.add(match[1]!);
  }
  return part;
}

function pattern(literal: string): [string, (path: string) => boolean] {
  const expression = new RegExp(literal.slice(1, -2), "u");
  const label = literal.slice(2, -2).replace(/\$$/u, "").replaceAll("\\/", "/").replaceAll("(?:", "(")
    .replace(/\[[^\]]+\](?:\{[^}]+\}|[*+])?/gu, "*").replace(/\.\*/gu, "*").replace(/\*{2,}/gu, "*").replace(/\(\*\)/gu, "*");
  return [label, (path) => expression.test(path)];
}

function emptyPart(): Part {
  return { paths: new Map(), methods: new Set(), composite: false };
}

function blank(text: string): string {
  return text.replace(/[^\n]/gu, " ");
}

/** Position of the bracket that closes the one before `from`. */
function closing(code: string, from: number): number {
  let depth = 1;
  for (let at = from; at < code.length; at += 1) {
    if ("({[".includes(code[at]!)) depth += 1;
    else if (")}]".includes(code[at]!)) depth -= 1;
    if (depth === 0) return at;
  }
  throw new Error("unbalanced source");
}

function statementEnd(code: string, from: number): number {
  let depth = 0;
  for (let at = from; at < code.length; at += 1) {
    if ("({[".includes(code[at]!)) depth += 1;
    else if (")}]".includes(code[at]!)) depth -= 1;
    else if (code[at] === ";" && depth === 0) return at;
    if (depth < 0) return at;
  }
  return code.length;
}

/** Splits at every `||` outside of brackets. */
function alternatives(condition: string): string[] {
  const parts = [""];
  let depth = 0;
  for (let at = 0; at < condition.length; at += 1) {
    if ("({[".includes(condition[at]!)) depth += 1;
    else if (")}]".includes(condition[at]!)) depth -= 1;
    if (depth === 0 && condition.startsWith("||", at)) {
      parts.push("");
      at += 1;
    } else parts[parts.length - 1] += condition[at]!;
  }
  return parts;
}
