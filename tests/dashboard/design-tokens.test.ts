import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { describe, expect, it } from "vitest";

// Wächter für das Design-System der Oberfläche: ein Farbsatz im `@theme static`-Block von app.css,
// Radien und Schriftgrößen nur aus der Skala. Neue Dateien unter src/dashboard sind automatisch dabei.
// Geprüft werden Literale an ihrer Stelle, kein Datenfluss: Ein Wert, der erst über eine Variable in
// `fontSize` landet, fällt nicht auf.

const ROOT = "src/dashboard";
const THEME_FILE = "styles/app.css";

const RADII = new Set(["0", "0px", "4px", "8px", "12px", "var(--r-ctl)", "var(--r-panel)", "999px", "50%", "inherit", "unset"]);
const FONT_SIZES = new Set(["11px", "12px", "13px", "14px", "15px", "16px", "18px", "19px", "20px", "26px", "28px", "32px", "inherit", "unset"]);

// Datei, Selektor (leer in TS/TSX), Eigenschaft, Wert, Anzahl.
type Exception = readonly [file: string, selector: string, prop: string, value: string, count: number];

// Inhaltsfarben und Zierformen, die bleiben. Die feste Anzahl ist Absicht: Jede weitere Stelle soll
// hier bewusst eingetragen werden, und ein Eintrag ohne Treffer fällt auf.
const EXCEPTIONS: readonly Exception[] = [
  ["styles/app.css", ".scene-stage[data-bg=black]", "background", "#000", 1],
  ["styles/app.css", ".scene-stage[data-bg=white]", "background", "#fff", 1],
  ["styles/app.css", ".satz-swatch", "border-radius", "2px", 1],
  ["styles/editor.css", ".resize-handle", "border-radius", "1px", 1],
  ["styles/app.css", ".topfi-preview-avatar::after", "border-radius", "48% 48% 38% 38%", 1],
  ["styles/app.css", ".topfi-preview-subtitles", "font-size", "clamp(7px,8cqi,12px)", 1],
  ["editor/Inspector.tsx", "", "color", "#17181bf0", 1],
  ["editor/Inspector.tsx", "", "from", "#17181bf0", 2],
  ["editor/Inspector.tsx", "", "to", "#e9a23b", 2],
  ["editor/Inspector.tsx", "", "color", "#e9a23b", 4],
  ["editor/Inspector.tsx", "", "color", "#e9a23b66", 2],
  ["editor/Inspector.tsx", "", "color", "#17181b", 2],
  ["editor/Inspector.tsx", "", "color", "#17181bcc", 2],
  ["editor/Inspector.tsx", "", "color", "#17181bdc", 2],
  ["editor/Inspector.tsx", "", "", "#e9a23b", 1],
  ["editor/Inspector.tsx", "", "", "#ece9e2", 1],
  ["editor/AlertSettings.tsx", "", "color", "#ffffff", 1],
  ["editor/LayerList.tsx", "", "color", "#ffffff", 1],
  ["editor/LayerList.tsx", "", "color", "#e9a23b", 2],
  ["editor/LayerList.tsx", "", "color", "#17181bf0", 1],
  ["editor/SceneBackground.tsx", "", "background-color", "#000", 1],
  ["editor/SceneBackground.tsx", "", "background-color", "#fff", 1],
  ["editor/preview.ts", "", "fill", "rgb(52 57 64)", 1],
  ["editor/preview.ts", "", "fill", "#a6a39b", 2],
];

const NAMED_COLORS = "aliceblue antiquewhite aqua aquamarine azure beige bisque black blanchedalmond blue blueviolet brown burlywood cadetblue chartreuse chocolate coral cornflowerblue cornsilk crimson cyan darkblue darkcyan darkgoldenrod darkgray darkgreen darkgrey darkkhaki darkmagenta darkolivegreen darkorange darkorchid darkred darksalmon darkseagreen darkslateblue darkslategray darkslategrey darkturquoise darkviolet deeppink deepskyblue dimgray dimgrey dodgerblue firebrick floralwhite forestgreen fuchsia gainsboro ghostwhite gold goldenrod gray green greenyellow grey honeydew hotpink indianred indigo ivory khaki lavender lavenderblush lawngreen lemonchiffon lightblue lightcoral lightcyan lightgoldenrodyellow lightgray lightgreen lightgrey lightpink lightsalmon lightseagreen lightskyblue lightslategray lightslategrey lightsteelblue lightyellow lime limegreen linen magenta maroon mediumaquamarine mediumblue mediumorchid mediumpurple mediumseagreen mediumslateblue mediumspringgreen mediumturquoise mediumvioletred midnightblue mintcream mistyrose moccasin navajowhite navy oldlace olive olivedrab orange orangered orchid palegoldenrod palegreen paleturquoise palevioletred papayawhip peachpuff peru pink plum powderblue purple rebeccapurple red rosybrown royalblue saddlebrown salmon sandybrown seagreen seashell sienna silver skyblue slateblue slategray slategrey snow springgreen steelblue tan teal thistle tomato turquoise violet wheat white whitesmoke yellow yellowgreen";
const COLOR_RE = /(?<!&)#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\([^)]*\)?/gu;
const NAMED_RE = new RegExp(`(?<![\\w#-])(?:${NAMED_COLORS.replaceAll(" ", "|")})(?![\\w(-])`, "gu");
// Benannte Farben zählen nur hier, sonst träfe die Regel `animation: red` oder die Auswahlwerte "black" und "white".
const COLOR_PROP_RE = /^--|color|background|border|outline|shadow|fill|stroke|filter|mask|column-rule|text-decoration|text-emphasis/u;
const FONT_SIZE_TOKEN_RE = /^(?:[\d.]+(?:[a-z]+|%)|(?:var|calc|clamp|min|max)\(.*|(?:x{1,3}-)?(?:small|large)|medium|smaller|larger)$/u;
// Tailwind-Klassen für Farbe, Radius und Schriftgröße sind ganz verboten, das Dashboard nutzt keine
// (`placeholder-chips` ist eine eigene Klasse).
const CLASS_RE = /^(?:\S+:)?!?(?:bg|text|border|ring|fill|stroke|from|to|via|outline|shadow|drop-shadow|inset-ring|inset-shadow|decoration|accent|caret|divide|placeholder(?!-chips)|rounded)-[\w[(]\S*$/u;
const CLASS_PROPS = new Set(["class", "class-name", "@apply"]);

type Declaration = { selector: string; prop: string; value: string; line: number; classes: boolean };

const isTheme = (d: Declaration) => d.selector.startsWith("@theme");

// CSS in Deklarationen zerlegen. Kommentare, Zeichenketten und url() werden vorher ausgeblendet, Zeilen bleiben.
function readCss(text: string): { declarations: Declaration[]; themes: { prelude: string; line: number }[] } {
  const src = text.replace(/\/\*[\s\S]*?\*\/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|url\([^)]*\)/gu, (m) =>
    m.startsWith("/*") ? m.replace(/[^\n]/gu, " ") : m.replace(/[^\n"'()]/gu, "_"));
  const declarations: Declaration[] = [];
  const themes: { prelude: string; line: number }[] = [];
  const stack: string[] = [];
  for (const m of src.matchAll(/\s*([^{};]*)([{};])/gu)) {
    const line = src.slice(0, m.index + m[0].length - m[1]!.length - 1).split("\n").length;
    const head = m[1]!.replace(/\s+/gu, " ").trim();
    const [, prop, value] = /^(@apply|[\w-]+)\s*:?\s*(.*)$/u.exec(head) ?? [];
    if (m[2] === "{") {
      stack.push(head);
      if (head.startsWith("@theme")) themes.push({ prelude: head, line });
    } else if (prop) {
      declarations.push({ selector: stack.at(-1) ?? "", prop: prop.startsWith("--") ? prop : prop.toLowerCase(), value: value!.replace(/\s*!important/iu, ""), line, classes: prop === "@apply" });
    }
    if (m[2] === "}") stack.pop();
  }
  return { declarations, themes };
}

// TS/TSX: jedes Literal mit der Eigenschaft, unter der es steht (Objekt, JSX-Attribut, Zuweisung, setProperty).
function readSource(file: string, text: string): Declaration[] {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const out: Declaration[] = [];
  const literal = (node: ts.LiteralLikeNode, key: string) => {
    const add = (name: string, raw: string) => out.push({
      selector: "", prop: name.startsWith("--") ? name : name.replace(/[A-Z]/gu, (c) => `-${c.toLowerCase()}`),
      value: /^[\d.]*[1-9][\d.]*$/u.test(raw) ? `${raw}px` : raw.trim(), // Zahlen ohne Einheit sind Pixel
      line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, classes: true,
    });
    // Markup in Zeichenketten (SVG) bringt eigene Attribute mit.
    const rest = node.text.includes("<") ? node.text.replace(/([\w-]+)=["']([^"']*)["']/gu, (_, name: string, value: string) => (add(name, value), "")) : node.text;
    add(key, rest);
  };
  const visit = (node: ts.Node, key: string): void => {
    if (ts.isPropertyAssignment(node)) return visit(node.initializer, ts.isComputedPropertyName(node.name) ? "" : node.name.text);
    if (ts.isJsxAttribute(node)) return node.initializer && visit(node.initializer, node.name.getText());
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.EqualsToken) {
      const { left, right } = node;
      if (ts.isPropertyAccessExpression(left)) return visit(right, left.name.text);
      if (ts.isElementAccessExpression(left) && ts.isStringLiteralLike(left.argumentExpression)) return visit(right, left.argumentExpression.text);
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const [first, second] = node.arguments;
      const method = node.expression.name.text;
      if (/^(?:querySelector(?:All)?|closest|matches)$/u.test(method)) return visit(node.expression, "");
      if (method === "setProperty" && first && second && ts.isStringLiteralLike(first)) return visit(second, first.text);
    }
    if (ts.isConditionalExpression(node)) {
      visit(node.condition, "");
      visit(node.whenTrue, key);
      return visit(node.whenFalse, key);
    }
    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddleOrTemplateTail(node)) return literal(node, key);
    node.forEachChild((child) => visit(child, key));
  };
  visit(source, "");
  return out;
}

const splitTop = (value: string) => value.match(/(?:[^\s/()]|\((?:[^()]|\([^()]*\))*\))+/gu) ?? [];

function problems(d: Declaration, defined: ReadonlySet<string>, path: string): string[] {
  const out: string[] = [];
  const value = d.value.toLowerCase().replace(/url\([^)]*\)/gu, "");
  if (`${d.prop} ${d.value}`.includes("--ui-")) out.push("--ui-* ist abgeschafft");
  for (const [name] of d.value.matchAll(/--color-[\w-]*/gu)) if (!defined.has(name)) out.push(`${name} ist im @theme-Block nicht definiert`);
  if (isTheme(d)) return /^--(?:color|font)-/u.test(d.prop) ? out : [...out, "im @theme-Block stehen nur --color-* und --font-*"];
  // Schwebende Fenster stimmen vorhandene Töne um; neue Farben bringt das nicht ins Spiel.
  const retune = path === "styles/float.css" && /^var\(--color-[a-z-]+\)$/u.test(d.value);
  if (d.prop.startsWith("--color-") && !retune) out.push("--color-* nur im @theme-Block definieren");

  const colors = /^(?:href|hash)$/u.test(d.prop) ? [] : [...value.match(COLOR_RE) ?? [], ...(COLOR_PROP_RE.test(d.prop) && value.match(NAMED_RE)) || []];
  if (colors.length > 0) out.push(`direkte Farbe ${colors.join(", ")}, stattdessen ein --color-*-Token`);

  const radii = /^border-(?:[a-z]+-)*radius$/u.test(d.prop) ? splitTop(value).filter((part) => !RADII.has(part)) : [];
  if (radii.length > 0) out.push(`Radius ${radii.join(", ")} nicht in 0, 4px, 8px, 12px, 999px, 50%`);

  // Die Kurzform `font` zählt nur mit Größe, bei Alert-Ebenen nennt `font` bloß eine Schriftfamilie.
  const size = d.prop === "font-size" ? value : d.prop === "font" ? splitTop(value).find((part) => FONT_SIZE_TOKEN_RE.test(part)) : "";
  if (size && !FONT_SIZES.has(size)) out.push(`Schriftgröße ${size} nicht in der Skala aus DESIGN.md`);

  // Das bloße `rounded` ist auch ein Auswahlwert der Formebene, es zählt nur als Klasse.
  const classes = d.classes ? d.value.split(/\s+/u).filter((c) => CLASS_RE.test(c) || (CLASS_PROPS.has(d.prop) && /^(?:\S+:)?!?rounded!?$/u.test(c))) : [];
  if (classes.length > 0) out.push(`Tailwind-Klasse ${classes.join(", ")} am Token-Satz vorbei`);
  return out;
}

type SourceFile = { path: string; text: string };

function evaluate(files: SourceFile[], exceptions = EXCEPTIONS): string[] {
  const messages: string[] = [];
  const parsed = files.map(({ path, text }) => ({ path, ...(path.endsWith(".css") ? readCss(text) : { declarations: readSource(path, text), themes: [] }) }));
  const themes = parsed.flatMap(({ path, themes: found }) => found.map((t) => `${path}:${t.line} ${t.prelude}`));
  if (themes.length !== 1 || !/^styles\/app\.css:\d+ @theme static$/u.test(themes[0]!)) messages.push(`genau ein Block „@theme static“ in ${THEME_FILE} erwartet, gefunden: ${themes.join(", ") || "keiner"}`);
  const defined = new Set(parsed.flatMap((f) => f.declarations.filter(isTheme).map((d) => d.prop)));
  const open = new Map(exceptions.map(([file, selector, prop, value, count]) => [[file, selector, prop, value].join(" | "), count]));
  for (const { path, declarations } of parsed) {
    for (const d of declarations) {
      const found = problems(d, defined, path);
      if (found.length === 0) continue;
      const key = [path, d.selector, d.prop, d.value].join(" | ");
      if (open.has(key)) open.set(key, open.get(key)! - 1);
      else messages.push(`${path}:${d.line} ${d.prop}: ${d.value}  (${found.join("; ")})`);
    }
  }
  for (const [key, rest] of open) if (rest !== 0) messages.push(`Ausnahme ${key}: ${Math.abs(rest)} Treffer ${rest > 0 ? "zu wenig" : "zu viel"}`);
  return messages;
}

// `colors` in den Kopfdaten von DESIGN.md und der @theme-Block haben dieselben Namen und Werte.
function compareDesign(designText: string, themeCss: string): string[] {
  const head = /^---\n([\s\S]*?)\n---/u.exec(designText.replaceAll("\r\n", "\n"))?.[1] ?? "";
  const block = /^colors:\n((?: {2}.*\n?)+)/mu.exec(head)?.[1] ?? "";
  const design = [...block.matchAll(/^ {2}([\w-]+): "([^"]*)"/gmu)].map((m) => `${m[1]!}: ${m[2]!.toLowerCase()}`);
  const theme = readCss(themeCss).declarations.filter((d) => isTheme(d) && d.prop.startsWith("--color-")).map((d) => `${d.prop.slice(8)}: ${d.value.toLowerCase()}`);
  return [
    ...theme.filter((entry) => !design.includes(entry)).map((entry) => `${entry}  (in app.css, fehlt so in DESIGN.md)`),
    ...design.filter((entry) => !theme.includes(entry)).map((entry) => `${entry}  (in DESIGN.md, fehlt so in app.css)`),
  ];
}

describe("Design-Tokens im Dashboard", () => {
  it("hält Farben, Radien und Schriftgrößen im Token-Satz", () => {
    const paths = readdirSync(ROOT, { recursive: true, encoding: "utf8" }).filter((name) => /\.(?:css|tsx?)$/u.test(name)).sort();
    expect(paths.length).toBeGreaterThan(40);
    expect(evaluate(paths.map((name) => ({ path: name.replaceAll("\\", "/"), text: readFileSync(join(ROOT, name), "utf8") })))).toEqual([]);
  });

  it("hält DESIGN.md und den @theme-Block deckungsgleich", () => {
    expect(compareDesign(readFileSync("DESIGN.md", "utf8"), readFileSync(join(ROOT, THEME_FILE), "utf8"))).toEqual([]);
  });
});

describe("Selbstprobe des Wächters", () => {
  const theme = "@theme static{--color-bg:#17181b;--color-amber:#e9a23b;--font-sans:Arial}";
  const css = (body: string, head = theme) => evaluate([{ path: THEME_FILE, text: `${head}\n${body}` }], []);
  const tsx = (body: string, path = "sections/X.tsx") => evaluate([{ path: THEME_FILE, text: theme }, { path, text: body }], []);

  it.each([
    ["direkte Farbe", [
      ".a{background:linear-gradient(#fff,var(--color-bg))}", ".a{box-shadow:0 0 4px rgb(0 0 0/40%)}", ".a{color:RED}", ".a{color:var(--color-bg,#abc)}",
      ".a{--x:#1a2b3c4d}", ".a{color:hsl(10 20% 30%)}", "@media (max-width:600px){.a{background:#fff}}", ".a{border:1px solid red}",
    ]],
    ["Radius", [".a{border-radius:5px 0 0 5px}", ".a{border-top-left-radius:3px}", ".a{border-radius:calc(4px + 1px)}"]],
    ["Schriftgröße", [".a{font:10px \"Commit Mono\",monospace}", ".a{font:italic 600 17px/1.2 Arial}", ".a{font-size:.9rem}", ".a{font-size:var(--x)}"]],
    ["Tailwind-Klasse", [".a{@apply rounded}", ".a{@apply flex !rounded-md}", ".a{@apply bg-surface-2}"]],
    ["nicht definiert", [".a{color:var(--color-typo)}", ".a{color:var(--color-Amber)}", ".a{color:var(--color-amber_x)}"]],
    ["nur im @theme-Block", [".a{--color-bg:var(--color-amber)}", ":root{--color-neu:inherit}"]],
    ["abgeschafft", [".a{color:var(--ui-fg)}", ".a{--ui-x:0}"]],
  ])("CSS, schlägt an: %s", (message, bodies) => {
    for (const body of bodies) expect(css(body), body).toEqual([expect.stringContaining(message)]);
  });

  it.each([
    ["direkte Farbe", [
      "x={background:\"red\"}", "x={border:\"1px solid red\"}", "x={boxShadow:\"0 0 2px black\"}", "x={color: on ? \"red\" : \"var(--color-bg)\"}", "x={color: on ? \"var(--color-bg)\" : \"blue\"}",
      "x={border:`1px solid ${on ? \"red\" : c}`}", "const f = () => \"#8fa3ff\";", "el.style.color=\"red\"", "x=\"<rect fill=\\\"#abc123\\\"/>\"", "x=`<rect fill=\"red\"/>`", "x=<p style={{color:\"red\"}}/>",
    ]],
    ["Radius", ["x={borderRadius: r ? 6 : 8}", "x={borderRadius: r ? 8 : 6}", "x={\"borderRadius\":\"6px\"}", "x={borderTopLeftRadius:3}"]],
    ["Schriftgröße", [
      "x={fontSize: big ? 17 : 12}", "x=<text fontSize={17}/>", "x=<text fontSize=\"17\"/>", "el.style.fontSize=\"17px\"", "el.style[\"fontSize\"]=\"17px\"",
      "el.style.setProperty(\"font-size\",\"17px\")", "x={font:\"600 17px Arial\"}",
    ]],
    ["Tailwind-Klasse", [
      "x=\"bg-red-500\"", "x=\"flex !rounded-md\"", "x=\"border-t-red-500\"", "x=\"bg-(--x)\"", "x=\"bg-surface-2\"", "x=\"text-[10px]\"", "x=\"hover:text-xs\"", "x=`a ${on ? \"rounded-md\" : \"\"}`", "x=<b className=\"a rounded\"/>",
    ]],
    ["nicht definiert", ["x=\"var(--color-nope)\"", "x=\"var(--color-Amber)\"", "x=`var(--color-${name})`"]],
    ["nur im @theme-Block", ["x={\"--color-bg\":\"inherit\"}", "el.style.setProperty(\"--color-bg\",\"inherit\")"]],
    ["abgeschafft", ["x=\"var(--ui-ok)\""]],
  ])("TS und TSX, schlägt an: %s", (message, bodies) => {
    for (const body of bodies) expect(tsx(body), body).toEqual([expect.stringContaining(message)]);
    expect(tsx("export const x = \"bg-red-500\";", "editor/x.ts")).toHaveLength(1);
  });

  it("lässt in CSS Erlaubtes durch", () => {
    for (const body of [
      ".a{color:var(--color-amber);border-radius:0 8px 8px 0;font:14px/1.4 \"Fira Code\",monospace;background:transparent;border:1px solid currentColor}",
      ".a{border-radius:0px;font-size:unset;font:inherit}", ".a{border-radius:unset;animation:red 1s}",
      "/* color:#fff */ #panel-alerts{content:\"#fff red;\";background:url(#fff)}", ".a{transition:border-color 1s}",
    ]) expect(css(body), body).toEqual([]);
  });

  it("lässt in TS und TSX Erlaubtes durch", () => {
    for (const body of [
      "x=<a href=\"#fade\">Issue #101 &#8203;</a>", "x=<p title=\"&#8203;\"/>", "el.querySelector(\"#face\")", "x=<rect fill=\"url(#fade)\"/>", "// color: \"#fff\"\n/* fill=\"#fff\" */",
      "x={dataBg:\"black\",label:\"white\"}", "x={color: kind === \"red\" ? \"inherit\" : \"unset\"}", "type T = { fontSize: number; font: string }",
      "x={font:\"Schibsted Grotesk\",fontSize:\"12px\",borderRadius:0}", "if (layer.shape === \"rounded\") layer.radius_pct = 8;",
    ]) expect(tsx(body), body).toEqual([]);
  });

  it("verlangt genau einen @theme-Block mit static in app.css", () => {
    for (const head of ["", "@theme{--color-bg:#000}", `${theme}${theme}`, "@theme static{--spacing-x:4px}"]) expect(css("", head), head).toHaveLength(1);
    expect(evaluate([{ path: "styles/shell.css", text: theme }], [])).toHaveLength(1);
  });

  it("gleicht die Farben aus DESIGN.md mit dem @theme-Block ab, auch mit CRLF", () => {
    const md = (...colors: string[]) => ["---", "colors:", ...colors.map((c) => `  ${c}`), "typography:", "---", ""].join("\n");
    const same = md("bg: \"#17181B\"", "amber: \"#e9a23b\"");
    expect(compareDesign(same, theme)).toEqual([]);
    expect(compareDesign(same.replaceAll("\n", "\r\n"), theme)).toEqual([]);
    expect(compareDesign(md("bg: \"#17181b\""), theme)).toHaveLength(1);
    expect(compareDesign(md("bg: \"#17181b\"", "amber: \"#e9a23c\""), theme)).toHaveLength(2);
    expect(compareDesign("kein Kopf", theme)).toHaveLength(2);
  });

  it("lässt eine Ausnahme nur an ihrer Stelle und genau so oft wie angegeben zu", () => {
    const run = (cssBody: string, tsxBody: string) => evaluate([{ path: THEME_FILE, text: `${theme}${cssBody}` }, { path: "sections/X.tsx", text: tsxBody }], [
      [THEME_FILE, ".swatch", "border-radius", "2px", 1], ["sections/X.tsx", "", "color", "#fff", 1],
    ]);
    const swatch = ".swatch{border-radius:2px}";
    const white = "x={color:\"#fff\"};";
    expect(run(swatch, white)).toEqual([]);
    expect(run(`${swatch}.swatch{border-top-left-radius:2px}`, white)).toHaveLength(1);
    expect(run(`${swatch}.other{border-radius:2px}`, white)).toHaveLength(1);
    expect(run(swatch, "x={color:\"#fff\",background:\"#fff\"}")).toHaveLength(1);
    expect(run(swatch, white + white)).toEqual([expect.stringContaining("1 Treffer zu viel")]);
    expect(run(swatch, "")).toEqual([expect.stringContaining("1 Treffer zu wenig")]);
  });

  it("nennt Datei, Zeile, Eigenschaft und Wert", () => {
    expect(css("\n.a{\n  border-radius:3px}")).toEqual([expect.stringMatching(/^styles\/app\.css:4 border-radius: 3px/u)]);
    expect(tsx("\nx={fontSize:17}")).toEqual([expect.stringMatching(/^sections\/X\.tsx:2 font-size: 17px/u)]);
  });
});
