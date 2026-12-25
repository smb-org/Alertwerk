/* Ort „Regeln“: Linienplan, Linienansicht, Werkbank. Schnittstelle: window.SW. */
(() => {
  'use strict';
  const SW = window.SW;
  const h = SW.h;
  const NS = 'http://www.w3.org/2000/svg';
  const narrow = matchMedia('(max-width: 899px)');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  const s = (tag, attrs = {}, ...kids) => {
    const el = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== false && v != null) el.setAttribute(k, v);
    el.append(...kids.flat().filter((k) => k != null && k !== false));
    return el;
  };
  const icon = (name, size, x, y) => {
    const el = SW.icon(name, size);
    if (x != null) { el.setAttribute('x', x); el.setAttribute('y', y); }
    return el;
  };

  /* ---------- Daten ---------- */
  const rulesOf = (ev) => {
    const list = SW.state.rules.filter((r) => r.ev === ev);
    return [...list.filter((r) => !pinned(r)), ...list.filter((r) => r.legacy && !r.fixed), ...list.filter((r) => r.fixed)];
  };
  const pinned = (r) => !!(r.fixed || r.legacy);
  const movableOf = (ev) => rulesOf(ev).filter((r) => !pinned(r));
  const LOCK = {
    fixed: '„Sonst“ ist immer an, steht fest ganz unten und lässt sich nicht löschen',
    legacy: 'Aus der Umstellung: bleibt unter den eigenen Weichen und lässt sich nicht verschieben',
    busy: 'Gesperrt, solange das Signal fährt',
  };
  const busy = () => !!run && !run.done;
  const same = (a, b) => String(a) === String(b);
  const idOf = (x) => (x && typeof x === 'object' ? x.id : x);
  const alertOf = (id) => SW.state.alerts.find((a) => same(a.id, id));
  let lastId = 0;
  const nextId = () => {
    const ids = SW.state.rules.map((r) => r.id);
    if (ids.every((i) => typeof i === 'number')) return (lastId = Math.max(lastId, ...ids) + 1);
    let n = Math.max(ids.length, lastId) + 1;
    while (ids.some((i) => same(i, 'r' + n))) n++;
    lastId = n;
    return 'r' + n;
  };
  const outName = (o) => (!o || o.kind === 'none' ? 'Nichts' : o.kind === 'topfi' ? 'Topfi' : alertOf(o.alert)?.name || (o.alert ? `Unbekannter Alert (${o.alert})` : 'Alert fehlt'));
  const percent = (rule) => {
    const sum = rule.outs.reduce((n, o) => n + (o.share || 0), 0) || 1;
    return rule.outs.map((o) => Math.round(((o.share || 0) / sum) * 100));
  };
  // Ohne Alert steht am Abzweig, was stattdessen passiert; „Nichts“ nur, wenn wirklich nichts passiert.
  // Wie heute: ohne Name, mit Anteilen ungleich 100, ohne Aktion oder mit fehlender Liste wird nicht gespeichert.
  const counterGone = (key) => SW.counterDeleted?.(slug(key)) && !SW.state.counters.some((c) => slug(c.key || c.name) === slug(key));
  const counterLabel = (key) => (counterGone(key) ? `${key} (gelöscht)` : SW.state.counters.find((c) => (c.key || c.name) === key)?.name || key);
  // Wie counter_deleted auf dem Server: die Weiche ist ungültig, bis ein anderer Zähler gewählt ist.
  const stale = (r) => {
    const x = [...(r.extras || []), ...r.outs.flatMap((o) => o.extras || [])].find((e) => e.kind === 'counter' && e.counter && counterGone(e.counter));
    return x ? `Zähler „${x.counter}“ wurde gelöscht. Wähle einen anderen.` : '';
  };
  const problem = (r) => {
    if (!SW.isSaved('rules', r.id) && stale(r)) return stale(r);
    if (!r.fixed && !String(r.name || '').trim()) return 'Gib der Regel einen Namen.';
    if (r.outs.length && r.outs.reduce((n, o) => n + (o.share || 0), 0) !== 100) return 'Die Anteile müssen zusammen 100 % ergeben.';
    if (!r.outs.length && !(r.extras || []).length) return 'Füge mindestens eine Aktion hinzu.';
    if (r.conds.some((c) => c.op === 'between' && fieldDef(r.ev, c.field)?.type === 'int' && +c.value?.[0] > +c.value?.[1])) return 'Mindestens darf nicht über Höchstens liegen.';
    if (r.conds.some((c) => /in_list$/.test(c.op) && !listOf(c.value?.list_id))) return 'Wähle für die Bedingung eine vorhandene Liste.';
    // Der Server prüft beim Schreiben (src/rules.ts, src/index.ts): nur ungespeicherte Stände sperren.
    if (r.ev === 'chat' && !SW.isSaved('rules', r.id)) {
      if ((r.pause || 0) < 5) return 'Chatregeln brauchen mindestens 5 Sekunden Pause.';
      const writes = [...(r.extras || []), ...r.outs.flatMap((o) => o.extras || [])].some((x) => x.kind === 'chat');
      if (writes && r.on !== false && SW.state.chatSlot === 'full') return 'Kein Chat-Platz frei: ausschalten oder die Chat-Antwort entfernen.';
    }
    return '';
  };
  // gift-rules-ui.ts isPersonalRule: nur auf den Linien Sub und Geschenk
  const personal = (r) => !r.fixed && (r.ev === 'sub' || r.ev === 'gift') && r.conds.some((c) => /^twitch\.user_(id|login|name)$/.test(c.field) && ['eq', 'in', 'in_list'].includes(c.op));
  const actionName = (x) => {
    if (x.kind === 'counter') return /\+\s*\d+$/.test(x.text || '') ? x.text : `${x.counter} ${x.delta === '{amount}' ? '+ Menge' : `${x.delta > 0 ? '+' : ''}${x.delta}`}`;
    if (x.kind === 'ignore') return x.count_as ? `${x.count_as} +1` : '';
    return { chat: 'Chatnachricht', obs: 'OBS-Szene', webhook: 'Webhook' }[x.kind] || x.kind;
  };
  const actions = (rule) => [...(rule.extras || []), ...rule.outs.flatMap((o) => o.extras || [])].filter(actionName);
  const actsOnly = (rule) => (rule.outs.every((o) => o.kind === 'none') && actions(rule).length ? actions(rule) : null);
  const destName = (rule) => {
    const acts = actsOnly(rule);
    if (acts) return `${actionName(acts[0])}${acts.length > 1 ? `, +${acts.length - 1}` : ''}`;
    if (!rule.outs.length) return 'Nichts';
    if (rule.outs.length === 1) return outName(rule.outs[0]);
    return `${outName(rule.outs[0])} ${percent(rule)[0]} %, +${rule.outs.length - 1}`;
  };

  const UNIT = { Follower: ['Follower', 'Followern'], Zuschauer: ['Zuschauer', 'Zuschauern'], Monate: ['Monat', 'Monaten'], Subs: ['Sub', 'Subs'], Bits: ['Bit', 'Bits'], Punkte: ['Punkt', 'Punkten'], Stufe: ['Stufe', 'Stufe'] };
  const DAY = [[1, 'Mo'], [2, 'Di'], [3, 'Mi'], [4, 'Do'], [5, 'Fr'], [6, 'Sa'], [7, 'So']];
  const ALL_DAYS = DAY.map((d) => d[0]);
  const daysText = (days = []) => (days.length === 7 ? 'jeden Tag' : DAY.filter(([d]) => days.includes(d)).map(([, n]) => n).join(', ') || 'an keinem Tag');
  const listOf = (id) => SW.state.lists.find((l) => same(l.id, id));
  const fieldDef = (ev, field) => SW.FIELDS[ev]?.find((f) => f.field === field);
  const isAmount = (ev, c) => c.field === SW.AMOUNT_FIELD[ev];
  const isUser = (def) => def?.type === 'id' || /user_(name|login)$/.test(def?.field || '');
  const valueLabel = (def, x) => def?.values?.find((o) => o.value === x)?.label ?? (typeof x === 'number' ? SW.num(x) : String(x));
  const shortList = (arr, join) => `${arr.slice(0, 2).join(join)}${arr.length > 2 ? ` +${arr.length - 2}` : ''}`;
  // Was das Dashboard nicht anbietet (verstecktes Feld, fremder Operator), bleibt stehen und ist nur lesbar.
  const readOnly = (ev, c) => { const d = fieldDef(ev, c.field); return !d || d.hidden || !d.ops.includes(c.op); };
  // Die Follow-Welle zählt nur die Follows ohne eigenen Alert: „weitere“
  const wavePhrase = (op, v) => {
    const x = [].concat(v);
    const n = SW.num(Number(x[0]));
    const [dat, akk] = Number(x[0]) === 1 ? ['weiterem Follow', 'weiterer Follow'] : ['weiteren Follows', 'weitere Follows'];
    const word = { gte: `ab ${n} ${dat}`, lte: `bis ${n} ${akk}`, gt: `mehr als ${n} ${akk}`, lt: `weniger als ${n} ${akk}`, eq: `genau ${n} ${akk}`, neq: `nicht ${n} ${akk}`,
      between: `${n} bis ${SW.num(Number(x[1]))} weitere Follows` }[op] || `${x.map((y) => SW.num(Number(y))).join(' oder ')} weitere Follows`;
    return `${word} in der Welle`;
  };
  const amountPhrase = (ev, op, v) => {
    if (ev === 'wave') return wavePhrase(op, v);
    const unit = SW.EV[ev].unit || '';
    if (op === 'between') return `${SW.num(v[0])} bis ${SW.num(v[1])} ${unit}`;
    const word = op === 'lte' ? 'bis' : 'ab';
    if (unit === 'Stufe') return `${word} Stufe ${SW.num(Number(v))}`;
    const [one, many] = UNIT[unit] || [unit, unit];
    return `${word} ${SW.num(Number(v))} ${Number(v) === 1 ? one : many}`;
  };
  const condText = (ev, c) => {
    const def = fieldDef(ev, c.field);
    const label = def?.label || c.field;
    const v = c.value;
    const op = SW.OPS[c.op] || c.op;
    if (ev === 'wave' && isAmount(ev, c)) return wavePhrase(c.op, v);
    if (isAmount(ev, c) && ['gte', 'lte', 'between'].includes(c.op)) return amountPhrase(ev, c.op, v);
    if (c.field === 'ctx.message' && c.op === 'contains') return `mit „${v || '…'}“ im Text`;
    if (c.field === 'ctx.local_time' && v?.from) return `von ${v.from} bis ${v.to}, ${daysText(v.days)}`;
    if (c.field === 'ctx.combo' && v?.n) return `${v.n} mal in ${v.minutes} ${v.minutes === 1 ? 'Minute' : 'Minuten'}${v.scope === 'same_user' ? ' je Zuschauer' : ''}`;
    if (c.op === 'in_list' || c.op === 'not_in_list') return `${isUser(def) ? '' : `${label} `}steht ${c.op === 'not_in_list' ? 'nicht ' : ''}auf der Liste ${listOf(v?.list_id)?.name || '(gelöscht)'}`;
    if (isUser(def) && ['eq', 'in', 'neq', 'nin'].includes(c.op) && !/broadcaster \(konstant\)/i.test(def.group)) {
      const names = [].concat(v).filter(Boolean);
      return `${c.op === 'neq' || c.op === 'nin' ? 'nicht ' : ''}von ${names.length ? shortList(names, ' oder ') : '… (noch niemand)'}`;
    }
    if (def?.type === 'bool') return v ? label : `${label}: Nein`;
    if (def?.type === 'time') return `${label} ${op} ${[].concat(v).map((x) => String(x).slice(0, 16).replace('T', ' ')).join(' und ')}`;
    if (c.op === 'between') return `${label} zwischen ${valueLabel(def, v?.[0])} und ${valueLabel(def, v?.[1])}`;
    if (Array.isArray(v)) return `${label} ${op} ${v.length ? shortList(v.map((x) => valueLabel(def, x)), ', ') : '…'}`;
    if (v && typeof v === 'object') return `${label} ${op} ${JSON.stringify(v)}`;
    return `${label} ${op} ${v === '' || v == null ? '…' : valueLabel(def, v)}`;
  };
  // ab und bis auf den Hauptwert lesen sich zusammen als „10 bis 50“
  const condParts = (rule) => {
    const find = (op) => rule.conds.find((c) => isAmount(rule.ev, c) && c.op === op);
    const min = find('gte');
    const max = find('lte');
    return rule.conds.filter((c) => !(min && c === max)).map((c) => [c, c === min && max ? amountPhrase(rule.ev, 'between', [min.value, max.value]) : condText(rule.ev, c)]);
  };
  const condsText = (rule) => (rule.fixed ? 'Alles, was vorher nicht passt' : rule.conds.length ? condParts(rule).map((c) => c[1]).join(' und ') : 'Ohne Bedingung: passt immer');
  // In Übersichten: die ersten zwei, dann „+3“ (alles steht im Tooltip)
  const condsShort = (rule) => {
    const parts = condParts(rule);
    return parts.length > 2 ? `${parts[0][1]} und ${parts[1][1]} +${parts.length - 2}` : condsText(rule);
  };
  const TEST_FAMILY = { key: 'test', label: 'Test', kinds: ['test'] };
  const families = () => (SW.state.channels.find((c) => c.id === SW.state.channel)?.role === 'admin' ? [...SW.FAMILIES, TEST_FAMILY] : SW.FAMILIES);
  const familyOf = (ev) => families().find((f) => f.kinds.includes(ev));
  // Alle Alerts der Regel wurden gelöscht: sie bleibt an, spielt aber nichts.
  const silent = (rule) => rule.outs.every((o) => o.kind === 'alert' && !alertOf(o.alert));
  const SLOT = { pending: 'Noch nicht aktiv: Chat-Platz wird bestätigt', off: 'Ausgeschaltet: kein Chat-Platz' };
  const slotNote = (rule) => (rule.ev === 'chat' ? SLOT[rule.slot || SW.state.chatSlot] || '' : '');

  const EXTRA = {
    counter: { icon: 'counter', label: 'Zähler erhöhen' },
    chat: { icon: 'chat', label: 'Im Chat antworten' },
    obs: { icon: 'obs', label: 'OBS-Szene wechseln' },
    webhook: { icon: 'webhook', label: 'An Discord senden' },
    ignore: { icon: 'none', label: 'Ignorieren' },
  };
  const AMOUNT_DELTA = ['cheer', 'bits', 'gift', 'raid'];
  const TOPFI_EVENTS = ['sub', 'gift', 'cheer'];
  const MAX = { outs: 8, extras: 8, rules: 100 };
  const SERVER_OUTS = 10; // bestehende Regeln dürfen so viele haben; neue anlegen endet bei MAX.outs
  const maxConds = (ev) => (ev === 'sub' ? 13 : 12);
  const slug = (t) => t.toLowerCase().replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32) || 'zaehler';
  // Ältere Einträge tragen nur ihren Text; daraus entstehen die Einstellungen, ohne etwas zu verlieren.
  const settings = (x) => {
    if (x.kind === 'counter' && x.counter == null) Object.assign(x, { counter: slug(x.text.replace(/\s*(Zähler)?\s*\+\d+$/, '')), delta: Number(/\+(\d+)$/.exec(x.text)?.[1] || 1) });
    if (x.kind === 'obs' && x.scene == null) x.scene = /„([^“]+)“/.exec(x.text)?.[1] || x.text;
    if (x.kind === 'webhook' && x.target == null) Object.assign(x, { target: webhookTargets()[0], message: x.text });
    if (x.kind === 'ignore' && x.count_as === undefined) x.count_as = null;
    return x;
  };
  const summary = (x) => (x.kind === 'chat' ? x.text : x.kind === 'counter' ? `${x.counter} ${x.delta === '{amount}' ? '+ Menge' : `${x.delta > 0 ? '+' : ''}${x.delta}`}`
    : x.kind === 'obs' ? `Szene „${x.scene}“` : x.kind === 'webhook' ? `${x.target}: ${x.message || ''}` : x.count_as ? `zählt in ${x.count_as}` : 'ohne Zählen');
  const webhookTargets = () => (SW.state.webhooks ? SW.state.webhooks.map((w) => w.name || w) : SW.demo === 'empty' ? [] : ['Ankündigungen', 'Hype-Kanal']);
  const counterNames = () => SW.state.counters.map((c) => c.key || c.name);
  const scenes = () => [...new Set(SW.state.rules.flatMap((r) => [...r.extras, ...r.outs.flatMap((o) => o.extras || [])]).filter((x) => x.kind === 'obs').map((x) => settings(x).scene))];
  const duration = (p) => (p % 86400 === 0 ? `${p / 86400} Tag${p > 86400 ? 'e' : ''}` : p % 3600 === 0 ? `${p / 3600} Std` : p % 60 === 0 ? `${p / 60} Min` : `${p} Sek`);
  const pauseText = (p, scope) => (!p ? 'ohne Pause' : p === 86400 ? `höchstens 1× pro Tag ${scope === 'user' ? 'je Zuschauer' : 'für alle'}` : `${duration(p)} Pause ${scope === 'user' ? 'je Zuschauer' : 'für alle'}`);

  /* ---------- Zustand der Ansicht (überlebt Neuzeichnen) ---------- */
  let run = null; // letzter Testlauf: { ev, trace, rule, out, values, done, step }
  let runToken = 0;
  const values = {}; // Testwerte je Ereignis
  let wantFocus = null;
  let closePop = null;
  let redraw = () => {};
  const openFamilies = new Set();
  let query = ''; // Suche im Linienplan
  let lineQuery = '';
  let moreOpen = false;
  let force = '';
  let runActions = false;
  let lineMin = 0; // Höhe der Linie vor der Suche
  let outSel = 0; // Ausgang, den die Werkbank als Vorschau zeigt
  const drafts = {}; // Regel-ID -> Werte aus „Regel daraus anlegen“

  // Vorschaubilder entstehen erst, wenn sie sichtbar werden.
  const seen = new IntersectionObserver((entries) => {
    for (const e of entries) if (e.isIntersecting) { seen.unobserve(e.target); e.target.make(); }
  }, { rootMargin: '200px' });
  const lazyThumb = (out, ev) => {
    const el = h('span', { class: 'rl-thumb', 'aria-hidden': 'true' });
    el.make = () => el.replaceChildren(...thumb(out, ev).childNodes);
    seen.observe(el);
    return el;
  };
  // Änderungsverlauf: Löschen mit „Rückgängig“, sonst nur vermerken
  const ruleSentence = (rule) => `${condsText(rule)}, dann ${destName(rule)}`;
  const entryFor = (action, rule, fields = [], name = rule.name) => ({ action, items: [{ kind: 'rule', name, ev: rule.ev, fields }] });
  const record = (action, rule, label, before, after, undo) => SW.record?.(entryFor(action, rule, [{ label, before, after }]), undo);
  // Rückwege suchen die Regel nach ID: nach Speichern oder Verwerfen ist es ein anderes Objekt. false = nicht mehr anwendbar.
  const onRule = (id, fn) => () => {
    const live = SW.state.rules.find((r) => r.id === id);
    if (!live || fn(live) === false) return false; // core.js meldet den wirkungslosen Rückweg
    changed();
    return true;
  };
  const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const removed = (text, entry, undo) => (SW.removed ? SW.removed(text, entry, undo) : SW.toast(text, { icon: 'trash', action: 'Rückgängig', onAction: undo }));

  const changed = () => { run = null; runToken++; SW.changed('rules'); };
  const stageValues = (ev) => {
    const v = values[ev] || defaults(ev);
    return { user: v.user, name: v.user, amount: v.amount, text: v.text, message: v.text };
  };
  const defaults = (ev) => {
    const sample = SW.EV[ev].sample;
    const o = sample && typeof sample === 'object' ? sample : {};
    const last = SW.state.events.find((e) => e.ev === ev) || {};
    return {
      user: o.user ?? o.name ?? last.user ?? 'PixelPia',
      amount: o.amount ?? (typeof sample === 'number' ? sample : last.amount ?? 25),
      text: o.text ?? o.message ?? last.text ?? '',
    };
  };

  const thumb = (out, ev, play) => {
    if (out && out.kind === 'alert' && alertOf(out.alert)) {
      const rule = SW.state.rules.find((r) => r.outs.includes(out));
      const el = SW.stage(out.alert, { values: { ...stageValues(ev), ev: SW.placeholderEvent(ev, rule?.conds) }, rule: rule?.id, play, loop: false });
      // Vorschaubild ist Dekoration: der Name steht daneben.
      return h('span', { class: 'rl-thumb', 'aria-hidden': 'true' }, el);
    }
    const name = !out || out.kind === 'none' ? 'none' : out.kind === 'topfi' ? 'topfi' : 'warning';
    return h('span', { class: 'rl-thumb rl-thumb-icon', 'aria-hidden': 'true' }, icon(name, 28));
  };

  const badge = (ev, size = 20) => h('span', { class: 'badge-ev rl-badge', dataset: { ev } }, icon(SW.EV[ev].icon || ev, size));

  /* ---------- Linienplan ---------- */
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const href = (ev, rule) => `#rules?ev=${encodeURIComponent(ev)}${rule != null ? `&rule=${encodeURIComponent(rule)}` : ''}`;

  const ctx = document.createElement('canvas').getContext('2d');
  const fit = (text, max, weight, size) => {
    ctx.font = `${weight} ${size}px "Schibsted Grotesk", system-ui, sans-serif`;
    if (ctx.measureText(text).width <= max) return text;
    let t = text;
    while (t.length > 1 && ctx.measureText(t + '…').width > max) t = t.slice(0, -1);
    return t.trimEnd() + '…';
  };

  const matches = (rule) => !query || `${rule.fixed ? 'Sonst' : rule.name} ${condsText(rule)} ${destName(rule)} ${rule.outs.flatMap((o) => [o, ...(o.fallback ? [{ kind: 'alert', alert: o.fallback }] : [])]).map(outName).join(' ')} ${SW.EV[rule.ev].label}`.toLowerCase().includes(query);
  const isOpen = (f) => openFamilies.has(f.key) || (query && f.kinds.slice(1).some((k) => rulesOf(k).some(matches)));
  const toggleFamily = (key) => {
    if (openFamilies.has(key)) openFamilies.delete(key); else openFamilies.add(key);
    redraw();
    document.querySelector(`[data-k="fam-${key}"]`)?.focus();
  };

  // Zielgröße 1519 x 739: alle Familien ohne Rollen, darum 53 px je Linie
  function mapSvg(width, height) {
    const wide = width > 1400; // breite Fläche: mehr Platz je Bedingung und höhere Linien
    const TOP = 27, LEFT = 236, END = 164, MINCOL = wide ? 220 : 190;
    const W = Math.max(width, LEFT + END + 2 * MINCOL + 40);
    const x0 = LEFT + 24;
    const xEnd = W - END;
    const most = Math.max(1, ...Object.keys(SW.EV).map((ev) => rulesOf(ev).filter((r) => !r.fixed).length));
    const stations = Math.min(most, Math.max(2, Math.floor((xEnd - x0) / MINCOL)));
    const col = (xEnd - x0) / stations;
    const lanes = families().reduce((n, f) => n + (isOpen(f) ? f.kinds.length : 1), 0);
    const LANE = Math.min(wide ? 96 : 72, Math.max(54, Math.floor((height - TOP - 28) / Math.max(1, lanes - 1)))); // 54 ist das Mindestmaß
    const H = TOP + (lanes - 1) * LANE + 28;
    const svg = s('svg', { class: 'rl-map', width: W, height: H, viewBox: `0 0 ${W} ${H}`, role: 'group', 'aria-label': 'Linienplan aller Ereignisse' });
    svg.append(s('rect', { class: 'rl-hub', x: 8, y: TOP - 22, width: 40, height: (lanes - 1) * LANE + 44, rx: 12 }));

    let lane = 0;
    families().forEach((family) => {
      const open = isOpen(family);
      const first = TOP + lane * LANE;
      (open ? family.kinds : family.kinds.slice(0, 1)).forEach((ev, k) => {
        const y = TOP + lane++ * LANE;
        const meta = SW.EV[ev];
        const list = rulesOf(ev);
        const rules = list.filter((r) => !r.fixed);
        const rest = list.find((r) => r.fixed);
        const g = s('g', { class: 'rl-line', 'data-ev': ev });
        g.append(s('rect', { class: 'rl-hit', x: 0, y: y - 27, width: W, height: LANE - 2, rx: 12 }));
        // Weitere Gleise zweigen am Abfahrtsbahnhof ab
        g.append(s('path', { class: 'rl-track', d: k ? `M28 ${first}V${y - 12}Q28 ${y} 42 ${y}H${xEnd}` : `M28 ${y}H${xEnd}` }));
        const toggles = !k && family.kinds.length > 1;
        g.append(s('a', { href: href(ev), class: 'rl-depart', 'aria-label': `${meta.label}: Linie öffnen, ${count(rules.length, 'Weiche', 'Weichen')}` },
          s('rect', { class: 'rl-focus', x: k ? 46 : 6, y: y - 24, width: (toggles ? 140 : LEFT - 14) - (k ? 40 : 0), height: k ? 30 : 42, rx: 8 }),
          k ? null : s('circle', { class: 'rl-disc', cx: 28, cy: y, r: 16 }),
          k ? null : icon(meta.icon || ev, 18, 19, y - 9),
          s('text', { class: 'rl-ev-name', x: 54, y: y - 12 }, fit(k ? meta.label : family.label, toggles ? 90 : LEFT - 70, 700, 15))));
        if (toggles) {
          const FOLDED = { wave: 'Welle', cheer: 'Cheer', shoutoutin: 'Erhalten' };
          const text = open ? 'Zu' : family.kinds.length > 2 ? `+${family.kinds.length - 1} Arten` : `+ ${FOLDED[family.kinds[1]] || SW.EV[family.kinds[1]].label}`;
          const others = family.kinds.slice(1).map((other) => SW.EV[other].label).join(' und ');
          const toggle = s('g', { class: 'rl-toggle', role: 'button', tabindex: 0, 'data-k': `fam-${family.key}`, 'aria-expanded': String(!!open), 'aria-label': `${family.label}: ${open ? `${others} einklappen` : `${others} als eigene Linie zeigen`}` },
            s('rect', { x: 148, y: y - 27, width: 76, height: 24, rx: 8 }), s('text', { x: 186, y: y - 10, 'text-anchor': 'middle' }, text));
          toggle.addEventListener('click', () => toggleFamily(family.key));
          toggle.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleFamily(family.key); } });
          g.append(toggle);
        }

        const station = (rule, x, terminus, until) => {
          const off = rule.on === false;
          const mute = silent(rule);
          const note = mute ? 'Spielt nichts' : slotNote(rule);
          const max = (terminus ? END : until - x) - 30;
          const acts = actsOnly(rule);
          const out = acts ? { kind: EXTRA[acts[0].kind]?.icon || 'bolt' } : rule.outs[0];
          const title = terminus ? 'Sonst' : rule.name;
          const dest = note || (off ? `aus, sonst ${destName(rule)}` : destName(rule));
          const a = s('a', {
            href: href(ev, rule.id), class: `rl-stop${off ? ' rl-off' : ''}${note ? ' rl-warned' : ''}${matches(rule) ? (query ? ' rl-found' : '') : ' rl-unfound'}`,
            'aria-label': `${meta.label}, ${title}${off ? ', aus' : ''}: ${condsText(rule)}, ${note || `Ziel ${destName(rule)}`}${mute ? ', Alert wählen' : ''}`,
          });
          a.append(s('title', {}, `${title}: ${condsText(rule)}${note ? `. ${note}` : ''}`));
          a.append(s('rect', { class: 'rl-focus', x: x - 15, y: y - 26, width: max + 24, height: 50, rx: 8 }));
          a.append(s('path', { class: 'rl-branch', d: `M${x} ${y}L${x + 11} ${y + 11}Q${x + 16} ${y + 16} ${x + 24} ${y + 16}H${x + 30}` }));
          const kind = note ? 'warning' : !out || out.kind === 'none' ? 'none' : out.kind;
          if (kind === 'none') a.append(s('path', { class: 'rl-buffer', d: `M${x + 32} ${y + 10}v12` }));
          else {
            a.append(s('rect', { class: 'rl-mark', x: x + 30, y: y + 9, width: 20, height: 14, rx: 4 }));
            a.append(icon(kind === 'alert' ? 'play' : kind, 10, x + 35, y + 11));
          }
          a.append(s('text', { class: 'rl-dest', x: x + (kind === 'none' ? 40 : 56), y: y + 21 }, fit(dest, max - 40, 400, 13)));
          if (terminus) a.append(s('rect', { class: 'rl-terminus', x: x - 7, y: y - 12, width: 14, height: 24, rx: 7 }));
          else a.append(s('circle', { class: 'rl-ring', cx: x, cy: y, r: 8.5 }));
          const name = fit(title, max + 16, 700, 14);
          ctx.font = '700 14px "Schibsted Grotesk", system-ui, sans-serif';
          const room = max + 4 - ctx.measureText(name).width;
          const cond = !terminus && rule.conds.length && room > 64 && condsShort(rule).toLowerCase() !== rule.name.toLowerCase() ? fit(fit(condsText(rule), room, 400, 13) === condsText(rule) ? condsText(rule) : condsShort(rule), room, 400, 13) : '';
          a.append(s('text', { class: 'rl-name', x: x - 9, y: y - (terminus ? 18 : 14) }, name, cond ? s('tspan', { class: 'rl-cond', dx: 10 }, cond) : null));
          return a;
        };
        // Passt nicht alles in die Zeile: die ersten (bei Suche die Treffer), dann eine Sammelweiche
        const many = rules.length > stations;
        const shown = many ? rules.slice(0, stations - 1) : rules; // Reihenfolge ist die Prüfreihenfolge
        // Jede Linie verteilt ihre Stationen auf die ganze Strecke, damit die Bedingungen Platz haben
        const step = many ? col : (xEnd - x0) / Math.max(1, shown.length);
        shown.forEach((rule, n) => g.append(station(rule, x0 + n * step, false, n < shown.length - 1 || many ? x0 + (n + 1) * step : xEnd)));
        if (many) {
          const x = x0 + (stations - 1) * col;
          const hidden = rules.length - shown.length;
          const found = query ? rules.slice(shown.length).filter(matches).length : 0;
          g.append(s('a', { href: href(ev), class: `rl-stop rl-collect${found ? ' rl-found' : ''}`, 'aria-label': `${meta.label}: ${count(hidden, 'weitere Regel', 'weitere Regeln')}${found ? `, davon ${count(found, 'Treffer', 'Treffer')}` : ''}, Linie öffnen` },
            s('rect', { class: 'rl-focus', x: x - 15, y: y - 26, width: col - 6, height: 50, rx: 8 }),
            s('circle', { class: 'rl-ring', cx: x + 7, cy: y, r: 8.5 }),
            s('circle', { class: 'rl-ring', cx: x, cy: y, r: 8.5 }),
            s('text', { class: 'rl-name', x: x - 9, y: y - 13 }, `+${count(hidden, 'Regel', 'Regeln')}${found ? `, ${found} Treffer` : ''}`)));
        }
        if (rest) g.append(station(rest, xEnd, true, W));
        svg.append(g);
      });
    });
    return svg;
  }

  function mapRows() {
    return h('ul', { class: 'rl-rows' }, families().flatMap((family) => family.kinds.map((ev) => {
      const list = rulesOf(ev);
      const hits = list.filter(matches);
      if (query && !hits.length) return null;
      const rules = list.filter((r) => !r.fixed);
      const names = (query ? hits : rules).filter((r) => !r.fixed);
      const mute = list.filter(silent).length;
      const stop = (r) => h('span', { class: r.on === false ? 'rl-mini-off' : '' }, `${rules.indexOf(r) + 1}. ${r.name || 'Ohne Namen'}${r.on === false ? ' (aus)' : ''}`);
      return h('li', null, h('a', { class: 'rl-row', href: href(ev), dataset: { ev } },
        badge(ev),
        h('span', { class: 'rl-row-body' },
          h('strong', null, SW.EV[ev].label),
          h('span', { class: 'rl-mini' }, names.slice(0, 3).map(stop),
            names.length > 3 ? h('span', { class: 'rl-mini-more' }, `+${count(names.length - 3, query ? 'Treffer' : 'Regel', query ? 'Treffer' : 'Regeln')}`) : null,
            h('span', { class: 'rl-mini-end' }, 'Sonst')),
          mute ? h('span', { class: 'rl-warnline' }, icon('warning', 14), `${mute} ${mute === 1 ? 'Regel spielt' : 'Regeln spielen'} nichts`) : null)));
    })));
  }

  // Laden und Fehler zeichnet der Rahmen, „Leer“ gehört der Ansicht.
  const emptyState = (ev) => (SW.demo === 'empty' ? h('div', { class: 'rl-state' }, icon('rules', 40), h('p', null, 'Noch keine Weichen. Bis dahin nimmt jedes Ereignis das Gleis „Sonst“.'),
    h('button', { type: 'button', class: 'btn btn-primary', onclick: () => { SW.demo = 'normal'; insertRule(ev, 0); } }, 'Erste Weiche anlegen')) : null);

  function overview(root) {
    const box = h('div', { class: 'rl-mapbox' });
    const found = h('span', { class: 'muted rl-found-count', role: 'status' });
    const search = h('input', { type: 'search', value: query, 'aria-label': 'Weichen suchen', placeholder: 'Weiche, Bedingung oder Alert', oninput: (e) => { query = e.target.value.trim().toLowerCase(); paint(); } });
    root.append(h('div', { class: 'rl rl-overview' },
      h('header', { class: 'rl-head rl-map-head' }, h('h1', null, 'Linienplan'),
        h('p', { class: 'muted' }, 'Die Weichen werden der Reihe nach geprüft. Die erste passende gewinnt.'),
        h('div', { class: 'rl-search' }, found, h('label', { class: 'rl-find' }, icon('search', 16), search))),
      box));
    let width = 0;
    const paint = () => {
      const w = Math.floor(box.clientWidth) || 1100;
      width = w;
      const n = SW.state.rules.filter(matches).length;
      found.textContent = !query ? '' : n ? `${n} Treffer` : 'Nichts gefunden';
      const room = innerHeight - (box.getBoundingClientRect().top + scrollY) - 24;
      box.replaceChildren(emptyState('raid') || (narrow.matches ? mapRows() : mapSvg(w - 16, room)));
    };
    paint();
    redraw = paint;
    const ro = new ResizeObserver(() => { if (Math.abs(box.clientWidth - width) > 4) paint(); });
    ro.observe(box);
    addEventListener('resize', paint);
    document.fonts?.ready.then(() => { if (box.isConnected) paint(); });
    return () => { ro.disconnect(); removeEventListener('resize', paint); };
  }

  /* ---------- Popover-Helfer ---------- */
  // Die Ansicht wird unter dem offenen Popover neu gezeichnet. Darum bekommt SW.popover
  // einen Anker, der den Baustein jedes Mal frisch sucht.
  const liveAnchor = (key) => {
    const el = () => document.querySelector(`[data-k="${key}"]`);
    let rect = el().getBoundingClientRect();
    return {
      getBoundingClientRect: () => (rect = el()?.getBoundingClientRect() || rect),
      contains: (n) => !!el()?.contains(n),
      setAttribute: (a, v) => el()?.setAttribute(a, v),
      closest: () => null,
      focus: () => el()?.focus({ preventScroll: true }),
      get isConnected() { return !!el(); },
    };
  };
  function pop(anchor, label, build) {
    const key = anchor.dataset.k;
    closePop?.();
    closePop = null;
    const body = h('div', { class: 'rl-pop' });
    const fill = (focusKey) => {
      body.replaceChildren(h('h3', null, label), ...[build(api)].flat(Infinity).filter(Boolean));
      body.querySelectorAll('input[type="range"]').forEach(paintRange);
      if (focusKey) body.querySelector(`[data-p="${focusKey}"]`)?.focus();
    };
    const api = {
      // Änderung übernehmen: Ansicht und Popover-Inhalt neu zeichnen, Popover bleibt am Baustein
      commit: (focusKey) => { changed(); fill(focusKey); },
      close: () => { closePop?.(); closePop = null; document.querySelector(`[data-k="${key}"]`)?.focus({ preventScroll: true }); },
      fill: (focusKey) => fill(focusKey),
    };
    fill();
    closePop = SW.popover(liveAnchor(key), body, { label });
  }
  const paintRange = (el) => el.style.setProperty('--p', `${((el.value - el.min) / (el.max - el.min || 1)) * 100}%`);

  const tile = (iconName, label, onclick, props = {}) => h('button', { type: 'button', class: 'rl-tile', onclick, ...props }, icon(iconName, 24), h('span', null, label));
  const evTiles = (current, pick) => h('div', { class: 'rl-tiles rl-tiles-ev' }, families().flatMap((f) => f.kinds).map((ev) =>
    h('button', { type: 'button', class: 'rl-tile', dataset: { ev }, 'aria-pressed': String(ev === current), onclick: () => pick(ev) },
      badge(ev, 18), h('span', null, SW.EV[ev].label))));

  /* ---------- Regeln ändern ---------- */
  const blank = (ev) => ({ extras: [], pause: ev === 'chat' ? 5 : 0, scope: 'all', priority: 'normal', viewerText: 'alert', ...(ev === 'sub' && { gifts: false }) });
  const firstAlert = (ev) => (SW.state.alerts.find((a) => a.ev === ev) || SW.state.alerts[0])?.id;
  function insertRule(ev, index) {
    if (!room(ev)) return false;
    const list = movableOf(ev);
    const alert = SW.state.alerts.find((a) => a.ev === ev) || SW.state.alerts[0];
    const rule = {
      id: nextId(), ev, name: '', on: true, fixed: false, conds: [],
      outs: [alert ? { share: 100, kind: 'alert', alert: alert.id } : { share: 100, kind: 'none' }], ...blank(ev),
    };
    place(rule, list, index);
    changed();
    wantFocus = 'name';
    select(ev, rule.id);
    showBench();
    return true;
  }
  // Setzt die Regel vor die Weiche, die in der Linie an Position index steht (sonst vor „Sonst“).
  function place(rule, list, index) {
    const all = SW.state.rules;
    const before = list[index] || all.find((r) => r.ev === rule.ev && pinned(r));
    const at = before ? all.indexOf(before) : all.length;
    all.splice(at, 0, rule);
  }
  function move(rule, to) {
    const list = movableOf(rule.ev);
    const from = list.indexOf(rule);
    const target = Math.max(0, Math.min(list.length, to));
    if (from < 0 || target === from || target === from + 1) return;
    const before = list[target];
    SW.state.rules.splice(SW.state.rules.indexOf(rule), 1);
    const rest = list.filter((r) => r !== rule);
    place(rule, rest, before ? rest.indexOf(before) : rest.length);
    wantFocus = `grip-${rule.id}`;
    const order = list.map((r) => r.id), ev = rule.ev;
    record('order', rule, 'Position', String(from + 1), String(rulesOf(rule.ev).indexOf(rule) + 1), onRule(rule.id, () => reorder(ev, order)));
    changed();
  }
  function reorder(ev, ids) {
    const all = SW.state.rules;
    const slots = all.map((r, i) => (r.ev === ev && !pinned(r) ? i : -1)).filter((i) => i >= 0);
    const rank = (r) => (ids.includes(r.id) ? ids.indexOf(r.id) : ids.length);
    slots.map((i) => all[i]).sort((a, b) => rank(a) - rank(b)).forEach((r, k) => { all[slots[k]] = r; });
  }
  // Befund 17: die Grenze gilt für jedes Einfügen, nicht nur für „Neue Weiche“.
  const room = (ev) => {
    if (rulesOf(ev).length < MAX.rules) return true;
    SW.toast(`Höchstens ${MAX.rules} Regeln je Ereignis, „Sonst“ zählt mit`, { icon: 'warning' });
    return false;
  };
  const clone = (rule, ev) => {
    const copy = JSON.parse(JSON.stringify(rule));
    Object.assign(copy, { id: nextId(), ev, fixed: false, name: rule.fixed ? 'Kopie von Sonst' : ev === rule.ev ? `${rule.name} (Kopie)` : rule.name });
    if (!SW.EV[ev].unit) copy.conds = copy.conds.filter((c) => c.field !== 'amount');
    return copy;
  };
  function remove(rule) {
    const at = SW.state.rules.indexOf(rule);
    SW.state.rules.splice(at, 1);
    changed();
    select(rule.ev, rulesOf(rule.ev)[0]?.id, true);
    removed(`Weiche „${rule.name}“ gelöscht`, entryFor('delete', rule, [{ label: 'Regel', before: ruleSentence(rule), after: '' }]),
      () => {
        if (SW.state.rules.some((r) => r.id === rule.id)) return false;
        SW.state.rules.splice(Math.min(at, SW.state.rules.length), 0, structuredClone(rule)); changed(); select(rule.ev, rule.id); return true;
      });
  }
  function positionPop(anchorKey, rule) {
    const anchor = document.querySelector(`[data-k="${anchorKey}"]`);
    if (!anchor) return;
    pop(anchor, 'An Position verschieben', (api) => {
      const list = movableOf(rule.ev);
      const input = h('input', { type: 'number', min: 1, max: list.length, value: list.indexOf(rule) + 1, dataset: { p: 'pos' }, 'aria-label': 'Neue Position', autofocus: true });
      return h('form', { class: 'rl-addline', onsubmit: (e) => {
        e.preventDefault();
        const to = Math.max(1, Math.min(list.length, Math.round(Number(input.value)) || 1)) - 1;
        api.close();
        move(rule, to > list.indexOf(rule) ? to + 1 : to);
        document.querySelector(`[data-rule="${rule.id}"]`)?.scrollIntoView({ block: 'center' });
      } }, input, h('span', { class: 'muted' }, `von ${list.length}`), h('button', { type: 'submit', class: 'btn btn-primary' }, 'Verschieben'));
    });
  }
  function ruleMenu(anchor, rule) {
    const list = movableOf(rule.ev);
    const i = list.indexOf(rule);
    const later = (fn) => () => setTimeout(fn);
    const locked = rule.fixed ? 'Sonst bleibt unten' : rule.legacy ? 'fest aus der Umstellung' : busy() ? 'Signal fährt' : ''; // erst nach dem Schließen des Menüs öffnen
    SW.menu(anchor, [
      { label: 'Weiche darüber einfügen', run: () => insertRule(rule.ev, rule.fixed ? list.length : i) },
      { label: 'Duplizieren', run: () => { if (!room(rule.ev)) return; const c = clone(rule, rule.ev); place(c, list, rule.fixed ? list.length : i + 1); changed(); select(rule.ev, c.id); } },
      {
        label: 'In anderes Ereignis kopieren',
        run: later(() => pop(document.querySelector(`[data-k="menu-${rule.id}"]`) || anchor, 'Kopieren nach', (api) => evTiles(rule.ev, (ev) => {
          if (!room(ev)) return;
          const c = clone(rule, ev);
          place(c, movableOf(ev), 0);
          api.close(); changed(); select(ev, c.id);
          SW.toast(`Nach „${SW.EV[ev].label}“ kopiert`, { icon: 'check' });
        }))),
      },
      { label: locked ? `Nach oben: ${locked}` : i === 0 ? 'Nach oben: steht schon oben' : 'Nach oben', disabled: !!locked || i === 0, run: () => move(rule, i - 1) },
      { label: locked ? `Nach unten: ${locked}` : i === list.length - 1 ? 'Nach unten: hier endet der verschiebbare Teil' : 'Nach unten', disabled: !!locked || i === list.length - 1, run: () => move(rule, i + 2) },
      { label: locked ? `An Position verschieben: ${locked}` : 'An Position verschieben …', disabled: !!locked || list.length < 2, run: later(() => positionPop(`menu-${rule.id}`, rule)) },
      { label: rule.fixed ? 'Löschen: Sonst bleibt immer' : busy() ? 'Löschen: Signal fährt' : 'Löschen', danger: true, disabled: rule.fixed || busy(), run: () => remove(rule) },
    ]);
  }
  function select(ev, rule, keepUndo) {
    if (!keepUndo) closePop?.();
    SW.go('rules', rule != null ? { ev, rule: String(rule) } : { ev });
  }

  // Untereinander (schmal, Tablet): die Werkbank liegt unter der Linie, also hinrollen.
  function showBench() {
    if (!matchMedia('(max-width: 1080px)').matches) return;
    setTimeout(() => document.querySelector('.rl-bench')?.scrollIntoView({ block: 'start', behavior: reduced.matches ? 'auto' : 'smooth' }), 30);
  }

  /* ---------- Vorlagen ---------- */
  const newSub = () => ({ field: 'ctx.sub_kind', op: 'eq', value: 'new' });
  const TEMPLATES = [
    { name: 'Bot-Schutz', hint: 'Wer auf der Sperrliste steht, löst nichts aus.', conds: () => [{ field: 'ctx.blocked', op: 'eq', value: true }], outs: () => [{ share: 100, kind: 'none', alert: null }] },
    { name: 'Stammraider', only: 'raid', hint: 'Raids ab 10 Zuschauern.', conds: () => [{ field: 'twitch.viewers', op: 'gte', value: 10 }] },
    { name: 'Erster Sub', only: 'sub', hint: 'Der allererste Sub einer Person.', conds: () => [newSub(), { field: 'ctx.first_sub', op: 'eq', value: true }] },
    { name: 'Upgrade', only: 'sub', hint: 'Wer die Stufe oder von Prime wechselt.', conds: () => [newSub(), { field: 'ctx.upgrade', op: 'eq', value: true }] },
    { name: 'Topfi teilweise', only: 'sub', hint: '30 % gehen an Topfi, 70 % spielen den Alert.', conds: () => [newSub()], outs: (ev) => [{ share: 30, kind: 'topfi', alert: null, fallback: firstAlert(ev), busy: 'fallback' }, { share: 70, kind: 'alert', alert: firstAlert(ev) }] },
  ];
  function templatePop(anchor, ev) {
    pop(anchor, 'Aus Vorlage', (api) => h('div', { class: 'rl-templates' }, TEMPLATES.map((t) => {
      const blocked = t.only && t.only !== ev;
      const draft = { ev, name: t.name, on: true, fixed: false, ...blank(ev), conds: t.conds(), outs: t.outs ? t.outs(ev) : [{ share: 100, kind: 'alert', alert: firstAlert(ev) }] };
      return h('button', { type: 'button', class: 'rl-template', disabled: blocked, dataset: { ev }, onclick: () => {
        api.close();
        if (!room(ev)) return;
        const rule = { id: nextId(), ...draft };
        place(rule, movableOf(ev), 999);
        changed();
        select(ev, rule.id);
        showBench();
      } },
        h('strong', null, t.name),
        h('span', { class: 'rl-tline', 'aria-hidden': 'true' }, h('i'), h('span', null, draft.outs.map(outName).join(' oder '))),
        h('span', { class: 'rl-thint' }, blocked ? `Nur auf dem Gleis ${SW.EV[t.only].label}` : t.hint));
    })));
  }

  /* ---------- Ziehen auf der Linie ---------- */
  function startDrag(event, rule, list, line) {
    if (event.button) return;
    event.preventDefault();
    const handle = event.currentTarget;
    handle.setPointerCapture?.(event.pointerId);
    const nodes = [...line.querySelectorAll('.rl-station:not(.rl-pinned)')];
    const own = nodes[list.indexOf(rule)];
    const mark = h('div', { class: 'rl-insert', 'aria-hidden': 'true' });
    line.append(mark);
    let to = null;
    let pointerY = event.clientY;
    let frame = 0;
    const startY = event.clientY;
    const paintMark = () => {
      to = nodes.filter((n) => pointerY > n.getBoundingClientRect().top + n.offsetHeight / 2).length;
      const ref = nodes[to];
      const last = nodes[nodes.length - 1];
      mark.style.top = `${ref ? ref.offsetTop - 4 : last.offsetTop + last.offsetHeight + 4}px`;
      mark.style.display = 'block';
    };
    const scrollEdge = () => {
      const speed = pointerY < 140 ? pointerY - 140 : pointerY > innerHeight - 90 ? pointerY - innerHeight + 90 : 0;
      if (speed && to != null) { scrollBy(0, Math.round(speed / 5)); paintMark(); }
      frame = requestAnimationFrame(scrollEdge);
    };
    const onMove = (e) => {
      pointerY = e.clientY;
      if (to == null && Math.abs(pointerY - startY) < 5) return;
      own.classList.add('rl-dragging');
      paintMark();
    };
    frame = requestAnimationFrame(scrollEdge);
    const end = (commit) => {
      cancelAnimationFrame(frame);
      handle.removeEventListener('pointermove', onMove);
      handle.removeEventListener('pointerup', up);
      handle.removeEventListener('pointercancel', cancel);
      removeEventListener('keydown', esc);
      mark.remove();
      own.classList.remove('rl-dragging');
      if (commit && to != null) move(rule, to);
    };
    const up = () => end(true);
    const cancel = () => end(false);
    const esc = (e) => { if (e.key === 'Escape') end(false); };
    handle.addEventListener('pointermove', onMove);
    handle.addEventListener('pointerup', up);
    handle.addEventListener('pointercancel', cancel);
    addEventListener('keydown', esc);
  }

  /* ---------- Linie (senkrecht) ---------- */
  const lineHit = (rule) => !lineQuery || rule.fixed || `${rule.name} ${condsText(rule)} ${rule.outs.map(outName).join(' ')}`.toLowerCase().includes(lineQuery);

  function lineColumn(ev, selected) {
    const list = rulesOf(ev);
    const movable = list.filter((r) => !pinned(r));
    const line = h('ol', { class: `rl-line-v${movable.length > 4 ? ' rl-dense' : ''}` });
    const gap = (i) => h('li', { class: 'rl-gap' },
      h('button', { type: 'button', class: 'rl-plus', dataset: { k: `plus-${i}` }, 'aria-label': i < movable.length ? `Weiche vor „${movable[i].name}“ einfügen` : 'Weiche vor „Sonst“ einfügen', onclick: () => insertRule(ev, i) }, icon('plus', 16)));

    list.forEach((rule, i) => {
      if (!lineHit(rule)) return;
      if (i <= movable.length) line.append(lineQuery ? h('li', { class: 'rl-gap', 'aria-hidden': 'true' }) : gap(Math.min(i, movable.length)));
      const off = rule.on === false;
      const title = rule.fixed ? 'Sonst' : rule.name || 'Ohne Namen';
      const tags = [personal(rule) && 'Persönlich', rule.gifts && 'auch Geschenke', rule.priority === 'first' && 'Vorrang', rule.pause && `Pause ${duration(rule.pause)}`].filter(Boolean).join(' · ');
      const lock = rule.fixed ? LOCK.fixed : rule.legacy ? LOCK.legacy : busy() ? LOCK.busy : '';
      const step = run && run.ev === ev ? run.trace.slice(0, run.step).find((t) => same(idOf(t.rule), rule.id)) : null;
      const hit = run && run.ev === ev && run.done && same(idOf(run.rule), rule.id);
      // Schmal liegt die Werkbank darunter: der Treffer klappt dort nicht auf
      const open = selected === rule || (hit && !matchMedia('(max-width: 899px)').matches);
      const mute = silent(rule);
      const note = slotNote(rule) || stale(rule) || problem(rule);
      const pct = percent(rule);
      const outs = rule.outs.length ? rule.outs : [{ kind: 'none', share: 100 }];
      let status = null;
      if (hit) status = [icon('check', 16), 'passt, Signal biegt ab'];
      else if (step && !step.ok) status = [icon('close', 16), `passt nicht: ${why(step)}`];
      else if (run && run.ev === ev && run.done && off) status = [icon('eye-off', 16), 'aus, übersprungen'];

      line.append(h('li', {
        class: `rl-station${open ? ' rl-open' : ''}${rule.fixed ? ' rl-fixed' : ''}${pinned(rule) ? ' rl-pinned' : ''}${off ? ' rl-off' : ''}${selected === rule ? ' rl-selected' : ''}${hit ? ' rl-hit-on' : ''}${step && !step.ok ? ' rl-miss' : ''}`,
        dataset: { rule: String(rule.id) },
      },
        rule.fixed
          ? h('span', { class: 'rl-node rl-node-end', title: LOCK.fixed })
          : lock ? h('span', { class: 'rl-node rl-node-lock', role: 'img', title: lock, 'aria-label': lock }, h('span', { class: 'rl-node-ring' }, icon('lock', 14)))
          : h('button', { type: 'button', class: 'rl-node', dataset: { k: `grip-${rule.id}` }, 'aria-label': `„${rule.name}“ verschieben, ziehen oder Pfeiltasten`, title: 'Ziehen, um die Reihenfolge zu ändern',
            onpointerdown: (e) => { if (!lineQuery) startDrag(e, rule, movable, line); },
            onkeydown: (e) => {
              const n = movable.indexOf(rule);
              if (e.key === 'ArrowUp') { e.preventDefault(); move(rule, n - 1); }
              if (e.key === 'ArrowDown') { e.preventDefault(); move(rule, n + 2); }
            } }, h('span', { class: 'rl-node-ring' }, icon('grip', 14))),
        h('div', { class: 'rl-station-head' },
          h('button', { type: 'button', class: 'rl-pick', title: `${title}: ${condsText(rule)}`, dataset: { k: `pick-${rule.id}` }, 'aria-current': selected === rule ? 'true' : null, onclick: () => { wantFocus = `pick-${rule.id}`; outSel = 0; select(ev, rule.id); showBench(); } },
            h('span', { class: 'rl-title' }, h('span', { class: 'rl-title-text' }, title), rule.legacy ? h('span', { class: 'rl-offtag' }, 'Umstellung') : null, off ? h('span', { class: 'rl-offtag' }, 'aus') : null),
            h('span', { class: 'rl-sub' },
              h('span', { class: 'rl-sentence' }, rule.legacy ? `Aus der Umstellung: alle Verlängerungen.` : condsShort(rule)),
              h('span', { class: `rl-status${status || (note && !mute) ? '' : ' rl-empty'}`, role: 'status', title: note && !mute ? note : null },
                status || (note && !mute ? [icon('warning', 14), note] : null))),
            tags || selected === rule ? h('span', { class: 'rl-tags' }, tags) : null),
          open ? null : h('span', { class: 'rl-marks', title: actsOnly(rule) ? actions(rule).map(actionName).join(', ') : outs.map(outName).join(', ') },
            icon(mute ? 'warning' : actsOnly(rule) ? EXTRA[actions(rule)[0].kind]?.icon || 'bolt' : outs[0].kind === 'topfi' ? 'topfi' : outs[0].kind === 'none' ? 'none' : 'alerts', 16),
            h('span', null, mute ? 'Spielt nichts' : actsOnly(rule) ? destName(rule) : outName(outs[0])), outs.length > 1 ? h('b', null, `+${outs.length - 1}`) : null),
          rule.fixed ? h('span', { class: 'rl-lockchip', title: LOCK.fixed }, icon('lock', 14), 'fest') : h('button', { type: 'button', class: 'switch', role: 'switch', disabled: busy(), title: busy() ? LOCK.busy : null, dataset: { k: `on-${rule.id}` }, 'aria-checked': String(!off), 'aria-label': `„${rule.name}“ eingeschaltet`, onclick: () => { rule.on = off; wantFocus = `on-${rule.id}`; record('update', rule, 'Zustand', off ? 'aus' : 'an', off ? 'an' : 'aus', onRule(rule.id, (r) => { r.on = !off; })); changed(); } }),
          h('button', { type: 'button', class: 'icon-btn', dataset: { k: `menu-${rule.id}` }, 'aria-label': `Aktionen für „${title}“`, onclick: (e) => ruleMenu(e.currentTarget, rule) }, icon('more', 18))),
        mute ? h('p', { class: 'rl-warnline' }, icon('warning', 14), h('span', null, 'Spielt nichts'),
          h('button', { type: 'button', class: 'btn rl-choose', dataset: { k: `choose-${rule.id}` }, 'aria-haspopup': 'dialog', onclick: (e) => outPop(e.currentTarget, rule, rule.outs[0] || null) }, 'Alert wählen')) : null,
        open ? h('ul', { class: 'rl-outs' }, listed(outs, pct, hit ? run.outIndex : null).map((n) => {
          const out = outs[n];
          const played = hit && run.outIndex === n;
          // Zeilen statt Bilder (die Vorschau steht in der Werkbank); nur der gespielte zeigt sein Bild
          return h('li', { class: `rl-out rl-out-slim${played ? ' rl-out-hit' : ''}` },
            h('span', { class: 'rl-spur', 'aria-hidden': 'true' }),
            played ? h('span', { class: `rl-signal rl-signal-end${run.play ? ' rl-arrived' : ''}`, 'aria-hidden': 'true' }, icon('train', 16)) : null,
            played && !matchMedia('(max-width: 899px)').matches ? thumb(out, ev, run.play) : null, // schmal: die Station wächst nicht
            h('span', { class: 'rl-out-name' }, h('span', { class: 'rl-clip', title: outName(out) }, outName(out)), outs.length > 1 ? h('span', { class: 'muted' }, `${pct[n]} %`) : null));
        }), outs.length > 4 ? h('li', { class: 'rl-out rl-out-slim' }, h('span', { class: 'rl-spur', 'aria-hidden': 'true' }),
          h('button', { type: 'button', class: 'rl-out-rest', dataset: { k: `rest-${rule.id}` }, 'aria-label': `${outs.length - 3} weitere Ausgänge von „${title}“ rechts zeigen`, onclick: () => showOuts(ev, rule, selected) }, `+${outs.length - 3} weitere`)) : null) : null));
    });
    return line;
  }

  // Bis vier Ausgänge alle, sonst die drei größten; der gerade gespielte ist immer dabei.
  const listed = (outs, pct, played) => {
    const all = outs.map((_, i) => i);
    if (outs.length <= 4) return all;
    const top = [...all].sort((a, b) => pct[b] - pct[a]).slice(0, 3);
    if (played != null && outs[played] && !top.includes(played)) top[2] = played;
    return top;
  };
  function showOuts(ev, rule, selected) {
    if (selected !== rule) select(ev, rule.id);
    setTimeout(() => {
      const list = document.querySelector('.rl-share-rows');
      list?.scrollIntoView({ block: 'nearest' });
      list?.querySelector('button')?.focus({ preventScroll: true });
    });
  }

  const lineState = (text) => h('span', { class: 'muted rl-linestate', role: 'status', title: `${text}. Die erste passende Weiche gewinnt.` }, text);

  /* ---------- Signal ---------- */
  const why = (t) => t.why || 'Bedingung nicht erfüllt';
  // Prüft eine einzelne Bedingung mit denselben Regeln wie SW.evaluate.
  const holds = (rule, cond, v) => {
    const keep = SW.state.rules;
    SW.state.rules = [{ id: 'probe', ev: rule.ev, on: true, conds: [cond], outs: [] }];
    try { return SW.evaluate(kindOf(rule.ev), v).rule === 'probe'; } finally { SW.state.rules = keep; }
  };
  const foreign = () => (SW.isForeign?.() ? SW.state.channels?.find((c) => c.id === SW.state.channel)?.name || 'diesem Kanal' : '');
  let testAs = 'sub';
  let testAsKey = ''; // Weiche, für die „Testen als“ gewählt wurde; bei jeder anderen gilt wieder „Als Sub“
  let testKind = 'sub'; // Sub-Linie: auch als Resub testen, gleiche Regelliste
  const kindOf = (ev) => (ev === 'sub' ? testKind : ev);
  // Testwerte: für jedes Feld, das die gewählte Regel prüft, ein Wert, der passt.
  const isoLocal = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  const matching = (ev, c) => {
    const def = fieldDef(ev, c.field);
    const v = c.value;
    const other = () => def?.values?.find((o) => ![].concat(v).includes(o.value))?.value;
    if (c.field === 'ctx.local_time' && v?.days) {
      const d = new Date();
      while (!v.days.includes(((d.getDay() + 6) % 7) + 1)) d.setDate(d.getDate() + 1);
      d.setHours(Number(v.from.slice(0, 2)), Number(v.from.slice(3, 5)), 0, 0);
      return isoLocal(d);
    }
    if (c.field === 'ctx.combo') return v?.n ?? 1;
    if (c.op === 'in_list') return listOf(v?.list_id)?.members[0] ?? 'Preview';
    if (c.op === 'not_in_list') return 'Preview';
    if (c.op === 'neq' || c.op === 'nin') return def?.type === 'bool' ? !v : def?.type === 'int' ? (c.op === 'nin' ? 999 : Number(v) + 1) : other() ?? 'Preview';
    if (c.op === 'contains') return v || 'Preview';
    return Array.isArray(v) ? v[0] ?? 'Preview' : v;
  };
  // Menge, Name und Nachricht stehen in der Testleiste; die übrigen Felder gehen einzeln mit.
  const slot = (ev, field) => {
    if (field === SW.AMOUNT_FIELD[ev]) return 'amount';
    if (['ctx.message', 'twitch.message.text', 'twitch.user_input'].includes(field)) return 'text';
    const prefix = SW.FIELDS[ev].find((f) => f.type === 'id' && f.group === 'Häufig')?.field.replace(/id$/, '');
    return prefix && field.startsWith(prefix) && /(id|login|name)$/.test(field) ? 'user' : '';
  };
  const testState = (ev, rule) => {
    const key = `${rule?.id} ${JSON.stringify(rule?.conds)}`;
    if (values[ev]?.key === key) return values[ev];
    const v = { ...defaults(ev), key, f: {} };
    // Mehrere Namensbedingungen: ein Name, der alle erfüllt, falls es einen gibt
    const names = (rule?.conds || []).filter((c) => slot(ev, c.field) === 'user' && ['eq', 'in', 'in_list'].includes(c.op))
      .map((c) => (c.op === 'in_list' ? listOf(c.value?.list_id)?.members || [] : [].concat(c.value)));
    const both = names[0]?.find((n) => names.every((list) => list.includes(n)));
    for (const c of rule?.conds || []) {
      const x = matching(ev, c);
      const to = slot(ev, c.field);
      // Bei „von … bis“ auf dasselbe Feld gilt die erste Vorgabe, die beide erfüllt
      if (to === 'amount') v.amount = c.op === 'lte' ? Math.min(Number(v.amount) || x, x) : c.op === 'gte' ? Math.max(Number(v.amount) || x, x) : x;
      else if (to) v[to] = x;
      else v.f[c.field] = x;
    }
    if (both) v.user = both;
    return (values[ev] = v);
  };
  const evalValues = (ev) => {
    const { key, f = {}, ...v } = values[ev] || defaults(ev);
    for (const [field, x] of Object.entries(f)) {
      const def = fieldDef(ev, field);
      v[field] = field === 'ctx.local_time' || field === 'ctx.combo' ? (field === 'ctx.combo' ? Number(x) : new Date(x)) : def?.type === 'int' ? Number(x) : x;
    }
    if (testAs === 'gift') v['twitch.is_gift'] = true;
    if (force !== '') v.force = Number(force);
    return v;
  };
  const testInput = (ev, c) => {
    const def = fieldDef(ev, c.field);
    const to = slot(ev, c.field);
    const v = values[ev];
    const value = to ? v[to] : v.f[c.field];
    const set = (x) => { if (to) v[to] = x; else v.f[c.field] = x; redraw(); };
    const props = { dataset: { p: `t-${c.field}` }, onchange: (e) => set(e.target.value) };
    if (def?.type === 'bool') return dropdown(`t-${c.field}`, [[true, 'Ja'], [false, 'Nein']], value, (x) => set(x === 'true'));
    if (def?.values) return dropdown(`t-${c.field}`, def.values.map((o) => [o.value, o.label]), value, set);
    const type = c.field === 'ctx.local_time' || def?.type === 'time' ? 'datetime-local' : def?.type === 'int' ? 'number' : 'text';
    return h('input', { ...props, type, value: String(value ?? '').slice(0, type === 'datetime-local' ? 16 : 500) });
  };
  const verdict = (rule) => {
    if (!run?.done || run.ev !== rule.ev) return '';
    const v = evalValues(rule.ev);
    if (!rule.conds.every((c) => holds(rule, c, v))) return 'Mindestens eine Bedingung trifft nicht zu.';
    const out = rule.outs[force === '' ? 0 : Number(force)];
    if (out?.kind === 'topfi') return 'Regel passt auf das Testereignis. Aktion wird an Topfi gegeben.';
    if (!out || out.kind === 'none') return rule.outs.length > 1 ? 'Diese Variante zeigt keinen Alert.' : 'Diese Regel zeigt keinen Alert.';
    return 'Regel passt auf das Testereignis.';
  };
  const unsaved = () => !!SW.state.dirty?.has('rules');
  // Ein Test speichert nie fremde Entwürfe: „Speichern und testen“ speichert nur die gezeigte Regel
  // (samt ihrer Position) und, angekündigt, was sie selbst braucht.
  const draftRule = (rule) => unsaved() && !!rule && !SW.isSaved('rules', rule.id);
  const needs = (rule) => {
    if (!rule) return [];
    const extras = [...(rule.extras || []), ...rule.outs.flatMap((o) => o.extras || [])];
    return [
      ...rule.outs.flatMap((o) => [o.alert, o.fallback]).map((id) => ['alerts', alertOf(id), 'den Alert']),
      ...rule.conds.filter((c) => /in_list$/.test(c.op)).map((c) => ['lists', listOf(c.value?.list_id), 'die Liste']),
      ...extras.filter((x) => x.kind === 'counter').map((x) => ['counters', SW.state.counters.find((c) => c.name === settings(x).counter), 'den Zähler']),
    ].filter(([area, x], i, all) => x && !SW.isSaved(area, x.id) && all.findIndex((y) => y[1] === x) === i);
  };
  // Eine Aktion, höchstens eine Frage: Stream, fehlende Entwürfe und echte Aktionen stehen im selben Dialog.
  function go(ev, rule, single) {
    const deps = needs(rule);
    const saves = draftRule(rule) || deps.length > 0;
    if (saves && problem(rule)) { SW.toast(`Nicht gespeichert: ${problem(rule)}`, { icon: 'warning' }); return; }
    const off = SW.liveState() === 'off';
    const text = [
      deps.length && `Diese Regel braucht ${deps.map(([, x, what]) => `${what} „${x.name}“`).join(' und ')}. Andere Entwürfe bleiben offen.`,
      saves && !off && 'Die Regel wird dabei gespeichert.',
      runActions && `Die Aktionen können echte Nebenwirkungen auslösen${foreign() ? ` in ${foreign()}` : ''}.`,
    ].filter(Boolean).join(' ');
    SW.whenLive({
      kind: 'test', text, always: deps.length > 0 || runActions,
      title: deps.length ? 'Noch nicht gespeichert' : 'Aktionen wirklich ausführen?',
      button: off ? (deps.length ? 'Mitspeichern und testen' : 'Test senden') : undefined,
    }, () => {
      const entries = saves ? [...deps.map(([area, x]) => [area, x.id]), ['rules', rule.id]] : [];
      // erst nach dem Schließen des Dialogs, sonst bleibt der Fokus nicht auf dem Knopf
      setTimeout(() => { if (entries.every(([area, id]) => SW.saveEntry(area, id))) single ? fireOne(rule) : drive(ev, false, rule); });
    });
  }

  // „Test senden“ an der Regel (force_rule_id): nur diese Weiche, ohne Bedingungen und Pause, auch wenn sie aus ist
  // (src/rules.ts). Ausgang zufällig oder fest, gespeicherter Stand.
  function fireOne(rule) {
    const choice = force === '' ? undefined : Number(force);
    if (choice !== undefined && !rule.outs[choice]) { force = ''; redraw(); SW.toast('Den gewählten Ausgang gibt es nicht mehr. Nichts gesendet.', { icon: 'warning', tone: 'error' }); return; }
    const fired = SW.fire(kindOf(rule.ev), evalValues(rule.ev), { test: true, runActions, ruleId: rule.id, choice, skipConditions: true });
    SW.toast(told(fired, rule), { icon: 'check' });
  }

  // Eine Zeile: Name, Wert, Fahren. Alles Weitere steht hinter „Testwerte“.
  const testUnit = (ev) => (ev === 'wave' ? 'weitere Follows' : SW.EV[ev].unit);
  const testSummary = (ev, v) => [`Test: ${[v.user, testUnit(ev) ? `${v.amount} ${testUnit(ev)}` : '', ev === 'chat' && v.text ? `„${v.text.length > 24 ? `${v.text.slice(0, 23).trimEnd()}…` : v.text}“` : ''].filter(Boolean).join(', ')}`,
    force !== '' ? 'Ausgang fest' : '', runActions ? 'Aktionen echt' : ''].filter(Boolean).join(' · ');
  // Eingaben im Testfenster stehen sofort in der Testzeile (läuft nach dem oninput des Felds)
  document.addEventListener('input', (e) => {
    const sum = e.target.closest?.('.rl-pop') && document.querySelector('.rl-test-sum');
    if (sum && values[sum.dataset.ev]) sum.textContent = testSummary(sum.dataset.ev, values[sum.dataset.ev]);
  });
  function whoAndAmount(ev, v, selected, api) {
    const unit = testUnit(ev);
    const amounts = rulesOf(ev).flatMap((r) => r.conds.filter((c) => isAmount(ev, c)).flatMap((c) => [].concat(c.value).map((x) => x * 2 || 0)));
    const max = Math.max(100, Number(defaults(ev).amount) * 4, Number(v.amount) || 0, ...amounts);
    const enter = (e) => { if (e.key === 'Enter') { e.preventDefault(); api.close(); go(ev, selected); } };
    const name = h('input', { type: 'text', value: v.user, title: 'Name im Testereignis', dataset: { p: 'user' }, onkeydown: enter, oninput: (e) => { v.user = e.target.value; } });
    const out = [h('label', { class: 'field' }, h('span', null, 'Testname'), name)];
    if (!unit) return out;
    const number = h('input', { type: 'number', min: 1, value: v.amount, 'aria-label': unit, dataset: { p: 'num' }, onkeydown: enter });
    const range = h('input', { type: 'range', class: 'range', min: 1, max, value: v.amount, 'aria-label': `${unit} als Regler`, dataset: { p: 'amount' } });
    number.oninput = () => { v.amount = Math.max(1, Number(number.value) || 1); range.value = v.amount; paintRange(range); };
    range.oninput = () => { v.amount = Number(range.value); number.value = v.amount; paintRange(range); };
    paintRange(range);
    return [...out, h('div', { class: 'field' }, h('span', null, unit), h('div', { class: 'rl-test-amount' }, number, range))];
  }
  function testBar(ev, selected) {
    const meta = SW.EV[ev];
    const v = testState(ev, selected);
    const amounts = rulesOf(ev).flatMap((r) => r.conds.filter((c) => isAmount(ev, c)).flatMap((c) => [].concat(c.value).map((x) => x * 2 || 0)));
    const max = Math.max(100, Number(defaults(ev).amount) * 4, Number(v.amount) || 0, ...amounts);
    const active = run && run.ev === ev;
    const outs = selected?.outs || [];
    if (outs.length < 2 || !outs[force]) force = '';
    const said = active && run.done ? (run.dry ? `Nur geprüft, nichts gesendet. ${unsaved() ? 'Geprüft wurde der Entwurf.' : ''}` : run.said) : '';
    const saves = draftRule(selected) || needs(selected).length > 0;
    const send = saves ? (foreign() ? `Speichern und in ${foreign()} testen` : 'Speichern und testen') : foreign() ? `In ${foreign()} testen` : 'Signal fahren lassen';
    return h('form', { class: 'rl-test', onsubmit: (e) => { e.preventDefault(); go(ev, selected); } },
      h('button', { type: 'button', class: `rl-test-more${runActions ? ' rl-real-on' : ''}`, dataset: { k: 't-more' }, 'aria-haspopup': 'dialog', title: 'Testwerte ändern', onclick: (e) => testPop(e.currentTarget, ev, selected) },
        runActions ? icon('warning', 16) : null, h('span', { class: 'rl-test-sum', dataset: { ev } }, testSummary(ev, v))),
      h('button', { type: 'button', class: 'btn', dataset: { k: 't-check' }, disabled: busy(), title: 'Prüft den Entwurf, sendet nichts', onclick: () => drive(ev, true) }, 'Nur prüfen'),
      h('button', { type: 'submit', class: 'btn btn-primary', dataset: { k: 't-go' }, disabled: busy(), title: saves ? 'Speichert nur diese Regel. Andere Entwürfe bleiben offen.' : null },
        // Beide Beschriftungen liegen übereinander: der Knopf hat immer die Breite der längeren
        h('span', { class: 'rl-go' }, (foreign() ? [`In ${foreign()} testen`, `Speichern und in ${foreign()} testen`] : ['Signal fahren lassen', 'Speichern und testen']).map((t) => h('span', { class: t === send ? null : 'rl-ghost' }, t)))),
      h('button', { type: 'button', class: 'icon-btn rl-clear', style: { visibility: active ? 'visible' : 'hidden' }, 'aria-label': 'Testergebnis löschen', title: said || 'Testergebnis löschen', onclick: () => { run = null; runToken++; wantFocus = 't-go'; redraw(); } }, icon('close', 18)),
      h('p', { class: 'sr-only', role: 'status' }, said));
  }
  // „Regel prüfen“ von heute: nur diese Weiche, mit ihren Bedingungen, auch aus oder verdeckt. Sendet nichts.
  function checkPop(anchor, rule) {
    pop(anchor, 'Nur diese Weiche', (api) => {
      const res = SW.evaluate(kindOf(rule.ev), evalValues(rule.ev), { ruleId: rule.id });
      const results = res.trace[0]?.conds || [];
      const hit = res.rule != null;
      const forced = force !== '' && rule.outs[Number(force)];
      const target = forced ? outName(forced) : rule.outs.length > 1 ? `zufällig einen von ${rule.outs.length} Ausgängen` : destName(rule);
      const saves = draftRule(rule) || needs(rule).length > 0;
      const send = saves ? (foreign() ? `Speichern und in ${foreign()} testen` : 'Speichern und testen') : foreign() ? `In ${foreign()} testen` : 'Im Overlay testen';
      return [
        h('p', { class: 'rl-checkline', role: 'status' }, icon(hit ? 'check' : 'close', 16), hit ? `Passt: spielt ${target}.` : 'Passt nicht.'),
        results.length ? h('ul', { class: 'rl-checks' }, results.map((c, i) => h('li', null, icon(c.ok ? 'check' : 'close', 16), h('span', null, `${condText(rule.ev, rule.conds[i])}: ${c.ok ? 'passt' : 'passt nicht'}`)))) : h('p', { class: 'muted' }, 'Keine Bedingung.'),
        h('p', { class: 'muted' }, [rule.on === false ? 'Die Weiche ist ausgeschaltet.' : '', 'Andere Weichen zählen hier nicht.', SW.isSaved('rules', rule.id) ? '' : 'Geprüft wurde der Entwurf.'].filter(Boolean).join(' ')),
        h('div', { class: 'rl-onetest' },
          rule.outs.length > 1 ? h('label', { class: 'field' }, h('span', null, 'Ausgang'),
            h('select', { dataset: { p: 'one-force' }, onchange: (e) => { force = e.target.value; redraw(); api.fill('one-force'); } },
              h('option', { value: '' }, 'Zufällig wählen'),
              rule.outs.map((o, i) => h('option', { value: i, selected: String(i) === force }, `${outName(o)} (${percent(rule)[i]} %)`)))) : null,
          h('label', { class: `rl-real${runActions ? ' rl-real-on' : ''}` },
            h('input', { type: 'checkbox', checked: runActions, dataset: { p: 'one-real' }, onchange: (e) => { runActions = e.target.checked; redraw(); api.fill('one-real'); } }),
            'Aktionen wirklich ausführen'),
          h('button', { type: 'button', class: 'btn btn-primary', dataset: { p: 'one-go' }, onclick: () => { api.close(); go(rule.ev, rule, true); } }, send),
          !hit || rule.on === false ? h('small', { class: 'muted' }, 'Der Test läuft auch, wenn die Weiche nicht passt oder aus ist.') : null),
      ];
    });
  }
  function testPop(anchor, ev, selected) {
    pop(anchor, 'Testwerte', (api) => {
      const v = testState(ev, selected);
      const outs = selected?.outs || [];
      const labelled = (label, control) => h('label', { class: 'field' }, h('span', null, label), control);
      const conds = (selected?.conds || []).filter((c, i, all) => all.findIndex((x) => x.field === c.field) === i);
      return [
        ...whoAndAmount(ev, v, selected, api),
        conds.length ? h('div', { class: 'rl-testfields rl-scroll' }, conds.map((c) => labelled(fieldDef(ev, c.field)?.label || c.field, testInput(ev, c)))) : h('p', { class: 'muted' }, 'Diese Regel hat keine Bedingungen.'),
        conds.some((c) => slot(ev, c.field) === 'text') ? null : labelled('Text der Nachricht', h('input', { type: 'text', value: v.text || '', dataset: { p: 'text' }, oninput: (e) => { v.text = e.target.value; } })),
        ev === 'sub' ? h('div', { class: 'field' }, h('span', null, 'Art'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Art des Ereignisses' },
          [['sub', 'Sub'], ['resub', 'Resub']].map(([key, label]) => h('button', { type: 'button', 'aria-pressed': String(testKind === key), dataset: { p: `kind-${key}` }, onclick: () => { testKind = key; redraw(); api.fill(`kind-${key}`); } }, label)))) : null,
        selected?.gifts ? h('div', { class: 'field' }, h('span', null, 'Testen als'), h('div', { class: 'seg', role: 'group', 'aria-label': 'Testen als' },
          [['sub', 'Als Sub'], ['gift', 'Als Geschenk']].map(([key, label]) => h('button', { type: 'button', 'aria-pressed': String(testAs === key), dataset: { p: `as-${key}` }, onclick: () => { testAs = key; api.fill(`as-${key}`); } }, label)))) : null,
        labelled('Ausgang erzwingen',
          h('select', { disabled: outs.length < 2, dataset: { p: 'force' }, onchange: (e) => { force = e.target.value; redraw(); } },
            h('option', { value: '' }, outs.length < 2 ? 'Geht ab zwei Ausgängen' : 'Zufällig wählen'),
            outs.length < 2 ? null : outs.map((o, i) => h('option', { value: i, selected: String(i) === force }, `${outName(o)} (${percent(selected)[i]} %)`)))),
        h('label', { class: `rl-real${runActions ? ' rl-real-on' : ''}` },
          h('input', { type: 'checkbox', checked: runActions, dataset: { p: 'real' }, onchange: (e) => { runActions = e.target.checked; redraw(); api.fill('real'); } }),
          h('span', null, 'Aktionen wirklich ausführen')),
        h('p', { class: 'muted' }, runActions ? 'Chat, Zähler, OBS und Discord laufen echt.' : 'Der Test spielt nur den Alert. Die Pause gilt im Test nicht.'),
      ];
    });
  }

  // Meldung aus dem, was das Ergebnis wirklich sagt, nicht aus dem Schalter.
  const told = (fired, shown) => {
    if (fired.state === 'blocked') return 'Gesperrt, nichts gesendet.';
    const ran = (fired.actions || []).filter((a) => a.state === 'done').map((a) => a.label).filter(Boolean);
    const won = fired.rule == null ? 'Keine Weiche passt. ' : shown && !same(fired.rule, shown.id) ? `Gewonnen hat „${fired.ruleName || 'Sonst'}“. ` : '';
    return `Test gesendet. ${won}${ran.length > 1 ? `${ran.length} Aktionen ausgeführt.` : ran.length ? `Ausgeführt: ${ran[0].length > 40 ? `${ran[0].slice(0, 39)}…` : ran[0]}.` : 'Keine Aktion ausgeführt.'}`;
  };
  async function drive(ev, dry, shown) {
    closePop?.();
    const v = evalValues(ev);
    const forced = force !== '' && shown; // „Ausgang erzwingen“ gilt für die gezeigte Regel
    if (forced && !shown.outs[Number(force)]) { force = ''; redraw(); SW.toast('Den erzwungenen Ausgang gibt es nicht mehr. Nichts gesendet.', { icon: 'warning', tone: 'error' }); return; }
    // Wie auf dem Server: der erzwungene Test sendet die Weiche ohne Bedingungsprüfung, „Nur prüfen“ prüft sie.
    const opts = forced ? { ruleId: shown.id, choice: Number(force), skipConditions: !dry } : {};
    // Gesendet wird sofort und gegen den gespeicherten Stand; die Animation zeigt genau dieses Ergebnis.
    const result = dry ? SW.evaluate(kindOf(ev), v, opts) : SW.fire(kindOf(ev), v, { test: true, runActions, ...opts });
    const token = ++runToken; // erst nach SW.fire: das kann neu rendern
    run = { ev, trace: result.trace, rule: result.rule, step: 0, done: false };
    wantFocus = dry ? 't-check' : 't-go';
    lineQuery = '';
    const finish = () => {
      if (token !== runToken) return;
      const fired = result;
      const rule = rulesOf(ev).find((r) => same(r.id, idOf(fired.rule)));
      const out = fired.out;
      let outIndex = rule ? rule.outs.indexOf(out) : -1;
      if (rule && outIndex < 0) outIndex = rule.outs.findIndex((o) => o.kind === idOf(out?.kind) && same(o.alert, out?.alert));
      run = { ev, trace: fired.trace, rule: fired.rule, step: fired.trace.length, done: true, outIndex: Math.max(0, outIndex), play: !reduced.matches, dry, said: dry ? '' : told(fired, shown) };
      wantFocus = dry ? 't-check' : 't-go';
      redraw();
      if (!dry) SW.toast(run.said, { icon: 'check' });
      document.querySelector('.rl-hit-on')?.scrollIntoView({ block: 'center', behavior: reduced.matches ? 'auto' : 'smooth' });
    };
    if (reduced.matches) { finish(); return; }

    redraw();
    const line = document.querySelector('.rl-line-v');
    const signal = h('div', { class: 'rl-signal', 'aria-hidden': 'true' }, icon('train', 16));
    line.append(signal);
    let y = 8;
    const travel = async (to, ms) => {
      const anim = signal.animate([{ transform: `translateY(${y}px)` }, { transform: `translateY(${to}px)` }], { duration: ms, easing: 'ease-in-out', fill: 'forwards' });
      y = to;
      await anim.finished;
    };
    const each = Math.min(1100, 2800 / Math.max(1, result.trace.length)); // höchstens rund 3 s
    for (let i = 0; i < result.trace.length; i++) {
      const t = result.trace[i];
      const node = line.querySelector(`.rl-station[data-rule="${idOf(t.rule)}"]`);
      if (!node) continue;
      node.scrollIntoView({ block: 'nearest', behavior: each > 400 ? 'smooth' : 'auto' });
      await travel(node.offsetTop + 6, each * 0.4);
      if (token !== runToken || !line.isConnected) return;
      run.step = i + 1;
      if (!t.ok) {
        node.classList.add('rl-miss');
        const status = node.querySelector('.rl-status');
        status.classList.remove('rl-empty');
        status.replaceChildren(icon('close', 16), `passt nicht: ${why(t)}`);
        await new Promise((r) => setTimeout(r, each * 0.6));
        if (token !== runToken || !line.isConnected) return;
      } else break;
    }
    finish();
  }

  /* ---------- Werkbank ---------- */
  const block = (key, iconName, text, onclick, extra = '') => h('button', { type: 'button', class: `rl-block ${extra}`, dataset: { k: key }, 'aria-haspopup': 'dialog', title: text, onclick }, iconName ? icon(iconName, 18) : null, h('span', null, text));
  const addBtn = (key, text, onclick, reason) => h('button', { type: 'button', class: 'rl-add', dataset: { k: key }, 'aria-haspopup': 'dialog', disabled: !!reason, title: reason || null, onclick }, reason ? `${text}: ${reason}` : text);
  const field = (label, control, help) => h('label', { class: 'field' }, h('span', null, label), control, help ? h('small', { class: 'muted' }, help) : null);
  const seg = (label, options, value, set) => h('div', { class: 'seg', role: 'group', 'aria-label': label }, options.map(([v, text, reason]) => h('button', { type: 'button', 'aria-pressed': String(value === v), disabled: !!reason, title: reason || null, dataset: { p: `${label}-${v}` }, onclick: () => set(v, `${label}-${v}`) }, text)));
  const dropdown = (p, options, value, onchange, extra = {}) => (options.length > 1 && options.length <= 4 && options.every(([, text]) => String(text).length <= 34)
    ? h('div', { class: 'seg rl-open-seg', role: 'group', 'aria-label': extra['aria-label'] || 'Auswahl' }, options.map(([v, text]) => h('button', { type: 'button', 'aria-pressed': String(String(v) === String(value)), dataset: { p: String(v) === String(value) ? p : `${p}-${v}` }, onclick: () => onchange(String(v)) }, text)))
    : h('select', { dataset: { p }, onchange: (e) => onchange(e.target.value), ...extra }, options.map(([v, text]) => h('option', { value: v, selected: String(v) === String(value) }, text))));
  const num = (p, value, set, extra = {}) => h('input', { type: 'number', step: 1, value, dataset: { p }, onchange: (e) => { if (e.target.value !== '') set(Math.round(Number(e.target.value))); }, ...extra });
  const trash = (text, run) => h('button', { type: 'button', class: 'btn btn-quiet rl-remove', onclick: run }, text);
  const notes = (rule) => {
    const first = [silent(rule) && 'Spielt nichts: der Alert dieser Regel wurde gelöscht.',
      !rule.outs.length && !rule.extras.length && 'Füge mindestens eine Aktion hinzu.',
      !rule.fixed && !rule.name && 'Gib der Regel einen Namen.',
      rule.outs.length > 1 && rule.outs.reduce((n, o) => n + (o.share || 0), 0) !== 100 && 'Die Anteile müssen zusammen 100 % ergeben.',
      slotNote(rule)].find(Boolean);
    return h('div', { class: 'rl-notes', title: first || null }, first ? warn(first) : h('p', { class: 'rl-verdict', role: 'status' }, verdict(rule)));
  };
  const warn = (text) => h('p', { class: 'rl-warnline' }, icon('warning', 14), h('span', null, text));
  const chipsInput = (p, list, commit, { suggestions = [], label = 'Wert', max = 100, maxlength = 500, parse = (x) => x } = {}) => {
    const input = h('input', { type: 'text', maxlength, dataset: { p }, 'aria-label': `${label} hinzufügen`, placeholder: label });
    const add = (raw) => {
      let parts;
      try { parts = JSON.parse(raw); } catch { parts = null; }
      const items = (Array.isArray(parts) ? parts.map(String) : String(raw).split(',')).map((x) => parse(x.trim())).filter((x) => x !== '' && !Number.isNaN(x) && !list.includes(x));
      if (items.length) { list.push(...items.slice(0, max - list.length)); commit(p); }
    };
    return [
      h('div', { class: 'rl-chips rl-scroll' }, list.length
        ? list.map((n, i) => h('button', { type: 'button', class: 'chip rl-chip-on', 'aria-label': `${n} entfernen`, onclick: () => { list.splice(i, 1); commit(p); } }, String(n), icon('close', 14)))
        : h('span', { class: 'muted' }, 'Noch nichts eingetragen')),
      h('form', { class: 'rl-addline', onsubmit: (e) => { e.preventDefault(); add(input.value); } }, input, h('button', { type: 'submit', class: 'btn', disabled: list.length >= max }, 'Hinzufügen')),
      h('small', { class: 'muted' }, `${list.length} von ${max}. Mehrere mit Komma trennen.`),
      suggestions.length ? h('div', { class: 'rl-chips' }, suggestions.filter((n) => !list.includes(n)).slice(0, 6).map((n) => h('button', { type: 'button', class: 'chip', onclick: () => add(n) }, icon('plus', 14), n))) : null,
    ];
  };
  // Platzhalter: Chips fügen an der Schreibmarke ein, darunter die Vorschau mit Beispielwerten.
  // Aktionen füllen weniger als Alerts: wie eventPlaceholderNames (src/events.ts).
  const ALERT_ONLY = ['category', 'event', 'channel', 'ai'];
  const template = (p, value, save, { ev, max = 500, placeholder = '', alert = false }) => {
    const names = (SW.PLACEHOLDERS[ev] || []).filter((n) => alert || !ALERT_ONLY.includes(n));
    const shown = (text) => (alert ? text : text.replace(/\{(category|event|channel|ai)\}/gi, ''));
    const preview = h('p', { class: 'muted rl-preview-line' });
    const paint = () => { preview.textContent = `Vorschau: ${SW.fill(shown(area.value), ev, defaults(ev)) || '…'}`; };
    const area = h('textarea', { rows: 2, maxlength: max, value, placeholder, dataset: { p }, 'aria-label': 'Text', oninput: paint, onchange: () => save(area.value) });
    area.value = value;
    paint();
    return [area,
      h('div', { class: 'rl-chips' }, names.map((t) => h('button', { type: 'button', class: 'chip', 'aria-label': `Platzhalter ${t} einfügen`, onclick: () => {
        const at = area.selectionStart ?? area.value.length;
        const before = area.value.slice(0, at);
        area.value = `${before}${before && !/\s$/.test(before) ? ' ' : ''}{${t}}${area.value.slice(area.selectionEnd ?? at)}`;
        save(area.value); paint(); area.focus();
      } }, `{${t}}`))),
      preview];
  };

  /* ----- Bedingungen ----- */
  const known = () => [...new Set(SW.state.events.map((e) => e.user).concat(SW.state.lists.flatMap((l) => l.members)))].filter(Boolean).slice(0, 12);
  const freshValue = (ev, def, op, old) => {
    if (op === 'in' || op === 'nin') return old == null || old === '' || typeof old === 'object' && !Array.isArray(old) ? [] : [].concat(old);
    const one = Array.isArray(old) ? old[0] : old;
    const number = Number.isFinite(one) ? one : Number(SW.EV[ev].sample.amount) || 1;
    if (op === 'between') {
      if (def.field === 'ctx.local_time') return { from: '20:00', to: '23:00', days: [...ALL_DAYS] };
      const start = def.type === 'time' ? new Date().toISOString().slice(0, 19) + 'Z' : number;
      return [start, def.type === 'time' ? start : number * 2];
    }
    if (op === 'in_list' || op === 'not_in_list') return { list_id: old?.list_id ?? SW.state.lists[0]?.id };
    if (def.field === 'ctx.combo') return old?.n ? old : { n: 2, minutes: 5, scope: 'any' };
    if (def.type === 'bool') return true;
    if (def.type === 'enum') return def.values?.some((o) => o.value === one) ? one : def.values?.[0]?.value ?? '';
    if (def.type === 'int') return number;
    if (def.type === 'time') return typeof one === 'string' && one.includes('T') ? one : new Date().toISOString().slice(0, 19) + 'Z';
    return typeof one === 'string' ? one : '';
  };
  const addCondition = (rule, def) => {
    const op = def.field === 'ctx.local_time' ? 'between' : isUser(def) ? 'in' : def.ops.includes('gte') ? 'gte' : def.ops.includes('contains') ? 'contains' : def.ops[0];
    const cond = { field: def.field, op, value: freshValue(rule.ev, def, op) };
    rule.conds.push(cond);
    closePop?.(); closePop = null;
    changed();
    const next = document.querySelector(`[data-k="cond-${rule.conds.indexOf(cond)}"]`);
    if (next) condPop(next, rule, cond);
  };

  // Uhrzeit als ziehbarer Tagesbalken; die Zahlenfelder daneben bleiben die genaue Eingabe.
  function dayBar(value, commit) {
    const minutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    const clock = (m) => `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
    const bar = h('div', { class: 'rl-day' });
    const fills = [h('i'), h('i')];
    const handles = ['from', 'to'].map((key) => h('span', { class: 'rl-handle', role: 'slider', tabindex: 0, dataset: { p: `bar-${key}` }, 'aria-label': key === 'from' ? 'Beginn' : 'Ende', 'aria-valuemin': 0, 'aria-valuemax': 1439 }));
    const paint = () => {
      const a = minutes(value.from) / 14.4;
      const b = minutes(value.to) / 14.4;
      // Über Mitternacht hinaus besteht der Zeitraum aus zwei Stücken
      [[a, a <= b ? b - a : 100 - a], [0, a <= b ? 0 : b]].forEach(([left, width], i) => { fills[i].style.left = `${left}%`; fills[i].style.width = `${width}%`; });
      handles.forEach((el, i) => { const key = i ? 'to' : 'from'; el.style.left = `${i ? b : a}%`; el.setAttribute('aria-valuenow', minutes(value[key])); el.setAttribute('aria-valuetext', value[key]); });
    };
    handles.forEach((el, i) => {
      const key = i ? 'to' : 'from';
      el.onkeydown = (e) => {
        const step = { ArrowLeft: -15, ArrowDown: -15, ArrowRight: 15, ArrowUp: 15 }[e.key];
        if (!step) return;
        e.preventDefault();
        value[key] = clock((minutes(value[key]) + step + 1440) % 1440);
        commit(`bar-${key}`);
      };
      el.onpointerdown = (e) => {
        e.preventDefault();
        el.setPointerCapture(e.pointerId);
        el.onpointermove = (ev) => {
          const box = bar.getBoundingClientRect();
          value[key] = clock(Math.max(0, Math.min(1425, Math.round(((ev.clientX - box.left) / box.width) * 96) * 15)));
          paint();
        };
        el.onpointerup = () => { el.onpointermove = null; commit(`bar-${key}`); };
      };
    });
    bar.append(...fills, ...handles);
    paint();
    return bar;
  }

  function condControl(rule, cond, def, api) {
    const ev = rule.ev;
    const set = (value, p) => { cond.value = value; api.commit(p); };
    const v = cond.value;
    if (def.field === 'ctx.local_time') {
      if (!v?.days) return [warn('Dieser Wert passt nicht zum Zeitraum und bleibt unverändert.'), h('code', null, JSON.stringify(v))];
      const time = (key, label) => field(label, h('input', { type: 'time', value: v[key], dataset: { p: key }, onchange: (e) => { if (e.target.value) { v[key] = e.target.value; api.commit(key); } } }));
      return [dayBar(v, api.commit), h('div', { class: 'rl-pair' }, time('from', 'Von'), time('to', 'Bis')),
        h('div', { class: 'rl-weekdays', role: 'group', 'aria-label': 'Wochentage' }, DAY.map(([d, label]) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(v.days.includes(d)), disabled: v.days.length === 1 && v.days.includes(d), dataset: { p: `d${d}` }, onclick: () => {
          v.days = v.days.includes(d) ? v.days.filter((x) => x !== d) : [...v.days, d].sort();
          api.commit(`d${d}`);
        } }, label)))];
    }
    if (def.field === 'ctx.combo') {
      if (!v?.n) return [warn('Dieser Wert passt nicht zur Kombination und bleibt unverändert.'), h('code', null, JSON.stringify(v))];
      return [h('div', { class: 'rl-pair' },
        field('Anzahl', num('n', v.n, (x) => { v.n = Math.max(1, Math.min(5000, x)); api.commit('n'); }, { min: 1, max: 5000 })),
        field('Minuten', num('minutes', v.minutes, (x) => { v.minutes = Math.max(1, Math.min(1440, x)); api.commit('minutes'); }, { min: 1, max: 1440 }))),
      seg('Bereich', [['any', 'Alle'], ['same_user', 'Pro Zuschauer']], v.scope || 'any', (x, p) => { v.scope = x; api.commit(p); })];
    }
    if (cond.op === 'in_list' || cond.op === 'not_in_list') {
      const id = v?.list_id;
      return field('Liste', dropdown('list', [...(listOf(id) ? [] : [[id ?? '', SW.state.lists.length ? `Liste nicht gefunden (${id ?? '?'})` : 'Keine Listen vorhanden']]), ...SW.state.lists.map((l) => [l.id, `${l.name} (${l.members.length})`])], id, (x) => set({ list_id: x }, 'list')), SW.state.lists.length ? null : 'Lege zuerst eine Liste unter „Listen“ an.');
    }
    if (cond.op === 'in' || cond.op === 'nin') {
      const arr = Array.isArray(v) ? v : (cond.value = [].concat(v).filter((x) => x !== '' && x != null));
      if (def.values) {
        return h('div', { class: 'rl-checks' }, def.values.map((o) => h('label', null, h('input', { type: 'checkbox', checked: arr.includes(o.value), dataset: { p: `e-${o.value}` }, onchange: () => set(arr.includes(o.value) ? arr.filter((x) => x !== o.value) : [...arr, o.value], `e-${o.value}`) }), o.label)));
      }
      return chipsInput('add', arr, api.commit, { suggestions: isUser(def) ? known() : [], label: isUser(def) ? 'Name' : 'Wert', maxlength: def.type === 'id' ? 64 : 500, parse: def.type === 'int' ? (x) => (x === '' ? '' : Number(x)) : (x) => x });
    }
    if (def.type === 'bool') return seg('Wert', [[true, 'Ja'], [false, 'Nein']], v, (x, p) => set(x, p));
    if (def.type === 'enum') {
      const opts = (def.values || []).map((o) => [o.value, o.label]);
      return opts.length ? field('Wert', dropdown('enum', opts.some((o) => o[0] === v) ? opts : [[v, `${v} (unverändert)`], ...opts], v, (x) => set(x, 'enum')))
        : field('Wert', h('input', { type: 'text', value: v ?? '', dataset: { p: 'enum' }, onchange: (e) => set(e.target.value.trim(), 'enum') }));
    }
    if (def.type === 'time') {
      const at = (x, i, label) => field(label, h('input', { type: 'datetime-local', step: 1, value: String(x || '').slice(0, 19), dataset: { p: `at${i}` }, onchange: (e) => {
        if (!e.target.value) return;
        const iso = `${e.target.value.length === 16 ? `${e.target.value}:00` : e.target.value}Z`;
        set(cond.op === 'between' ? v.map((old, n) => (n === i ? iso : old)) : iso, `at${i}`);
      } }), 'Weltzeit (UTC)');
      return cond.op === 'between' ? [at(v?.[0], 0, 'Von'), at(v?.[1], 1, 'Bis')] : at(v, 0, 'Zeitpunkt');
    }
    if (def.type === 'int') {
      const unit = isAmount(ev, cond) && ev === 'wave' ? testUnit(ev) : def.unit || (isAmount(ev, cond) ? SW.EV[ev].unit : '');
      const amount = isAmount(ev, cond);
      const recent = amount ? SW.state.events.filter((e) => e.ev === ev && e.amount != null).slice(0, 20) : [];
      const top = Math.max(10, ...[].concat(v).map((x) => Number(x) * 2 || 0), ...recent.map((e) => e.amount));
      const one = (i, label) => {
        const value = cond.op === 'between' ? v?.[i] : v;
        const commit = (x, p) => set(cond.op === 'between' ? [0, 1].map((n) => (n === i ? x : v[n])) : x, p);
        const range = amount ? h('input', { type: 'range', class: 'range', min: 0, max: top, value, dataset: { p: `range${i}` }, 'aria-label': `${label} als Regler`, style: { '--p': `${(value / top) * 100}%` }, onchange: (e) => commit(Number(e.target.value), `range${i}`), oninput: (e) => { paintRange(e.target); e.target.parentElement.querySelector('input[type=number]').value = e.target.value; } }) : null;
        return h('div', { class: 'field' }, h('span', null, label), h('span', { class: 'rl-amount' }, num(`num${i}`, value, (x) => commit(x, `num${i}`), { 'aria-label': label }), unit ? h('span', { class: 'muted' }, unit) : null), range);
      };
      const fits = (a) => (cond.op === 'gte' ? a >= v : cond.op === 'lte' ? a <= v : cond.op === 'between' ? a >= v[0] && a <= v[1] : cond.op === 'neq' ? a !== v : a === v);
      return [
        cond.op === 'between' ? [one(0, 'Mindestens'), one(1, 'Höchstens'), v?.[0] > v?.[1] ? warn('Mindestens darf nicht über Höchstens liegen.') : null] : one(0, 'Wert'),
        amount && recent.length ? h('p', { class: 'muted', role: 'status' }, `${recent.filter((e) => fits(e.amount)).length} von ${count(recent.length, 'letzten Ereignis', 'letzten Ereignissen')} hätten gepasst`) : null,
      ];
    }
    return field('Wert', h('input', { type: 'text', maxlength: def.type === 'id' ? 64 : 500, value: v ?? '', placeholder: 'Wert', dataset: { p: 'text' }, onchange: (e) => set(e.target.value.trim(), 'text') }));
  }

  function condPop(anchor, rule, cond) {
    const def = fieldDef(rule.ev, cond.field);
    pop(anchor, def?.label || cond.field, (api) => {
      const remove = trash('Bedingung entfernen', () => { rule.conds.splice(rule.conds.indexOf(cond), 1); api.close(); changed(); });
      if (readOnly(rule.ev, cond)) {
        return [h('p', null, 'Diese Bedingung bietet das Dashboard nicht an. Sie gilt weiter und bleibt unverändert.'),
          h('code', { class: 'rl-code' }, `${cond.field} ${cond.op} ${JSON.stringify(cond.value)}`), remove];
      }
      return [
        def.ops.length > 1 ? field('Vergleich', dropdown('op', def.ops.map((op) => [op, SW.OPS[op]]), cond.op, (op) => { cond.value = freshValue(rule.ev, def, op, cond.value); cond.op = op; api.commit('op'); })) : null,
        condControl(rule, cond, def, api),
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { const k = `cond-${rule.conds.indexOf(cond)}`; api.close(); const at = document.querySelector(`[data-k="${k}"]`); if (at) addCondPop(at, rule, cond); } }, 'Anderes Feld'),
        remove,
      ];
    });
  }

  // Häufiges als Kacheln vorn, alle übrigen Felder mit Suche und Gruppen darunter
  function addCondPop(anchor, rule, replace) {
    const fields = SW.FIELDS[rule.ev].filter((f) => !f.hidden);
    const front = fields.filter((f) => f.group === 'Häufig' || ['ctx.message', 'ctx.local_time', 'ctx.combo'].includes(f.field)).slice(0, 8);
    const take = (def) => {
      if (replace) rule.conds.splice(rule.conds.indexOf(replace), 1);
      addCondition(rule, def);
    };
    const iconFor = (f) => (f.field === SW.AMOUNT_FIELD[rule.ev] || f.type === 'int' ? 'counter' : f.type === 'id' ? 'user' : f.type === 'time' ? 'clock' : f.field.includes('message') || f.type === 'text' ? 'text' : 'sliders');
    let all = false;
    pop(anchor, replace ? 'Anderes Feld' : 'Bedingung dazu', (api) => {
      const results = h('div', { class: 'rl-fieldlist rl-scroll' });
      const search = h('input', { type: 'search', dataset: { p: 'q' }, placeholder: 'Feld suchen', 'aria-label': 'Feld suchen', oninput: () => paint() });
      const paint = () => {
        const q = search.value.trim().toLowerCase();
        const rest = fields.filter((f) => (q ? f.label.toLowerCase().includes(q) : !front.includes(f)));
        const groups = [...new Set(rest.map((f) => f.group))];
        results.replaceChildren(...(q || all ? groups.map((g) => h('div', null, h('h4', null, g), rest.filter((f) => f.group === g).map((f) => h('button', { type: 'button', class: 'rl-fieldrow', onclick: () => take(f) }, f.label)))) : []),
          ...(q && !rest.length ? [h('p', { class: 'muted' }, 'Kein Feld gefunden')] : []));
      };
      paint();
      return [
        h('div', { class: 'rl-tiles' }, front.map((f) => tile(iconFor(f), f.label, () => take(f)))),
        search,
        all ? null : h('button', { type: 'button', class: 'btn btn-quiet', dataset: { p: 'all' }, onclick: () => { all = true; api.fill('all'); } }, `Alle ${fields.length} Felder zeigen`),
        results,
      ];
    });
  }

  /* ----- Ausgänge ----- */
  const BUSY = [['fallback', 'Wenn belegt: Ersatz spielen'], ['wait', 'Wenn belegt: später Topfi']];
  const topfiLock = (ev) => (!TOPFI_EVENTS.includes(ev) ? 'Topfi gibt es nur bei Sub, verschenkten Subs und Cheer' : !SW.state.topfi?.configured ? 'Topfi ist noch nicht verbunden' : !SW.state.topfi?.enabled ? 'Topfi ist ausgeschaltet' : '');
  const outIcon = (o) => (o.kind === 'topfi' ? 'topfi' : o.kind === 'none' ? 'none' : alertOf(o.alert) ? 'alerts' : 'warning');
  let alertQuery = '';
  let alertEvent = '';

  function alertPicker(rule, selected, choose) {
    const all = [...SW.state.alerts].sort((a, b) => (b.ev === rule.ev) - (a.ev === rule.ev));
    const grid = h('div', { class: 'rl-gallery rl-scroll' });
    const tally = h('small', { class: 'muted', role: 'status' });
    const paint = () => {
      const q = alertQuery.toLowerCase();
      const hits = all.filter((a) => a.name.toLowerCase().includes(q) && (!alertEvent || a.ev === alertEvent));
      tally.textContent = `${hits.length} von ${count(all.length, 'Alert', 'Alerts')}`;
      grid.replaceChildren(...(hits.length ? hits.map((a) => h('button', { type: 'button', class: 'rl-choice', title: a.name, 'aria-pressed': String(same(selected, a.id)), onclick: () => choose(a.id) }, lazyThumb({ kind: 'alert', alert: a.id }, rule.ev), h('span', null, a.name))) : [h('p', { class: 'muted' }, 'Kein Alert gefunden')]));
    };
    paint();
    const events = [...new Set(all.map((a) => a.ev))];
    return [
      all.length >= 8 ? h('div', { class: 'rl-pair' },
        h('input', { type: 'search', value: alertQuery, placeholder: 'Alert suchen', 'aria-label': 'Alert suchen', dataset: { p: 'aq' }, oninput: (e) => { alertQuery = e.target.value; paint(); } }),
        dropdown('aev', [['', 'Alle Ereignisse'], ...events.map((k) => [k, SW.EV[k]?.label || k])], alertEvent, (x) => { alertEvent = x; paint(); }, { 'aria-label': 'Ereignis' })) : null,
      grid, tally,
    ];
  }

  const addOut = (rule, patch) => {
    const share = rule.outs.length ? Math.round(100 / (rule.outs.length + 1)) : 100;
    const pct = percent(rule);
    rule.outs.forEach((o, i) => { o.share = Math.round(pct[i] * (100 - share) / 100); });
    rule.outs.push({ share, ...patch });
  };
  const removeOut = (rule, out) => {
    const at = rule.outs.indexOf(out);
    const gone = structuredClone(out);
    const name = outName(out);
    rule.outs.splice(at, 1);
    const sum = rule.outs.reduce((n, o) => n + o.share, 0);
    if (rule.outs.length) rule.outs.forEach((o, i) => { o.share = sum ? Math.round((o.share / sum) * 100) : i ? 0 : 100; });
    if (rule.outs.length) rule.outs[0].share += 100 - rule.outs.reduce((n, o) => n + o.share, 0);
    outSel = 0;
    changed();
    removed(`Ausgang „${name}“ entfernt`, entryFor('delete', rule, [{ label: 'Ausgang', before: name, after: '' }]), onRule(rule.id, (r) => {
      const bare = ({ share, ...o }) => o;
      if (r.outs.length >= SERVER_OUTS || r.outs.some((o) => equal(bare(o), bare(gone)))) return false;
      // Neuere Anteile behalten ihr Verhältnis und machen nur Platz für den alten Anteil.
      const sum = r.outs.reduce((n, o) => n + o.share, 0);
      const rest = 100 - gone.share;
      r.outs.forEach((o) => { o.share = sum ? Math.round((o.share / sum) * rest) : 0; });
      r.outs.splice(Math.min(at, r.outs.length), 0, structuredClone(gone));
      r.outs[at || r.outs.length < 2 ? 0 : 1].share += 100 - r.outs.reduce((n, o) => n + o.share, 0); // Rundungsrest nicht auf den alten
      return true;
    }));
  };

  // out = null: neuen Ausgang anlegen
  function outPop(anchor, rule, out) {
    pop(anchor, out ? 'Was passiert' : 'Weiterer Ausgang', (api) => {
      const apply = (patch, p) => {
        if (out) {
          Object.assign(out, patch);
          if (patch.kind !== 'alert') delete out.alert;
          if (patch.kind !== 'topfi') { delete out.fallback; delete out.busy; }
        } else addOut(rule, patch);
        if (out && p) api.commit(p); else { api.close(); changed(); }
      };
      const lock = topfiLock(rule.ev);
      return [
        h('div', { class: 'rl-tiles rl-tiles-flat' },
          tile('topfi', 'Topfi spricht', () => apply({ kind: 'topfi', fallback: out?.alert ?? firstAlert(rule.ev), busy: 'fallback' }, 'topfi'), { 'aria-pressed': String(out?.kind === 'topfi'), disabled: !!lock && out?.kind !== 'topfi' }),
          tile('none', 'Nichts abspielen', () => apply({ kind: 'none' }, 'none'), { 'aria-pressed': String(out?.kind === 'none') })),
        lock ? h('small', { class: 'muted' }, lock) : null,
        out?.kind === 'topfi' ? h('div', { class: 'rl-topfi' },
          field('Ersatz-Alert', dropdown('fallback', SW.state.alerts.map((a) => [a.id, a.name]), out.fallback, (x) => { out.fallback = x; api.commit('fallback'); })),
          field('Wenn Topfi belegt ist', dropdown('busy', BUSY, out.busy || 'fallback', (x) => { out.busy = x; api.commit('busy'); }), 'Ist Topfi gerade nicht frei, springt der Ersatz ein oder Topfi kommt später dran.')) : null,
        h('h4', null, 'Alert abspielen'),
        alertPicker(rule, out?.kind === 'alert' ? out.alert : null, (id) => apply({ kind: 'alert', alert: id })),
        out && (rule.outs.length > 1 || out.extras?.length) ? extraList(rule, out, api) : null,
        out && rule.outs.length > 1 ? trash('Ausgang entfernen', () => { api.close(); removeOut(rule, out); }) : null,
      ];
    });
  }

  /* ----- Zusatzaktionen: für die ganze Weiche (extras) oder nur für einen Ausgang ----- */
  const extraChip = (x) => `${EXTRA[x.kind]?.label || x.kind}: ${summary(settings(x))}`;
  const dropExtra = (rule, owner, extra) => {
    const list = owner.extras;
    const at = list.indexOf(extra);
    list.splice(at, 1);
    changed();
    const out = rule.outs.indexOf(owner);
    removed(`Aktion „${EXTRA[extra.kind]?.label}“ entfernt`, entryFor('delete', rule, [{ label: 'Zusatzaktion', before: extraChip(extra), after: '' }]), onRule(rule.id, (r) => {
      const target = out < 0 ? r : r.outs[out];
      if (!target || (target.extras || []).some((x) => equal(x, extra))) return false;
      (target.extras ||= []).splice(at, 0, structuredClone(extra));
      return true;
    }));
  };
  function extraControls(rule, extra, api) {
    const ev = rule.ev;
    const x = settings(extra);
    const save = (patch, p) => { Object.assign(x, patch); x.text = x.kind === 'chat' ? x.text : summary(x); api.commit(p); };
    if (x.kind === 'chat') {
      return [template('chat', x.text || '', (text) => { x.text = text; changed(); }, { ev: SW.placeholderEvent(ev, rule.conds), placeholder: 'Danke, {name}!' }),
        h('small', { class: 'muted' }, 'Nachrichten mit Sperrbegriffen bleiben leer.'),
        x.mode === 'claude' || x.max_chars || x.reply_to_trigger != null ? h('small', { class: 'muted' }, `Nur über den Server einstellbar: ${[x.mode === 'claude' ? 'Antwort von Claude' : '', x.max_chars ? `höchstens ${x.max_chars} Zeichen` : '', x.reply_to_trigger != null ? `als Antwort: ${x.reply_to_trigger ? 'Ja' : 'Nein'}` : ''].filter(Boolean).join(', ')}`) : null];
    }
    if (x.kind === 'counter') {
      const names = [...new Set([x.counter, ...counterNames().filter(Boolean)])];
      const auto = x.delta === '{amount}';
      const create = h('input', { type: 'text', maxlength: 50, dataset: { p: 'newc' }, 'aria-label': 'Name des neuen Zählers', placeholder: 'Name des neuen Zählers' });
      const failed = h('p', { class: 'rl-warnline rl-reserve', role: 'status' });
      return [field('Zähler', dropdown('counter', names.map((n) => [n, counterLabel(n)]), x.counter, (v) => save({ counter: v }, 'counter'))),
        h('form', { class: 'rl-addline', onsubmit: (e) => {
          e.preventDefault();
          const n = create.value.trim();
          if (!n) { failed.textContent = 'Gib einen Namen für den Zähler ein.'; return; }
          if (names.some((x) => x.toLowerCase() === n.toLowerCase())) { failed.textContent = 'Diesen Namen gibt es schon.'; return; }
          SW.whenLive('save', () => { const key = SW.counterKey(n); SW.state.counters.push({ id: key, key, name: n, value: 0 }); SW.changed('counters'); save({ counter: key }, 'counter'); });
        } }, create, h('button', { type: 'submit', class: 'btn' }, 'Anlegen')),
        failed,
        // R-193: wie heute „um 1“, eigener Wert (beginnt bei 2) oder die Menge
        seg('Schrittweite', [['one', 'um 1'], ['own', 'Eigener Wert'], ['amount', 'Menge des Ereignisses', AMOUNT_DELTA.includes(ev) || auto ? '' : 'Nur bei Cheer, Bits, verschenkten Subs und Raid']], auto ? 'amount' : x.delta === 1 ? 'one' : 'own', (v, p) => save({ delta: v === 'amount' ? '{amount}' : v === 'own' ? 2 : 1 }, p)),
        auto || x.delta === 1 ? null : field('Ändern um', num('delta', x.delta, (v) => save({ delta: Math.max(-1e6, Math.min(1e6, v)) || 1 }, 'delta'), { min: -1e6, max: 1e6 }))];
    }
    if (x.kind === 'obs') {
      const list = [...new Set([x.scene, ...scenes()])];
      return [field('Szene', dropdown('scene', list.map((n) => [n, n]), x.scene, (v) => save({ scene: v }, 'scene'))),
        scenes().length ? null : h('small', { class: 'muted' }, 'Szenen lassen sich hier über „Andere Szene …“ eintragen.'),
        field('Andere Szene', h('input', { type: 'text', maxlength: 80, dataset: { p: 'other' }, placeholder: 'Name wie in OBS', onchange: (e) => { if (e.target.value.trim()) save({ scene: e.target.value.trim() }, 'other'); } })),
        x.return_scene || x.return_after_ms != null ? h('small', { class: 'muted' }, `Nur über den Server einstellbar: zurück zu „${x.return_scene || '?'}“ nach ${x.return_after_ms ?? 0} ms`) : null];
    }
    if (x.kind === 'webhook') {
      const targets = webhookTargets();
      const options = [...new Set([x.target, ...targets].filter(Boolean))].map((n) => [n, n]);
      return [field('Discord-Ziel', dropdown('target', options.length ? options : [['', 'Kein gespeichertes Ziel vorhanden']], x.target || '', (v) => save({ target: v }, 'target')), targets.length ? null : 'Wähle ein gespeichertes Discord-Ziel aus.'),
        template('message', x.message || '', (message) => { x.message = message; x.text = summary(x); changed(); }, { ev: SW.placeholderEvent(ev, rule.conds), max: 1000 })];
    }
    return field('Trotzdem mitzählen in', dropdown('countas', [['', 'Nicht zählen'], ...[...new Set([x.count_as, ...counterNames()])].filter(Boolean).map((n) => [n, n])], x.count_as || '', (v) => save({ count_as: v || null }, 'countas')));
  }
  function extraPop(anchor, rule, owner, extra) {
    pop(anchor, EXTRA[extra.kind]?.label || extra.kind, (api) => [
      EXTRA[extra.kind] ? extraControls(rule, extra, api) : h('code', { class: 'rl-code' }, JSON.stringify(extra)),
      trash('Aktion entfernen', () => { api.close(); dropExtra(rule, owner, extra); }),
    ]);
  }
  const extraTiles = (rule, owner, done) => h('div', { class: 'rl-tiles' }, Object.entries(EXTRA).map(([kind, x]) => tile(x.icon, x.label, () => {
    const extra = settings(kind === 'chat' ? { kind, text: 'Danke, {name}!' } : kind === 'counter' ? { kind, counter: counterNames()[0] || 'zaehler', delta: 1, text: '' } : kind === 'obs' ? { kind, scene: scenes()[0] || 'Jubel', text: '' } : kind === 'webhook' ? { kind, target: webhookTargets()[0], message: '{name}', text: '' } : { kind, count_as: null, text: '' });
    if (kind !== 'chat') extra.text = summary(extra);
    (owner.extras ||= []).push(extra);
    done(extra);
  })));
  function extraList(rule, out, api) {
    const list = out.extras || [];
    return h('div', { class: 'rl-outextras' }, h('h4', null, `Nur bei diesem Ausgang (${list.length} von ${MAX.extras})`),
      list.map((x) => h('button', { type: 'button', class: 'rl-fieldrow', onclick: () => { const at = document.querySelector(`[data-k="out-${rule.outs.indexOf(out)}"]`); api.close(); if (at) extraPop(at, rule, out, x); } }, extraChip(x))),
      list.length < MAX.extras ? extraTiles(rule, out, () => api.commit('topfi')) : h('small', { class: 'muted' }, 'Höchstens 8 Zusatzaktionen je Ausgang'));
  }
  function addExtraPop(anchor, rule) {
    pop(anchor, 'Zusätzlich jedes Mal', () => [h('small', { class: 'muted' }, 'Läuft immer mit, spielt nichts ab.'), extraTiles(rule, rule, (extra) => {
      closePop?.(); closePop = null; changed();
      const next = document.querySelector(`[data-k="extra-${rule.extras.indexOf(extra)}"]`);
      if (next) extraPop(next, rule, rule, extra);
    })]);
  }

  /* ----- Pause ----- */
  const UNITS = [[1, 'Sek'], [60, 'Min'], [3600, 'Std'], [86400, 'Tage']];
  let pauseUnit = null;
  function pausePop(anchor, rule) {
    pauseUnit = null;
    pop(anchor, 'Pause danach', (api) => {
      const floor = rule.ev === 'chat' ? 5 : 0; // Chat braucht mindestens 5 Sekunden
      const unit = pauseUnit ?? [...UNITS].reverse().find(([u]) => rule.pause && rule.pause % u === 0)?.[0] ?? 1;
      const set = (seconds, p) => { rule.pause = Math.max(floor, Math.min(86400, seconds)); api.commit(p); };
      return [
        h('div', { class: 'rl-presets' }, [[0, 'Keine'], [60, '1 Min'], [3600, '1 Std'], [86400, '1× pro Tag']].map(([p, label]) => h('button', { type: 'button', class: 'chip', 'aria-pressed': String(rule.pause === p), disabled: p < floor, dataset: { p: `p${p}` }, onclick: () => { pauseUnit = null; set(p, `p${p}`); } }, label))),
        h('div', { class: 'rl-pair' },
          field('Eigene Pause', h('input', { type: 'number', min: 1, step: 'any', value: rule.pause ? rule.pause / unit : '', dataset: { p: 'own' }, onchange: (e) => { if (Number(e.target.value) > 0) set(Math.round(Number(e.target.value) * unit), 'own'); } })),
          field('Einheit', dropdown('unit', UNITS, unit, (x) => { pauseUnit = Number(x); api.fill('unit'); }))),
        h('small', { class: 'muted' }, floor ? 'Bei Chatnachrichten sind es mindestens 5 Sekunden, höchstens 1 Tag.' : 'Höchstens 1 Tag (86 400 Sekunden).'),
        h('div', { class: 'field' }, h('span', null, 'Die Pause gilt'), seg('Pause gilt', [['all', 'Für alle', rule.pause ? '' : 'Erst mit Pause wählbar'], ['user', 'Pro Zuschauer', rule.pause ? '' : 'Erst mit Pause wählbar']], rule.scope || 'all', (x, p) => { rule.scope = x; api.commit(p); })),
      ];
    });
  }

  /* ----- Anteile: je Ausgang eine Zeile, darüber der Balken mit Griffen ----- */
  const previewBody = (rule, out) => [thumb(out, rule.ev), h('span', { class: 'muted rl-clip' }, rule.ownText ? `Eigener Text: ${rule.ownText}` : outName(out))];
  const preview = (rule, i, row) => {
    if (outSel === i) return;
    outSel = i;
    for (const li of row.parentElement.children) li.classList.toggle('rl-sel', li === row);
    row.closest('.rl-bench')?.querySelector('.rl-preview')?.replaceChildren(...previewBody(rule, rule.outs[i]));
  };
  const tone = (o, i) => (o.kind === 'none' ? 'rl-seg-none' : `rl-seg-${i % 8}`); // acht Farben im Kreis, Nachbarn bleiben verschieden
  function shareRows(rule) {
    const pct = rule.outs.map((o) => o.share || 0);
    const sum = pct.reduce((a, b) => a + b, 0);
    const bar = h('div', { class: 'rl-bar' });
    const segs = rule.outs.map((o, i) => h('span', { class: `rl-seg ${tone(o, i)}`, title: outName(o) }, h('span', null, outName(o))));
    const inputs = rule.outs.map((o, i) => h('input', { type: 'number', min: 0, max: 100, step: 1, value: pct[i], dataset: { k: `share-${i}` }, 'aria-label': `Anteil ${outName(o)} in Prozent`, onchange: (e) => {
      // Rest im bisherigen Verhältnis auf die anderen verteilen, Summe bleibt 100
      const val = Math.max(0, Math.min(100, Math.round(Number(e.target.value)) || 0));
      const others = sum - pct[i];
      rule.outs.forEach((out, n) => { out.share = n === i ? val : others ? Math.round((pct[n] / others) * (100 - val)) : Math.round((100 - val) / (pct.length - 1)); });
      // Rundungsrest von hinten verteilen, ohne einen Anteil unter 0 zu drücken
      let rest = 100 - rule.outs.reduce((a, o2) => a + o2.share, 0);
      for (let n = rule.outs.length - 1; rest && n >= 0; n -= 1) {
        if (n === i) continue;
        const next = Math.max(0, rule.outs[n].share + rest);
        rest -= next - rule.outs[n].share;
        rule.outs[n].share = next;
      }
      wantFocus = `share-${i}`;
      changed();
    } }));
    const handles = [];
    const label = () => segs.forEach((el, i) => {
      const span = el.firstChild;
      for (const text of [outName(rule.outs[i]), `${pct[i]} %`, '']) {
        span.textContent = text;
        if (span.offsetWidth <= el.clientWidth) break; // nur was ganz hineinpasst
      }
    });
    // Zwischen schmalen Feldern kein Griffbalken (Tastatur bleibt, die Zahlenfelder genügen)
    const narrow = () => handles.forEach((el, i) => el.classList.toggle('rl-narrow', Math.min(segs[i].clientWidth, segs[i + 1].clientWidth) < 24));
    const fit = () => { label(); narrow(); };
    new ResizeObserver(fit).observe(bar);
    const paint = () => {
      let at = 0;
      segs.forEach((el, i) => { el.style.flexGrow = pct[i]; inputs[i].value = pct[i]; });
      requestAnimationFrame(fit);
      handles.forEach((el, i) => { at += pct[i]; el.style.left = `${at}%`; el.setAttribute('aria-valuenow', pct[i]); });
    };
    const shift = (i, left) => {
      const pair = pct[i] + pct[i + 1];
      pct[i] = Math.max(0, Math.min(pair, Math.round(left)));
      pct[i + 1] = pair - pct[i];
      paint();
    };
    const commit = (i) => { rule.outs.forEach((o, n) => { o.share = pct[n]; }); wantFocus = `handle-${i}`; changed(); };
    segs.at(-1)?.classList.add('rl-seg-last');
    bar.append(...segs);
    rule.outs.slice(1).forEach((_, i) => {
      const handle = h('span', { class: 'rl-handle', role: 'slider', tabindex: 0, dataset: { k: `handle-${i}` }, 'aria-label': `Grenze zwischen ${outName(rule.outs[i])} und ${outName(rule.outs[i + 1])}`, 'aria-valuemin': 0, 'aria-valuemax': 100,
        onkeydown: (e) => {
          const step = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 }[e.key];
          if (!step && e.key !== 'Home' && e.key !== 'End') return;
          e.preventDefault();
          shift(i, e.key === 'Home' ? 0 : e.key === 'End' ? 100 : pct[i] + (e.shiftKey ? step / 5 : step));
          commit(i);
        },
        onpointerdown: (e) => {
          e.preventDefault();
          handle.setPointerCapture(e.pointerId);
          handle.onpointermove = (ev) => { const box = bar.getBoundingClientRect(); shift(i, ((ev.clientX - box.left) / box.width) * 100 - pct.slice(0, i).reduce((a, b) => a + b, 0)); };
          handle.onpointerup = () => { handle.onpointermove = null; commit(i); };
        } });
      handles.push(handle);
      bar.append(handle);
    });
    paint();
    const table = rule.outs.length >= 5;
    return h('div', { class: 'rl-shares' }, bar,
      h('ul', { class: `rl-share-rows${table ? ' rl-table' : rule.outs.length > 3 ? ' rl-many' : ''}` }, rule.outs.map((o, i) => h('li', { class: outSel === i ? 'rl-sel' : '', onpointerenter: (e) => preview(rule, i, e.currentTarget), onfocusin: (e) => preview(rule, i, e.currentTarget) },
        h('span', { class: `rl-key ${tone(o, i)}` }),
        block(`out-${i}`, outIcon(o), `${outName(o)}${o.extras?.length ? ` · +${o.extras.length} Aktion${o.extras.length > 1 ? 'en' : ''}` : ''}`, (e) => outPop(e.currentTarget, rule, o), 'rl-block-out'),
        h('label', { class: 'rl-pct' }, inputs[i], '%'),
        table ? h('button', { type: 'button', class: 'icon-btn', dataset: { k: `drop-${i}` }, 'aria-label': `Ausgang „${outName(o)}“ entfernen`, title: 'Ausgang entfernen', onclick: () => removeOut(rule, o) }, icon('close', 16)) : null))));
  }
  // Gleichverteilung und Summenfehler stehen oben bei „dann“, nicht unter der Liste
  const evenOut = (rule) => [
    h('button', { type: 'button', class: 'btn btn-quiet rl-even', dataset: { k: 'even' }, onclick: () => { const each = Math.floor(100 / rule.outs.length); rule.outs.forEach((o, i) => { o.share = each + (i < 100 - each * rule.outs.length ? 1 : 0); }); wantFocus = 'even'; changed(); } }, 'Gleichmäßig verteilen'),
  ];

  // Solange Ausgänge unter der stehenden Zeile liegen, sagt sie rechts, wie viele; ein Klick rollt weiter.
  const hiddenRows = (hint) => {
    const top = hint.closest('.rl-addrow').getBoundingClientRect().top;
    return [...hint.closest('.rl-part').querySelectorAll('.rl-share-rows > li')].filter((li) => li.getBoundingClientRect().bottom > top + 1);
  };
  const countBelow = () => {
    for (const hint of document.querySelectorAll('.rl-below')) {
      const n = hiddenRows(hint).length;
      const row = hint.closest('.rl-addrow');
      // Am Ende verschwindet der Knopf: ein Fokus darauf geht an den letzten Ausgang
      if (!n && document.activeElement === hint) [...row.parentElement.querySelectorAll('.rl-share-rows button')].at(-1)?.focus({ preventScroll: true });
      row.classList.toggle('rl-over', n > 0);
      hint.textContent = `noch ${n}`;
      hint.setAttribute('aria-label', `noch ${n} Ausgänge darunter, weiterrollen`);
      hint.style.visibility = n ? 'visible' : 'hidden';
    }
  };
  document.addEventListener('scroll', countBelow, { capture: true, passive: true });
  window.addEventListener('resize', countBelow);
  const belowHint = () => {
    requestAnimationFrame(countBelow);
    return h('button', { type: 'button', class: 'rl-below', style: { visibility: 'hidden' }, onclick: (e) => hiddenRows(e.currentTarget)[0]?.scrollIntoView({ block: 'center' }) });
  };

  /* ----- Selten Gebrauchtes hinter einer Kachel ----- */
  const PRIORITY = [['normal', 'Der Reihe nach'], ['first', 'Vor den normalen Alerts']];
  const VIEWER = [['alert', 'Vorlesen, wenn im Alert an'], ['always', 'Immer vorlesen'], ['never', 'Nie vorlesen']];
  const giftHints = (rule) => {
    const names = [...new Set(rule.conds.filter((c) => !SW.FIELDS.gift.some((f) => f.field === c.field)).map((c) => fieldDef('sub', c.field)?.label).filter(Boolean))].map((n) => `„${n}“`);
    return [h('small', { class: 'muted' }, '{event} passt sich dem Ereignis an, {months} ist bei verschenkten Subs leer.'),
      names.length ? warn(`Diese Regel trifft bei verschenkten Subs nie zu, weil ${names.length === 1 ? `${names[0]} nur bei Subs vorkommt` : `${names.slice(0, -1).join(', ')} und ${names.at(-1)} nur bei Subs vorkommen`}.`) : null];
  };
  function moreBlocks(rule) {
    // ownText != null: auch ein importierter leerer Text ersetzt den Haupttext
    const differs = [(rule.priority || 'normal') !== 'normal', (rule.viewerText || 'alert') !== 'alert', rule.ownText != null, !!rule.gifts].filter(Boolean).length;
    const toggle = h('button', { type: 'button', class: `rl-block rl-more${moreOpen ? ' rl-on' : ''}`, dataset: { k: 'more' }, 'aria-expanded': String(moreOpen), onclick: () => { moreOpen = !moreOpen; wantFocus = 'more'; redraw(); } },
      h('span', null, moreOpen ? 'Weniger einstellen' : 'Mehr einstellen'), differs ? h('b', null, `${differs} geändert`) : null);
    if (!moreOpen) return [toggle];
    const set = (key, value, p) => { rule[key] = value; wantFocus = p; changed(); };
    return [toggle, h('div', { class: 'rl-morebox' },
      h('div', { class: 'field' }, h('span', null, 'Wenn mehrere Alerts warten'), seg('Wenn mehrere Alerts warten', PRIORITY, rule.priority || 'normal', (v, p) => set('priority', v, p))),
      field('Nachricht des Zuschauers', dropdown('viewer', VIEWER, rule.viewerText || 'alert', (v) => set('viewerText', v, 'viewer'), { dataset: { k: 'viewer' } }), `Ob der Alert spricht, stellst du in den Alert-Einstellungen ein.${rule.outs.some((o) => o.kind === 'topfi') ? ' Gilt nicht, wenn Topfi spricht.' : ''}`),
      h('div', { class: 'field rl-own' }, h('span', null, 'Eigener Text für diese Regel'),
        template('own', rule.ownText || '', (t) => { rule.ownText = t || null; SW.changed('rules'); }, { ev: SW.placeholderEvent(rule.ev, rule.conds), placeholder: 'Leer = Text aus dem Alert', alert: true }),
        h('small', { class: 'muted' }, 'Leer = Text aus dem Alert. Gilt für Anzeige und Stimme. KI-Text hat Vorrang.')),
      rule.ev === 'sub' && rule.legacy ? h('label', { class: 'rl-real' }, h('input', { type: 'checkbox', disabled: true }), h('span', null, 'Gilt auch für verschenkte Subs', h('small', { class: 'muted rl-block-why' }, 'Geht hier nicht: die Umstellungsregel gilt nur für Verlängerungen.'))) : null,
      rule.ev === 'sub' && !rule.legacy ? h('label', { class: 'rl-real' }, h('input', { type: 'checkbox', checked: !!rule.gifts, dataset: { k: 'gifts' }, onchange: (e) => set('gifts', e.target.checked, 'gifts') }), h('span', null, 'Gilt auch für verschenkte Subs')) : null,
      rule.ev === 'sub' && rule.gifts ? giftHints(rule) : null)];
  }

  const SENTENCE = { test: ['Wenn ein', 'kommt'], gift: ['Wenn jemand', 'verschenkt'], bits: ['Wenn', 'kommen'], points: ['Wenn', 'eingelöst werden'], chat: ['Wenn eine', 'kommt'], wave: ['Wenn eine', 'kommt'], shoutout: ['Wenn ein', 'startet'], shoutoutin: ['Wenn ein', 'ankommt'], hype: ['Wenn ein', 'startet'], hyperun: ['Wenn ein', 'läuft'], hypeend: ['Wenn ein', 'endet'] };
  const subjectLabel = (ev) => ({ hype: 'Hype Train', hyperun: 'Hype Train', hypeend: 'Hype Train', shoutout: 'Shoutout', shoutoutin: 'Shoutout' }[ev] || SW.EV[ev].label);

  // Nach einem Test zeigt jede Bedingung, ob sie wahr war.
  const condBlock = (rule, c, i) => {
    const ev = rule.ev;
    const tested = run?.done && run.ev === ev ? (holds(rule, c, evalValues(ev)) ? 'wahr' : 'falsch') : '';
    const name = tested ? (tested === 'wahr' ? 'check' : 'close') : c.field.startsWith('ctx.category') ? 'sliders' : readOnly(ev, c) ? 'lock' : c.field === 'ctx.local_time' ? 'clock' : isUser(fieldDef(ev, c.field)) ? 'user' : isAmount(ev, c) || fieldDef(ev, c.field)?.type === 'int' ? 'counter' : 'text';
    return block(`cond-${i}`, name, `${condText(ev, c)}${tested ? `: ${tested}` : ''}`, (e) => condPop(e.currentTarget, rule, c));
  };

  function workbench(rule) {
    const ev = rule.ev;
    const clause = (word, ...kids) => h('div', { class: 'rl-clause' }, h('span', { class: 'rl-word' }, word), h('div', { class: 'rl-blocks' }, kids));
    const [lead, verb] = SENTENCE[ev] || ['Wenn ein', 'kommt'];
    const condReason = rule.conds.length >= maxConds(ev) ? `höchstens ${maxConds(ev)}` : '';
    const outReason = rule.outs.length >= MAX.outs ? `höchstens ${MAX.outs}` : '';
    const extraReason = rule.extras.length >= MAX.extras ? `höchstens ${MAX.extras}` : '';
    const addCond = () => addBtn('add-cond', 'Bedingung hinzufügen', (e) => addCondPop(e.currentTarget, rule), condReason);
    const addOutput = () => addBtn('add-out', rule.outs.length ? 'Weiterer Ausgang' : 'Alert wählen', (e) => outPop(e.currentTarget, rule, null), outReason);
    const addExtra = () => addBtn('add-extra', 'Aktion hinzufügen', (e) => addExtraPop(e.currentTarget, rule), extraReason);
    // Bei vielen Einträgen bleibt das „+“ am unteren Rand stehen, solange sein Teil zu sehen ist
    const part = (long, body, add) => h('div', { class: 'rl-part' }, body, long && add ? h('div', { class: 'rl-addrow' }, add) : null);
    if (!rule.outs[outSel]) outSel = 0;
    const shown = rule.outs[outSel];
    const chips = [rule.fixed ? 'fest' : '', rule.on === false ? 'ausgeschaltet' : '', rule.gifts ? 'auch Geschenke' : '', personal(rule) ? 'Persönlich' : '', rule.legacy ? 'Umstellung' : ''].filter(Boolean);
    return h('section', { class: 'panel rl-bench', 'aria-label': 'Werkbank' },
      h('div', { class: 'rl-bench-head' },
        rule.fixed
          ? h('h2', null, 'Sonst')
          : h('input', { class: 'rl-name-input', type: 'text', maxlength: 80, placeholder: 'Name der Regel', value: rule.name, dataset: { k: 'name' }, 'aria-label': 'Name der Weiche', onchange: (e) => { rule.name = e.target.value.trim(); changed(); } }),
        chips.map((c) => h('span', { class: 'chip' }, c)),
        h('button', { type: 'button', class: 'rl-history rl-checkone', dataset: { k: 'check-one' }, 'aria-haspopup': 'dialog', onclick: (e) => checkPop(e.currentTarget, rule) }, 'Diese Weiche testen'),
        h('a', { class: 'rl-history', href: `#changes?kind=rule&name=${encodeURIComponent(rule.fixed ? 'Sonst' : rule.name)}` }, 'Frühere Stände')),
      notes(rule),
      rule.legacy ? h('p', { class: 'muted' }, `Aus der Umstellung: alle Verlängerungen. ${LOCK.legacy}.`) : null,
      rule.fixed ? h('p', { class: 'muted' }, `Immer, wenn keine Regel darüber passt. ${LOCK.fixed}.`) : null,
      h('div', { class: 'rl-bench-body' },
        h('div', { class: 'rl-sentence-col' },
          clause(lead,
            rule.fixed
              ? h('span', { class: 'rl-block rl-static', dataset: { ev } }, badge(ev, 16), h('span', null, subjectLabel(ev)))
              : h('button', { type: 'button', class: 'rl-block rl-ev', dataset: { ev, k: 'ev' }, 'aria-haspopup': 'dialog', title: 'Auf andere Linie verlegen', onclick: (e) => pop(e.currentTarget, 'Auf andere Linie verlegen', (api) => evTiles(ev, (next) => {
                api.close();
                if (next === ev || !room(next)) return;
                SW.state.rules.splice(SW.state.rules.indexOf(rule), 1);
                rule.ev = next;
                // Bedingungen, die es auf der neuen Linie nicht gibt, fallen weg und sind zurückholbar
                const lost = rule.conds.filter((c) => !fieldDef(next, c.field));
                rule.conds = rule.conds.filter((c) => fieldDef(next, c.field));
                place(rule, movableOf(next), 0);
                changed();
                select(next, rule.id);
                if (lost.length) removed(`${lost.length} Bedingung${lost.length > 1 ? 'en passen' : ' passt'} nicht zu ${SW.EV[next].label}`, entryFor('delete', rule, [{ label: 'Bedingungen', before: lost.map((c) => condText(ev, c)).join(' und '), after: '' }]), onRule(rule.id, (r) => {
                  if (r.ev !== next) return false;
                  SW.state.rules.splice(SW.state.rules.indexOf(r), 1);
                  r.ev = ev;
                  r.conds.push(...structuredClone(lost));
                  place(r, movableOf(ev), 0);
                  select(ev, r.id);
                  return true;
                }));
              })) }, badge(ev, 16), h('span', null, subjectLabel(ev))),
            h('span', { class: 'rl-join' }, verb)),
          rule.fixed
            ? clause('und', h('span', { class: 'rl-join' }, 'keine Weiche davor passt,'))
            : part(rule.conds.length > 3, clause('und', h('div', { class: 'rl-conds' }, rule.conds.map((c, i) => h('span', { class: 'rl-cell' }, h('span', { class: 'rl-join', 'aria-hidden': i ? null : 'true' }, i ? 'und' : ''), condBlock(rule, c, i))),
              rule.conds.length > 3 ? null : addCond())), rule.conds.length > 3 ? addCond() : null),
          part(rule.outs.length > 3, rule.outs.length > 1
            ? [clause('dann', h('span', { class: 'rl-join' }, `zufällig eines von ${rule.outs.length}`), evenOut(rule), rule.outs.length > 3 ? null : addOutput()), shareRows(rule)]
            : clause('dann', shown ? [block('out-0', outIcon(shown), outName(shown), (e) => outPop(e.currentTarget, rule, shown), 'rl-block-out'), h('span', { class: 'rl-join' }, '100 %')] : null, addOutput()),
          rule.outs.length > 3 ? [addOutput(), belowHint()] : null),
          part(rule.extras.length > 3, clause('dazu',
            rule.extras.map((x, i) => block(`extra-${i}`, EXTRA[x.kind]?.icon || 'bolt', extraChip(x), (e) => extraPop(e.currentTarget, rule, rule, x))),
            rule.extras.length > 3 ? null : addExtra()), rule.extras.length > 3 ? addExtra() : null),
          clause('danach', block('pause', 'clock', pauseText(rule.pause, rule.scope), (e) => pausePop(e.currentTarget, rule))),
          clause('', moreBlocks(rule))),
        h('div', { class: 'rl-preview' }, run?.done && run.ev === ev && !rule.conds.every((c) => holds(rule, c, evalValues(ev))) ? h('span', { class: 'muted' }, 'Die Bedingungen treffen nicht zu.') : shown ? previewBody(rule, shown) : null,
          run?.done && run.ev === ev && shown?.kind === 'topfi' ? h('span', { class: 'muted' }, 'Topfi spielt diesen Alert.') : null)));
  }

  /* ---------- „Regel daraus anlegen“ aus dem Ereignisprotokoll ---------- */
  const userFieldOf = (ev) => SW.FIELDS[ev].find((f) => f.type === 'id' && !f.hidden && f.group === 'Häufig');
  // „Regel anlegen“ auf einer Liste: die Liste sagt nichts über das Ereignis, darum zuerst die Linie wählen.
  function chooseLine(listId) {
    history.replaceState(null, '', '#rules');
    const list = listOf(listId);
    if (!list) return;
    const close = SW.dialog({
      title: `Regel für „${list.name}“: Welche Linie?`,
      body: h('div', { class: 'rl-pop' }, h('div', { class: 'rl-tiles rl-tiles-ev' }, families().flatMap((f) => f.kinds).filter(userFieldOf).map((ev) =>
        h('button', { type: 'button', class: 'rl-tile', dataset: { ev }, onclick: () => { close(); SW.go('rules', { ev, new: 1, list: list.id, line: ev }); } },
          badge(ev, 18), h('span', null, SW.EV[ev].label))))),
      actions: [{ label: 'Abbrechen' }],
    });
    document.querySelector('.sw-dialog .rl-tile')?.focus();
  }
  function draftFrom(params) {
    const ev = params.ev;
    if (!insertRule(ev, movableOf(ev).length)) return;
    const list = movableOf(ev);
    const rule = list[list.length - 1];
    if (!rule) return;
    if (listOf(params.list)) {
      rule.conds = [{ field: userFieldOf(ev).field, op: 'in_list', value: { list_id: listOf(params.list).id } }];
      changed();
      history.replaceState(null, '', href(ev, rule.id));
      params.rule = String(rule.id);
      delete params.new;
      return;
    }
    const picks = [];
    const amountField = fieldDef(ev, SW.AMOUNT_FIELD[ev]);
    if (amountField && Number(params.amount) > 0) picks.push({ field: amountField.field, op: 'gte', value: Number(params.amount) });
    const userField = userFieldOf(ev);
    if (userField && params.user) picks.push({ field: userField.field, op: 'in', value: [params.user] });
    drafts[rule.id] = picks;
    rule.conds = picks.slice(0, 1);
    history.replaceState(null, '', href(ev, rule.id));
    params.rule = String(rule.id);
    delete params.new;
  }
  const draftPanel = (rule) => (drafts[rule.id]?.length ? h('fieldset', { class: 'rl-draft' }, h('legend', null, 'Aus dem Ereignis übernehmen'), drafts[rule.id].map((c) => h('label', null,
    h('input', { type: 'checkbox', checked: rule.conds.some((x) => x.field === c.field), dataset: { k: `draft-${c.field}` }, onchange: (e) => {
      rule.conds = rule.conds.filter((x) => x.field !== c.field);
      if (e.target.checked) rule.conds.push(c);
      wantFocus = `draft-${c.field}`;
      changed();
    } }), condText(rule.ev, c)))) : null);

  /* ---------- Follow-Welle: Kanal-Einstellung, eigener Entwurf „Follow-Welle“ (src/channel/admin.ts) ---------- */
  const WAVE = [['threshold', 1000, 'Follows, ab denen mehr eine Welle sind'], ['window_s', 3600, 'Zeitfenster in Sekunden']];
  const waveError = (key, max) => {
    const n = SW.state.followWave[key];
    return Number.isInteger(n) && n >= 1 && n <= max ? '' : `${key === 'threshold' ? 'Follows' : 'Sekunden'}: ganze Zahl von 1 bis ${SW.num(max)}.`;
  };
  const waveErrors = () => WAVE.map(([key, max]) => waveError(key, max)).filter(Boolean);
  SW.on('change', () => SW.invalid('followWave', SW.state.dirty.has('followWave') && waveErrors().length > 0));
  function waveSetting() {
    const input = ([key, max, label]) => h('input', {
      type: 'number', min: 1, max, step: 1, inputmode: 'numeric', value: SW.state.followWave[key] ?? '', 'aria-label': label,
      'aria-invalid': waveError(key, max) ? 'true' : null, 'aria-describedby': 'rl-wave-error', dataset: { k: `wave-${key}` },
      onchange: (e) => {
        SW.state.followWave = { ...SW.state.followWave, [key]: e.target.value === '' ? null : Number(e.target.value) };
        run = null; runToken++;
        SW.changed('followWave');
      },
    });
    return h('section', { class: 'rl-wave', 'aria-label': 'Follow-Welle' },
      h('p', null, 'Eine Welle beginnt bei mehr als ', input(WAVE[0]), ' Follows in ', input(WAVE[1]), ' Sekunden.'),
      h('p', { class: 'muted' }, 'Während der Welle lösen einzelne Follows nichts aus, danach kommt ein Alert für alle weiteren.'),
      h('p', { class: 'rl-wave-error', id: 'rl-wave-error', role: 'alert' }, waveErrors().join(' ')));
  }

  /* ---------- Linienansicht ---------- */
  function lineView(root, params) {
    const ev = params.ev === 'resub' ? 'sub' : params.ev;
    if (params.new) draftFrom({ ...params, ev });
    const family = familyOf(ev);
    const holder = h('div', { class: 'rl rl-view', dataset: { ev } });
    root.append(holder);
    const paint = () => {
      const list = rulesOf(ev);
      const movable = list.filter((r) => !pinned(r));
      const wanted = new URLSearchParams(location.hash.split('?')[1] || '').get('rule');
      const selected = list.find((r) => same(r.id, wanted ?? params.rule)) || list[0];
      const asKey = `${selected?.id}:${!!selected?.gifts}`;
      if (asKey !== testAsKey) { if (testAsKey.split(':')[0] !== String(selected?.id)) force = ''; testAsKey = asKey; testAs = 'sub'; }
      const focused = holder.contains(document.activeElement) ? document.activeElement : null;
      const active = wantFocus || focused?.dataset.k;
      const caret = focused?.selectionStart;
      const y = scrollY;
      const full = list.length >= MAX.rules;
      holder.replaceChildren(
        h('nav', { class: 'rl-switcher', 'aria-label': 'Linien' },
          h('a', { class: 'rl-back', href: '#rules' }, h('span', null, 'Linienplan')),
          families().map((f) => h('a', { href: href(f.kinds[0]), dataset: { ev: f.kinds[0], k: `sw-${f.key}` }, title: f.label, 'aria-current': f === family ? 'page' : null }, badge(f.kinds[0], 16), h('span', null, f.label)))),
        h('header', { class: 'rl-head rl-line-head' },
          h('h1', null, `Linie ${family.label}`),
          family.kinds.length > 1 ? h('div', { class: 'sw-tabs rl-tracks', role: 'group', 'aria-label': 'Gleis' }, family.kinds.map((k) => h('button', { type: 'button', 'aria-pressed': String(k === ev), dataset: { k: `track-${k}` }, onclick: () => SW.go('rules', { ev: k }) }, SW.EV[k].label))) : null,
          testBar(ev, selected)),
        ev === 'wave' ? waveSetting() : '',
        h('div', { class: 'rl-split' },
          h('div', { class: 'rl-left' },
            h('div', { class: 'rl-linetools' },
              lineState(busy() ? LOCK.busy : unsaved() ? 'Overlay spielt den gespeicherten Stand' : `${movable.length} ${movable.length === 1 ? 'Weiche' : 'Weichen'}, von oben geprüft`),
              movable.length >= 8 ? h('input', { type: 'search', value: lineQuery, placeholder: 'Suchen', 'aria-label': 'Weichen dieser Linie suchen', dataset: { k: 'line-q' }, oninput: (e) => { if (!lineQuery) lineMin = document.querySelector('.rl-line-v')?.offsetHeight || 0; lineQuery = e.target.value.toLowerCase(); paint(); const line = document.querySelector('.rl-line-v'); if (line && lineQuery) line.style.minHeight = `${lineMin}px`; } }) : null,
              h('button', { type: 'button', class: 'btn', dataset: { k: 'new' }, disabled: full, title: full ? `Höchstens ${MAX.rules} Regeln je Ereignis, „Sonst“ zählt mit` : null, onclick: () => insertRule(ev, movable.length) }, full ? '100 von 100' : 'Neue Weiche'),
              h('button', { type: 'button', class: 'btn', dataset: { k: 'tpl' }, disabled: full, 'aria-haspopup': 'dialog', onclick: (e) => templatePop(e.currentTarget, ev) }, 'Vorlage wählen')),
            emptyState(ev) || lineColumn(ev, selected)),
          selected ? h('div', { class: 'rl-right' }, draftPanel(selected), workbench(selected)) : h('p', { class: 'muted' }, 'Noch keine Weiche auf dieser Linie.')));
      if (run) run.play = false; // abspielen nur einmal
      if (active) {
        const el = holder.querySelector(`[data-k="${active}"]`);
        el?.focus({ preventScroll: true });
        if (caret != null && el?.setSelectionRange && el.type !== 'number') el.setSelectionRange(caret, caret);
      }
      wantFocus = null;
      scrollTo(0, y);
    };
    paint();
    redraw = paint;
    return () => {};
  }

  // Textfelder melden sich erst beim Verlassen. Vor Ort-, Linien- oder Regelwechsel, Escape und
  // Klick neben das Popover wird die offene Eingabe deshalb zuerst abgeschlossen (Fangphase, vor dem Rahmen).
  const commitTyping = (event) => {
    const el = document.activeElement;
    if (!el?.matches?.('.rl input, .rl textarea, .rl-pop input, .rl-pop textarea')) return;
    if (event?.type === 'keydown' && event.key !== 'Escape' && !((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's')) return;
    if (event?.type === 'pointerdown' && el.contains(event.target)) return;
    el.blur();
  };
  for (const type of ['hashchange', 'keydown', 'pointerdown', 'pagehide']) addEventListener(type, commitTyping, true);

  const blocked = () => (SW.state.dirty.has('rules') ? SW.state.rules.find(problem) : null);
  SW.on('change', () => SW.invalid('rules', !!blocked()));
  SW.validators.rules = problem;
  // Testwerte, erzwungener Ausgang und echte Aktionen gehören zum Kanal, in dem sie gewählt wurden.
  SW.on('channel', () => {
    for (const k of Object.keys(values)) delete values[k];
    for (const k of Object.keys(drafts)) delete drafts[k];
    force = ''; runActions = false; testAs = 'sub'; testKind = 'sub'; testAsKey = ''; run = null; runToken++;
  });

  SW.place('rules', {
    title: 'Regeln',
    render(root, params = {}) {
      // „line“ steht nur dann neben „list“, wenn die Linie hier gewählt wurde; das mitgeschickte „ev“ zählt nicht.
      const ask = params.new && params.list && !params.line;
      if (ask) { delete params.ev; delete params.new; queueMicrotask(() => chooseLine(params.list)); }
      params.ev ||= params.line; // Menü der Leiste: #rules?line=<type>
      const ev = params.ev === 'resub' ? 'sub' : params.ev;
      if (!run || run.ev !== ev) { run = null; runToken++; lineQuery = ''; outSel = 0; testAs = 'sub'; testKind = params.ev === 'resub' ? 'resub' : 'sub'; }
      const cleanup = ev && SW.EV[ev] && familyOf(ev) ? lineView(root, params) : overview(root);
      const off = SW.on('change', () => redraw());
      const onMedia = () => redraw();
      narrow.addEventListener('change', onMedia);
      return () => {
        off?.(); cleanup?.();
        closePop?.(); closePop = null;
        redraw = () => {};
        narrow.removeEventListener('change', onMedia);
      };
    },
  });
})();
