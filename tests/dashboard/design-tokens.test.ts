import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Wächter für das Design-System der Oberfläche: ein Farbsatz im `@theme static`-Block von app.css,
// Radien und Schriftgrößen nur aus der Skala. Neue Dateien unter src/dashboard sind automatisch dabei.

const ROOT = "src/dashboard";
const THEME_FILE = "styles/app.css";

type SourceFile = { path: string; text: string };
type Exceptions = { css: readonly CssException[]; content: readonly ContentException[] };
type CssException = { file: string; selector: string; prop: string; value: string; count: number };
type ContentException = { file: string; key: string; value: string; count: number };

// Radien: 0, 4px, 8px, Pille, Kreis und inherit, auch als Teile mehrteiliger Werte.
const RADII = new Set(["0", "4px", "8px", "999px", "50%", "inherit"]);
// Schriftgrößen der Typskala.
const FONT_SIZES = new Set(["11px", "12px", "13px", "14px", "16px", "20px", "28px", "inherit"]);

const RADIUS_PROPS = new Set([
  "border-radius", "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
  "border-start-start-radius", "border-start-end-radius", "border-end-start-radius", "border-end-end-radius",
]);
const RADIUS_KEYS = new Set([
  "borderRadius", "borderTopLeftRadius", "borderTopRightRadius", "borderBottomLeftRadius", "borderBottomRightRadius",
  "borderStartStartRadius", "borderStartEndRadius", "borderEndStartRadius", "borderEndEndRadius",
]);

// Inhaltsfarben und Zierformen, die bleiben. Jeder Eintrag muss genau so oft vorkommen wie angegeben.
export const CSS_EXCEPTIONS: readonly CssException[] = [
  { file: "styles/app.css", selector: ".scene-stage[data-bg=black]", prop: "background", value: "#000", count: 1 },
  { file: "styles/app.css", selector: ".scene-stage[data-bg=white]", prop: "background", value: "#fff", count: 1 },
  { file: "styles/app.css", selector: ".satz-swatch", prop: "border-radius", value: "2px", count: 1 },
  { file: "styles/legacy.css", selector: ".resize-handle", prop: "border-radius", value: "1px", count: 1 },
  { file: "styles/app.css", selector: ".topfi-preview-avatar::after", prop: "border-radius", value: "48% 48% 38% 38%", count: 1 },
  { file: "styles/app.css", selector: ".topfi-preview-subtitles", prop: "font-size", value: "clamp(7px,8cqi,12px)", count: 1 },
];

const INSPECTOR = "editor/Inspector.tsx";
const LAYER_LIST = "editor/LayerList.tsx";
const BACKGROUND = "editor/SceneBackground.tsx";
const PREVIEW = "editor/preview.ts";
const ALERT_PREVIEW = "sections/AlertPreview.tsx";
export const CONTENT_EXCEPTIONS: readonly ContentException[] = [
  { file: INSPECTOR, key: "color", value: "#17181bf0", count: 1 },
  { file: INSPECTOR, key: "from", value: "#17181bf0", count: 2 },
  { file: INSPECTOR, key: "to", value: "#e9a23b", count: 2 },
  { file: INSPECTOR, key: "color", value: "#e9a23b", count: 4 },
  { file: INSPECTOR, key: "color", value: "#e9a23b66", count: 2 },
  { file: INSPECTOR, key: "color", value: "#17181b", count: 2 },
  { file: INSPECTOR, key: "color", value: "#17181bcc", count: 2 },
  { file: INSPECTOR, key: "color", value: "#17181bdc", count: 2 },
  { file: INSPECTOR, key: "color", value: "#ffffff", count: 1 },
  { file: LAYER_LIST, key: "color", value: "#ffffff", count: 1 },
  { file: LAYER_LIST, key: "color", value: "#e9a23b", count: 2 },
  { file: LAYER_LIST, key: "color", value: "#17181bf0", count: 1 },
  { file: BACKGROUND, key: "backgroundColor", value: "#000", count: 1 },
  { file: BACKGROUND, key: "backgroundColor", value: "#fff", count: 1 },
  { file: PREVIEW, key: "fill", value: "rgb(52 57 64)", count: 1 },
  { file: PREVIEW, key: "fill", value: "#a6a39b", count: 2 },
  { file: ALERT_PREVIEW, key: "fill", value: "rgb(52 57 64)", count: 1 },
  { file: ALERT_PREVIEW, key: "fill", value: "#a6a39b", count: 2 },
];

const NAMED_COLORS = ("aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen").split(" ");
const NAMED_RE = NAMED_COLORS.join("|");

const HEX_RE = /#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{4}|[0-9a-f]{3})(?![0-9a-z_-])/giu;
const COLOR_FN_RE = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)/giu;
const CSS_NAMED_RE = new RegExp(`(?<![\\w#-])(?:${NAMED_RE})(?![\\w(-])`, "giu");
// Benannte Farben zählen in TS/TSX nur als Wert einer Farbeigenschaft oder eines SVG-Attributs.
const COLOR_KEYS = "color|backgroundColor|borderColor|outlineColor|fill|stroke|stopColor|floodColor|lightingColor|caretColor|accentColor|textDecorationColor|columnRuleColor";
const SOURCE_NAMED_RE = new RegExp(`(?<![\\w-])(${COLOR_KEYS})\\s*[:=]\\s*\\{?\\s*\\\\?["'\`]\\s*(${NAMED_RE})(?![\\w-])`, "gu");

const finding = (file: string, line: number, what: string) => `${file}:${line} ${what}`;

// Blendet Kommentare, Zeichenketten und url() so aus, dass Länge und Zeilen erhalten bleiben.
function maskCss(text: string): string {
  const blank = (s: string) => s.replace(/[^\n]/gu, " ");
  return text.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)/gu, (m) => {
    if (m.startsWith("/*")) return blank(m);
    if (m.startsWith("url(")) return `url(${m.slice(4, -1).replace(/[^\n]/gu, "_")})`;
    return m[0]! + m.slice(1, -1).replace(/[^\n]/gu, "_") + m.at(-1)!;
  });
}

type ThemeBlock = { prelude: string; line: number; names: string[] };
type Declaration = { selector: string; prop: string; value: string; line: number; theme?: ThemeBlock };
type CssModel = { declarations: Declaration[]; themeBlocks: ThemeBlock[] };

function parseCss(text: string): CssModel {
  const src = maskCss(text);
  const model: CssModel = { declarations: [], themeBlocks: [] };
  const lineAt = (i: number) => src.slice(0, i).split("\n").length;
  let i = 0;
  function block(selector: string, theme?: ThemeBlock): void {
    let start = i;
    let depth = 0;
    while (i < src.length) {
      const ch = src[i]!;
      if (ch === "(" || ch === "[") depth++;
      else if (ch === ")" || ch === "]") depth--;
      else if (depth === 0 && ch === "{") {
        const prelude = src.slice(start, i).replace(/\s+/gu, " ").trim();
        const line = lineAt(start + (src.slice(start, i).length - src.slice(start, i).trimStart().length));
        i++;
        const own = prelude.startsWith("@theme") ? { prelude, line, names: [] } : undefined;
        if (own) model.themeBlocks.push(own);
        block(prelude, own);
        start = i;
        continue;
      } else if (depth === 0 && (ch === ";" || ch === "}")) {
        const stmt = src.slice(start, i);
        const lead = stmt.length - stmt.trimStart().length;
        const trimmed = stmt.trim();
        if (trimmed && !trimmed.startsWith("@")) {
          const colon = trimmed.indexOf(":");
          if (colon > 0) {
            model.declarations.push({
              selector,
              prop: trimmed.slice(0, colon).trim().toLowerCase(),
              value: trimmed.slice(colon + 1).replace(/!important/giu, "").replace(/\s+/gu, " ").trim(),
              line: lineAt(start + lead),
              theme,
            });
          }
        }
        i++;
        start = i;
        if (ch === "}") return;
        continue;
      }
      i++;
    }
  }
  block("");
  return model;
}

function splitTop(value: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && /\s|\//u.test(ch)) {
      if (cur) out.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

const FONT_KEYWORDS = new Set(["italic", "oblique", "normal", "bold", "bolder", "lighter", "small-caps", "ultra-condensed", "extra-condensed", "condensed", "semi-condensed", "semi-expanded", "expanded", "extra-expanded", "ultra-expanded"]);

// Größe in der Kurzform `font:`; undefined, wenn keine Größe vorkommt (etwa `font: inherit`).
function fontShorthandSize(value: string): string | undefined {
  if (value === "inherit") return "inherit";
  const tokens: string[] = [];
  let depth = 0;
  let cur = "";
  for (const ch of value) {
    if (ch === "(") depth++;
    if (ch === ")") depth--;
    if (depth === 0 && /\s/u.test(ch)) {
      if (cur) tokens.push(cur);
      cur = "";
    } else cur += ch;
  }
  if (cur) tokens.push(cur);
  for (const token of tokens) {
    if (FONT_KEYWORDS.has(token.toLowerCase()) || /^\d+$/u.test(token)) continue;
    const size = token.startsWith("var(") || token.startsWith("calc(") ? token : token.split("/")[0]!;
    return size;
  }
  return undefined;
}

type Hit = { file: string; line: number; what: string };
type Scan = {
  hits: Hit[];
  /** Funde, die nur über eine Ausnahme erlaubt sind, mit Schlüssel der Ausnahme. */
  allowed: { key: string; line: number }[];
  themeBlocks: ThemeBlock[];
  colorUses: { name: string; line: number }[];
};

const cssExceptionKey = (file: string, selector: string, prop: string, value: string) => `css|${file}|${selector}|${prop}|${value}`;
const contentKey = (file: string, key: string, value: string) => `content|${file}|${key}|${value}`;

function colorsIn(value: string): string[] {
  return [
    ...(value.match(HEX_RE) ?? []),
    ...(value.match(COLOR_FN_RE) ?? []),
    ...(value.match(CSS_NAMED_RE) ?? []),
  ];
}

function scanCss(file: string, text: string, allowList: ReadonlySet<string>): Scan {
  const model = parseCss(text);
  const scan: Scan = { hits: [], allowed: [], themeBlocks: [], colorUses: [] };
  scan.themeBlocks.push(...model.themeBlocks);
  for (const decl of model.declarations) {
    const where = `${decl.prop}: ${decl.value}`;
    const key = cssExceptionKey(file, decl.selector, decl.prop, decl.value);
    const allow = () => scan.allowed.push({ key, line: decl.line });
    for (const m of decl.value.matchAll(/--color-[a-z0-9-]+/gu)) scan.colorUses.push({ name: m[0], line: decl.line });
    if (/--ui-/u.test(decl.prop) || /--ui-/u.test(decl.value)) scan.hits.push({ file, line: decl.line, what: `${where}  (--ui-* ist abgeschafft)` });
    if (decl.theme) {
      if (/^--(?:color|font)-/u.test(decl.prop)) decl.theme.names.push(decl.prop);
      else scan.hits.push({ file, line: decl.line, what: `${where}  (im @theme-Block nur --color-* und --font-*)` });
      continue;
    }
    // Direkte Farben.
    const direct = colorsIn(decl.value);
    if (direct.length > 0) {
      if (allowList.has(key)) allow();
      else scan.hits.push({ file, line: decl.line, what: `${where}  (direkte Farbe ${direct.join(", ")}, stattdessen ein --color-*-Token)` });
    }
    // Radien.
    if (RADIUS_PROPS.has(decl.prop)) {
      const bad = splitTop(decl.value).filter((part) => !RADII.has(part));
      if (bad.length > 0) {
        if (allowList.has(key)) allow();
        else scan.hits.push({ file, line: decl.line, what: `${where}  (Radius ${bad.join(", ")} nicht in 0, 4px, 8px, 999px, 50%)` });
      }
    }
    // Schriftgrößen.
    const size = decl.prop === "font-size" ? decl.value : decl.prop === "font" ? fontShorthandSize(decl.value) : undefined;
    if (size !== undefined && !FONT_SIZES.has(size)) {
      if (allowList.has(key)) allow();
      else scan.hits.push({ file, line: decl.line, what: `${where}  (Schriftgröße ${size} nicht in 11, 12, 13, 14, 16, 20, 28 px)` });
    }
  }
  return scan;
}

// TS/TSX: Quelltext ohne Kommentare, Länge und Zeilen bleiben erhalten. Der Parser unterscheidet
// Kommentare von `//` in Zeichenketten und JSX-Text.
function stripTsComments(file: string, text: string): string {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const chars = text.split("");
  const blank = (pos: number, end: number) => {
    for (let k = pos; k < end; k++) if (chars[k] !== "\n") chars[k] = " ";
  };
  const visit = (node: ts.Node) => {
    if (node.kind !== ts.SyntaxKind.JsxText) {
      for (const range of [...(ts.getLeadingCommentRanges(text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(text, node.pos) ?? []), ...(ts.getTrailingCommentRanges(text, node.end) ?? [])]) {
        blank(range.pos, range.end);
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return chars.join("");
}

const PALETTE = "red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose|slate|gray|zinc|neutral|stone";
const CLASS_START = "(?:^|(?<=[\\s\"'`:]))";
const CLASS_END = "(?=$|[\\s\"'`/\\\\])";
const VARIANTS = "(?:[a-z0-9[\\]_=&>*-]+:)*";
const TW_PALETTE_RE = new RegExp(`${CLASS_START}${VARIANTS}(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|decoration|accent|caret|divide|placeholder)-(?:(?:${PALETTE})-\\d{2,3}|black|white)${CLASS_END}`, "gu");
const TW_ARBITRARY_RE = new RegExp(`${CLASS_START}${VARIANTS}(?:bg|text|fill|stroke|from|to|via|accent|caret|decoration|rounded(?:-[a-z]{1,2})?|font)-\\[[^\\]\\s]+\\]${CLASS_END}`, "gu");
const TW_ARBITRARY_COLOR_RE = new RegExp(`${CLASS_START}${VARIANTS}(?:border|ring|outline|shadow)-\\[(?:#|rgb|hsl|oklch|oklab|color)[^\\]\\s]*\\]${CLASS_END}`, "gu");
const TW_ROUNDED_RE = new RegExp(`${CLASS_START}${VARIANTS}rounded(?:-[a-z]{1,2})?-(?:none|xs|sm|md|lg|xl|2xl|3xl|4xl|full)${CLASS_END}`, "gu");
// Das bloße `rounded` ist auch ein Auswahlwert der Formebene, es zählt nur in einem className.
const TW_ROUNDED_BARE_RE = /className\s*=\s*\{?\s*["'`][^"'`]*?(?<![\w-])rounded(?![\w-])/gu;
const TW_TEXT_SIZE_RE = new RegExp(`${CLASS_START}${VARIANTS}text-(?:xs|sm|base|lg|xl|[2-9]xl)${CLASS_END}`, "gu");

function scanSource(file: string, text: string, allowList: ReadonlySet<string>): Scan {
  const stripped = stripTsComments(file, text);
  const scan: Scan = { hits: [], allowed: [], themeBlocks: [], colorUses: [] };
  const lineAt = (i: number) => stripped.slice(0, i).split("\n").length;
  const add = (index: number, what: string) => scan.hits.push({ file, line: lineAt(index), what });

  for (const m of stripped.matchAll(/--ui-[\w-]*/gu)) add(m.index, `${m[0]}  (--ui-* ist abgeschafft)`);
  for (const m of stripped.matchAll(/--color-[a-z0-9-]+/gu)) scan.colorUses.push({ name: m[0], line: lineAt(m.index) });

  // Direkte Farben, mit dem Schlüssel davor (`color: "#fff"`, `fill=\"#fff\"`).
  const colorHit = (index: number, value: string, keyOverride?: string) => {
    const before = stripped.slice(Math.max(0, index - 40), index);
    const key = keyOverride ?? /([A-Za-z_][\w-]*)\s*[:=]\s*\{?\s*\\?["'`]?\s*$/u.exec(before)?.[1] ?? "";
    const k = contentKey(file, key, value.toLowerCase());
    if (allowList.has(k)) scan.allowed.push({ key: k, line: lineAt(index) });
    else add(index, `${key ? `${key}: ` : ""}${value}  (direkte Farbe, stattdessen var(--color-*))`);
  };
  for (const re of [HEX_RE, COLOR_FN_RE]) for (const m of stripped.matchAll(re)) colorHit(m.index, m[0]);
  for (const m of stripped.matchAll(SOURCE_NAMED_RE)) colorHit(m.index, m[2]!, m[1]!);

  // Radien und Schriftgrößen als Eigenschaften von Style-Objekten. Nur Literale zählen,
  // `fontSize: number` in einem Typ ist kein Wert.
  for (const m of stripped.matchAll(/(?<![\w.])(borderRadius|border\w*Radius|fontSize|font)\s*:\s*("[^"\n]*"|'[^'\n]*'|`[^`\n]*`|-?\d+(?:\.\d+)?)(?![\w.])/gu)) {
    const key = m[1]!;
    const raw = m[2]!;
    const isString = /^["'`]/u.test(raw);
    const value = isString ? raw.slice(1, -1).trim() : raw === "0" ? "0" : `${raw}px`;
    if (RADIUS_KEYS.has(key)) {
      const bad = splitTop(value).filter((part) => !RADII.has(part));
      if (bad.length > 0) add(m.index, `${key}: ${raw}  (Radius ${bad.join(", ")} nicht in 0, 4px, 8px, 999px, 50%)`);
    } else if (key === "fontSize") {
      if (!FONT_SIZES.has(value)) add(m.index, `${key}: ${raw}  (Schriftgröße nicht in 11, 12, 13, 14, 16, 20, 28 px)`);
    } else if (key === "font" && /\d(?:px|rem|em|pt)\b/u.test(value)) {
      // `font` der Alert-Ebenen nennt nur eine Schriftfamilie; nur eine Kurzform mit Größe ist ein Stil.
      const size = fontShorthandSize(value);
      if (size !== undefined && !FONT_SIZES.has(size)) add(m.index, `${key}: ${raw}  (Schriftgröße ${size} nicht in 11, 12, 13, 14, 16, 20, 28 px)`);
    }
  }

  // Tailwind-Klassen, die an den Tokens vorbei Farbe, Radius oder Schriftgröße setzen.
  if (file.endsWith(".tsx")) {
    const classes: [RegExp, string][] = [
      [TW_PALETTE_RE, "Palettenfarbe"], [TW_ARBITRARY_RE, "beliebiger Wert"], [TW_ARBITRARY_COLOR_RE, "beliebige Farbe"],
      [TW_ROUNDED_RE, "Radius"], [TW_ROUNDED_BARE_RE, "Radius"], [TW_TEXT_SIZE_RE, "Schriftgröße"],
    ];
    for (const [re, label] of classes) for (const m of stripped.matchAll(re)) add(m.index, `${m[0]}  (Tailwind-Klasse, ${label} am Token-Satz vorbei)`);
  }
  return scan;
}

export function evaluate(files: SourceFile[], exceptions: Exceptions = { css: CSS_EXCEPTIONS, content: CONTENT_EXCEPTIONS }): string[] {
  const cssAllow = new Set(exceptions.css.map((e) => cssExceptionKey(e.file, e.selector, e.prop, e.value)));
  const contentAllow = new Set(exceptions.content.map((e) => contentKey(e.file, e.key, e.value.toLowerCase())));
  const messages: string[] = [];
  const scans = files.map((f) => ({ file: f.path, scan: /\.css$/u.test(f.path) ? scanCss(f.path, f.text, cssAllow) : scanSource(f.path, f.text, contentAllow) }));
  const allowedCounts = new Map<string, number>();
  const defined = new Set<string>();
  const themeBlocks: { file: string; prelude: string; line: number }[] = [];
  for (const { file, scan } of scans) {
    for (const hit of scan.hits) messages.push(finding(hit.file, hit.line, hit.what));
    for (const a of scan.allowed) allowedCounts.set(a.key, (allowedCounts.get(a.key) ?? 0) + 1);
    for (const b of scan.themeBlocks) {
      themeBlocks.push({ file, prelude: b.prelude, line: b.line });
      if (file === THEME_FILE) for (const n of b.names) if (n.startsWith("--color-")) defined.add(n);
    }
  }
  // Regel 1: genau ein @theme-Block, in app.css, mit static.
  if (themeBlocks.length !== 1) messages.push(`@theme-Blöcke: ${themeBlocks.length} statt genau einem (${themeBlocks.map((b) => `${b.file}:${b.line}`).join(", ") || "keiner"})`);
  for (const b of themeBlocks) {
    if (b.file !== THEME_FILE) messages.push(finding(b.file, b.line, `${b.prelude}  (der @theme-Block gehört in ${THEME_FILE})`));
    else if (!/^@theme\s+static$/u.test(b.prelude)) messages.push(finding(b.file, b.line, `${b.prelude}  (der @theme-Block braucht static)`));
  }
  // Regel 4: jedes benutzte --color-* ist definiert.
  for (const { file, scan } of scans) {
    for (const use of scan.colorUses) {
      if (!defined.has(use.name)) messages.push(finding(file, use.line, `${use.name}  (im @theme-Block nicht definiert)`));
    }
  }
  // Ausnahmen: genau so oft wie angegeben, auch bei zu wenigen Treffern.
  const expected = new Map<string, number>();
  for (const e of exceptions.css) expected.set(cssExceptionKey(e.file, e.selector, e.prop, e.value), e.count);
  for (const e of exceptions.content) expected.set(contentKey(e.file, e.key, e.value.toLowerCase()), e.count);
  for (const [key, count] of expected) {
    const actual = allowedCounts.get(key) ?? 0;
    if (actual !== count) messages.push(`Ausnahme ${key.replace(/\|/gu, " | ")}: ${actual} Treffer statt ${count}`);
  }
  return messages;
}

function readAll(dir: string): SourceFile[] {
  return (readdirSync(dir, { recursive: true, encoding: "utf8" }))
    .filter((name) => /\.(?:css|tsx?)$/u.test(name))
    .sort()
    .map((name) => ({ path: relative(dir, join(dir, name)).replace(/\\/gu, "/"), text: readFileSync(join(dir, name), "utf8") }));
}

// Regel 7: `colors` in den Kopfdaten von DESIGN.md und der @theme-Block haben dieselben Namen und Werte.
export function compareDesign(designText: string, themeCss: string): string[] {
  const head = /^---\n([\s\S]*?)\n---/u.exec(designText)?.[1] ?? "";
  const block = /^colors:\n((?: {2}[\w-]+: "[^"\n]*"\n?)+)/mu.exec(head)?.[1] ?? "";
  const design = new Map([...block.matchAll(/^ {2}([\w-]+): "([^"]*)"/gmu)].map((m) => [m[1]!, m[2]!.toLowerCase()]));
  const theme = new Map(
    [...(/@theme\s+static\s*\{([^}]*)\}/u.exec(themeCss)?.[1] ?? "").matchAll(/--color-([\w-]+)\s*:\s*([^;]+);/gu)].map((m) => [m[1]!, m[2]!.trim().toLowerCase()]),
  );
  const messages: string[] = [];
  for (const [name, value] of theme) {
    if (!design.has(name)) messages.push(`--color-${name}: fehlt in den Kopfdaten (colors) von DESIGN.md`);
    else if (design.get(name) !== value) messages.push(`--color-${name}: ${value} in app.css, ${design.get(name)} in DESIGN.md`);
  }
  for (const name of design.keys()) if (!theme.has(name)) messages.push(`colors.${name}: in DESIGN.md, aber nicht im @theme-Block`);
  if (design.size === 0) messages.push("DESIGN.md: keine Farben (colors) in den Kopfdaten gefunden");
  return messages;
}

describe("Design-Tokens im Dashboard", () => {
  it("hält Farben, Radien und Schriftgrößen im Token-Satz", () => {
    const files = readAll(ROOT);
    expect(files.length).toBeGreaterThan(40);
    expect(evaluate(files)).toEqual([]);
  });

  it("hält DESIGN.md und den @theme-Block deckungsgleich", () => {
    expect(compareDesign(readFileSync("DESIGN.md", "utf8"), readFileSync(join(ROOT, THEME_FILE), "utf8"))).toEqual([]);
  });
});

describe("Selbstprobe des Wächters", () => {
  const theme = "@theme static{--color-bg:#17181b;--color-amber:#e9a23b;--font-sans:Arial}";
  const css = (body: string, extra = theme) => evaluate([{ path: THEME_FILE, text: `${extra}\n${body}` }], { css: [], content: [] });
  const tsx = (body: string, path = "sections/X.tsx") => evaluate([{ path: THEME_FILE, text: theme }, { path, text: body }], { css: [], content: [] });

  it("nimmt einen sauberen Stand an", () => {
    expect(css(".a{color:var(--color-amber);border-radius:8px;font:14px/1.4 \"Fira Code\",monospace;background:transparent;border:1px solid currentColor}")).toEqual([]);
  });

  it("erkennt direkte Farben auch in Verläufen, Schatten, Rückfallwerten und benannt", () => {
    expect(css(".a{background:linear-gradient(#fff,var(--color-bg))}")).toHaveLength(1);
    expect(css(".a{box-shadow:0 0 4px rgb(0 0 0/40%)}")).toHaveLength(1);
    expect(css(".a{color:red}")).toHaveLength(1);
    expect(css(".a{color:var(--color-bg,#abc)}")).toHaveLength(1);
    expect(css(".a{--x:#12345678}")).toHaveLength(1);
    expect(css(".a{color:hsl(10 20% 30%)}")).toHaveLength(1);
  });

  it("lässt Kommentare, Zeichenketten, url() und ID-Selektoren in Ruhe", () => {
    expect(css("/* color:#fff */ #panel-alerts{content:\"#fff red\";background:url(#fff)}")).toEqual([]);
  });

  it("erkennt Verstöße in @media", () => {
    expect(css("@media (max-width:600px){.a{background:#fff}}")).toHaveLength(1);
  });

  it("erkennt --ui-* in CSS und TSX", () => {
    expect(css(".a{color:var(--ui-fg)}")).not.toEqual([]);
    expect(tsx("const c = \"var(--ui-ok)\";")).not.toEqual([]);
  });

  it("erkennt Radien außerhalb der Skala, auch einzelne Ecken und Teile", () => {
    expect(css(".a{border-radius:5px 0 0 5px}")).toHaveLength(1);
    expect(css(".a{border-top-left-radius:3px}")).toHaveLength(1);
    expect(css(".a{border-radius:0 8px 8px 0}")).toEqual([]);
  });

  it("erkennt Schriftgrößen außerhalb der Skala, auch in der Kurzform", () => {
    expect(css(".a{font:10px \"Commit Mono\",monospace}")).toHaveLength(1);
    expect(css(".a{font:italic 600 15px/1.2 Arial}")).toHaveLength(1);
    expect(css(".a{font-size:.9rem}")).toHaveLength(1);
    expect(css(".a{font-size:var(--x)}")).toHaveLength(1);
    expect(css(".a{font-size:inherit;font:inherit}")).toEqual([]);
  });

  it("verlangt genau einen @theme-Block mit static in app.css", () => {
    expect(evaluate([{ path: THEME_FILE, text: ".a{color:var(--color-bg)}" }], { css: [], content: [] }).length).toBeGreaterThan(0);
    expect(css("", "@theme{--color-bg:#000}")).not.toEqual([]);
    expect(css("", `${theme}\n${theme}`)).not.toEqual([]);
    expect(css("", "@theme static{--spacing-x:4px}")).not.toEqual([]);
    expect(evaluate([{ path: THEME_FILE, text: theme }, { path: "styles/legacy.css", text: "@theme static{--color-x:#000}" }], { css: [], content: [] })).not.toEqual([]);
  });

  it("meldet ein nicht definiertes --color-* in CSS und TSX", () => {
    expect(css(".a{color:var(--color-amber-typo)}")).toHaveLength(1);
    expect(tsx("const c = \"var(--color-nope)\";")).toHaveLength(1);
  });

  it("gleicht die Farben aus DESIGN.md mit dem @theme-Block ab", () => {
    const md = (colors: string) => `---\nname: X\ncolors:\n${colors}\ntypography:\n  body:\n---\n`;
    const same = md('  bg: "#17181B"\n  amber: "#e9a23b"');
    expect(compareDesign(same, theme)).toEqual([]);
    expect(compareDesign(md('  bg: "#17181b"\n  amber: "#e9a23c"'), theme)).toHaveLength(1);
    expect(compareDesign(md('  bg: "#17181b"'), theme)).toHaveLength(1);
    expect(compareDesign(md('  bg: "#17181b"\n  amber: "#e9a23b"\n  extra: "#000"'), theme)).toHaveLength(1);
    expect(compareDesign("kein Kopf", theme).length).toBeGreaterThan(0);
  });

  it("nennt Datei, Stelle, Eigenschaft und Wert", () => {
    expect(css("\n.a{border-radius:3px}")).toEqual([expect.stringMatching(/^styles\/app\.css:\d+ border-radius: 3px/u)]);
  });

  const ex = { css: [{ file: THEME_FILE, selector: ".swatch", prop: "border-radius", value: "2px", count: 1 }], content: [{ file: "sections/X.tsx", key: "color", value: "#fff", count: 1 }] };
  const withEx = (cssBody: string, tsxBody: string) => evaluate([{ path: THEME_FILE, text: `${theme}\n${cssBody}` }, { path: "sections/X.tsx", text: tsxBody }], ex);

  it("lässt eine Ausnahme genau einmal zu", () => {
    expect(withEx(".swatch{border-radius:2px}", "const a = { color: \"#fff\" };")).toEqual([]);
  });

  it("verweigert den Ausnahme-Selektor mit anderer Eigenschaft oder anderem Selektor", () => {
    expect(withEx(".swatch{border-radius:2px}.swatch{border-top-left-radius:2px}", "const a = { color: \"#fff\" };")).toHaveLength(1);
    expect(withEx(".swatch{border-radius:2px}.other{border-radius:2px}", "const a = { color: \"#fff\" };")).toHaveLength(1);
  });

  it("verweigert eine erlaubte Inhaltsfarbe unter anderem Schlüssel und eine einmal zu viel", () => {
    expect(withEx(".swatch{border-radius:2px}", "const a = { color: \"#fff\", background: \"#fff\" };")).toHaveLength(1);
    expect(withEx(".swatch{border-radius:2px}", "const a = { color: \"#fff\" }; const b = { color: \"#fff\" };")).not.toEqual([]);
  });

  it("meldet eine Ausnahme mit zu wenigen Treffern", () => {
    expect(withEx(".swatch{border-radius:4px}", "const a = { color: \"#fff\" };")).toHaveLength(1);
    expect(withEx(".swatch{border-radius:2px}", "const a = {};")).toHaveLength(1);
  });

  it("liest Farben in TS/TSX auch in maskierten SVG-Zeichenketten, aber nicht in Kommentaren", () => {
    expect(tsx("const s = \"<rect fill=\\\"#abc123\\\"/>\";")).toHaveLength(1);
    expect(tsx("// color: \"#fff\"\n/* fill=\"#fff\" */ const x = 1;")).toEqual([]);
    expect(tsx("const u = \"http://example.test\"; const c = { color: \"red\" };")).toHaveLength(1);
    expect(tsx("const m = { dataBg: \"black\", label: \"white\" };")).toEqual([]);
    expect(tsx("const href = \"#panel-alerts\";")).toEqual([]);
  });

  it("prüft Radien und Schriftgrößen in TSX nur als Literale", () => {
    expect(tsx("const s = { borderRadius: \"6px\", fontSize: 10 };")).toHaveLength(2);
    expect(tsx("type T = { fontSize: number; font: string }; const f = { font: \"Schibsted Grotesk\", fontSize: \"12px\" };")).toEqual([]);
  });

  it("erkennt Tailwind-Klassen am Token-Satz vorbei", () => {
    // Die Klassen entstehen erst zur Laufzeit: Tailwind liest den Quelltext und würde literale Klassen in die Auslieferung aufnehmen.
    const c = (...parts: string[]) => parts.join("-");
    expect(tsx(`const c = "${c("bg", "red", "500")}";`)).toHaveLength(1);
    expect(tsx(`const c = "${c("rounded", "md")}";`)).toHaveLength(1);
    expect(tsx(`const c = "${c("text", "[10px]")}";`)).toHaveLength(1);
    expect(tsx(`const c = "x ${c("bg", "[#fff]")} ${c("hover:text", "xs")}";`)).toHaveLength(3); // Hex, beliebiger Wert, Schriftgröße
    expect(tsx(`const c = <b className="x ${"rounded"}" />;`)).toHaveLength(1);
    expect(tsx("if (layer.shape === \"rounded\") layer.radius_pct = 8;")).toEqual([]);
    expect(tsx(`const c = "x ${c("bg", "amber")} ${c("text", "ink")}";`)).toEqual([]);
  });
});
