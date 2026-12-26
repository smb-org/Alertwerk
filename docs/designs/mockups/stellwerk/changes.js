'use strict';
/* Stellwerk, Ort „Änderungen“ (#180): wer hat wann was geändert, mit Zurücksetzen und Zurückholen. */
(() => {
const SW = window.SW;
const h = SW.h;

const KINDS = [['alert', 'Alerts', 'alerts'], ['rule', 'Regeln', 'rules'], ['media', 'Medien', 'image'], ['counter', 'Zähler', 'counter'], ['list', 'Listen', 'list'], ['member', 'Mitglieder', 'users'],
  ['scene', 'Szene', 'layers'], ['voice', 'Stimme', 'mic'], ['topfi', 'Topfi', 'topfi'], ['config', 'Einstellungen', 'sliders'], ['access', 'Zugriff', 'lock']];
const ONE = { alert: 'Alert', rule: 'Regel', media: 'Medium', list: 'Liste', member: 'Mitglied', config: 'Einstellung' };
const KIND = Object.fromEntries(KINDS.map(([k, label, icon]) => [k, { label, icon }]));
const ROLE = { owner: 'Besitzer', manager: 'Manager', admin: 'Super-Admin', system: 'System', none: '' };
const EXPIRED = 'Stand nicht mehr vorhanden';
const SECRET = /schlüssel|token|url|link|passwort/i;
const list_ = (v) => (v ? v.split(',') : []);
const PAGE = 50, MAX_SELECT = 200, FOLD_MS = 10 * 60000, DAY = 24 * 60 * 60000;

/* Übersteht das Neuzeichnen: Auswahl, Nachladen, Scrollposition, offene Falten, Prüfstand. */
const selected = new Set(), open = new Set();
let limit = PAGE, scroll = 0, lastOpened = null, plan = null;

/* In fremden Kanälen nennt der Knopf den Kanal und nichts geht mit einem Klick. */
const foreign = () => (SW.isForeign() ? SW.state.channels.find((c) => c.id === SW.state.channel)?.name : '');
/* Läuft der Stream, fragt der Kern einmal nach, aber nur wenn Zuschauer das Zurückholen sähen. */
/* Meldungen und die Prüfung auf Benutztes macht der Kern. Hier nur: weniger als verlangt wird mit Zahl genannt.
   null: der Kern fragt noch, das Ergebnis folgt. */
function restoreNow(ids, opts = {}) {
  const { skip = [], ruleChoices = {} } = opts;
  // verlangt ist alles außer dem, was man selbst abgewählt hat
  const asked = all().filter((e) => ids.includes(e.id) && e.result !== 'none')
    .reduce((n, e) => n + e.items.filter((_, i) => !skip.includes(`${e.id}:${i}`) && ruleChoices[`${e.id}:${i}`] !== 'leave').length, 0);
  const done = SW.restore(ids, opts);
  const said = document.querySelector('.sw-toast.restored span');
  const waiting = all().filter((e) => ids.includes(e.id)).flatMap((e) => e.items.filter((x, i) => x.chat && !skip.includes(`${e.id}:${i}`))).length;
  if (done && said && waiting) said.append(SW.state.chatSlot === 'full' ? `, ${plural(waiting, 'Regel', 'Regeln')} ausgeschaltet: kein Chat-Platz` : `, ${plural(waiting, 'Regel', 'Regeln')} noch nicht aktiv`);
  if (done && said && all().some((e) => ids.includes(e.id) && e.action === 'import')) said.firstChild.textContent = said.firstChild.textContent.replace('zurückgesetzt', 'zurückgeholt');
  if (done && said && done < asked) said.firstChild.textContent = said.firstChild.textContent.replace(/^[\d.]+ Elemente?/, `${SW.num(done)} von ${SW.num(asked)} Elementen`);
  return done;
}
/* Ein Rückweg, der wieder löscht, fragt schon hier: sonst schlösse close() die Frage des Kerns. */
const askLive = (ids, run) => {
  const redeletes = all().some((e) => ids.includes(e.id) && e.redeletes);
  return redeletes || SW.affectsLive(ids) ? SW.whenLive(redeletes ? 'delete' : 'restore', run) : run();
};
const all = () => (SW.demo === 'empty' ? [] : SW.state.changes || []);
const who = (e) => (e.who === 'System' ? 'Alertwerk' : e.who);
const mediaDelete = (e) => e.action === 'delete' && e.items.every((i) => i.kind === 'media');
const binned = (e) => e.items.map((i) => (SW.state.media || []).find((m) => m.name === i.name && m.trashedAt)).filter(Boolean);
const restorable = (e) => e.result !== 'none' && ['delete', 'update', 'order', 'restore', 'import'].includes(e.action) && (!mediaDelete(e) || binned(e).length > 0);
/* Dieselbe Restzeit wie im Papierkorb der Mediathek. */
const daysOf = (e) => (mediaDelete(e) ? Math.max(0, 30 - Math.floor((Date.now() - Math.min(...binned(e).map((m) => +new Date(m.trashedAt)))) / DAY)) : e.daysLeft);
const role = (e) => ROLE[e.role] ?? e.role;
const by = (e) => (e.who === 'Du' ? 'dir' : who(e));
const logOnly = (e) => e.items.every((i) => i.kind === 'access');
const verb = (e) => (e.action === 'delete' || e.action === 'import' ? 'Zurückholen' : 'Zurücksetzen');
const title = (e) => (e.action === 'import' ? 'Konfiguration importiert' : SW.changeTitle ? SW.changeTitle(e) : e.items.map((i) => i.name).join(', '));
const plural = (n, one, many) => `${SW.num(n)} ${n === 1 ? one : many}`;
const midnight = () => new Date().setHours(0, 0, 0, 0);
const dayLabel = (t) => {
  const d = Math.round((midnight() - new Date(t).setHours(0, 0, 0, 0)) / DAY);
  return d === 0 ? 'Heute' : d === 1 ? 'Gestern' : new Date(t).toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' });
};
const full = (t) => new Date(t).toLocaleString('de-DE', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/* ---------- Zeiträume ---------- */
const PERIODS = [['', 'Gesamter Zeitraum'], ['stunde', 'Letzte Stunde'], ['heute', 'Heute'], ['gestern', 'Gestern'], ['7', '7 Tage'], ['30', '30 Tage']];
function inPeriod(e, p) {
  if (!p) return true;
  const t = +new Date(e.at), t0 = midnight();
  if (p === 'gestern') return t >= t0 - DAY && t < t0;
  return t >= (p === 'stunde' ? Date.now() - 60 * 60000 : p === 'heute' ? t0 : t0 - (Number(p) - 1) * DAY);
}

/* ---------- Filter in der Adresse ---------- */
const FILTERS = ['tab', 'kind', 'who', 'period', 'name'];
const filters = () => Object.fromEntries(Object.entries(SW.params()).filter(([k, v]) => FILTERS.includes(k) && v));
const query = (f) => { const q = new URLSearchParams(Object.entries(f).filter(([, v]) => v)).toString(); return `#changes${q ? `?${q}` : ''}`; };
function matches(e, f, skip) {
  if (f.tab === 'papierkorb' && !(e.action === 'delete' && restorable(e))) return false;
  if (skip !== 'kind' && f.kind && !e.items.some((i) => list_(f.kind).includes(i.kind))) return false;
  if (skip !== 'who' && f.who && !list_(f.who).includes(who(e))) return false;
  if (!inPeriod(e, f.period)) return false;
  if (f.name) {
    const q = f.name.toLocaleLowerCase('de');
    if (!e.items.some((i) => i.name.toLocaleLowerCase('de').includes(q))) return false;
  }
  return true;
}

/* Jüngster Eintrag je Element: alles Ältere würde neuere Arbeit überschreiben. */
function newestByElement() {
  const map = new Map();
  for (const e of all()) if (e.action !== 'restore') for (const i of e.items) { const k = `${i.kind}\n${i.name}`; if (!map.has(k)) map.set(k, e); }
  return map;
}
const newerThan = (map, e, i) => { const n = map.get(`${i.kind}\n${i.name}`); return n && n !== e && all().indexOf(n) < all().indexOf(e) ? n : null; };

/* Mehrere schnelle Änderungen derselben Person am selben Element werden eine Zeile. */
function fold(list) {
  const out = [];
  for (const e of list) {
    const g = out.at(-1), prev = g?.at(-1);
    if (prev && e.action === 'update' && prev.action === 'update' && e.who === prev.who && e.items.length === 1 && prev.items.length === 1
      && e.items[0].kind === prev.items[0].kind && e.items[0].name === prev.items[0].name && new Date(prev.at) - new Date(e.at) < FOLD_MS) g.push(e);
    else out.push([e]);
  }
  return out;
}

/* ---------- Bausteine ---------- */
const kindIcon = (e, size = 18) => {
  const k = e.items[0]?.kind, del = e.action === 'delete';
  return h('span', { class: `ch-ic${del ? ' del' : ''}`, title: `${KIND[k]?.label || k}${del ? ', gelöscht' : ''}`, dataset: e.items[0]?.ev ? { ev: e.items[0].ev } : {} },
    SW.icon(KIND[k]?.icon || 'clock', size), del && h('span', { class: 'ch-ic-del' }, SW.icon('trash', 11)));
};
const left = (e) => restorable(e) && h('span', { class: `ch-left${daysOf(e) <= 7 ? ' soon' : ''}` }, daysOf(e) <= 7 && SW.icon('warning', 13), `noch ${plural(daysOf(e), 'Tag', 'Tage')}`);
const note = (e) => e.result === 'partial' ? h('span', { class: 'ch-flag' }, SW.icon('warning', 13), 'mit Einschränkung')
  : e.result === 'none' && h('span', { class: 'ch-flag none', title: e.reasons.join(' ') }, SW.icon('lock', 13), e.reasons[0] === EXPIRED ? EXPIRED : e.action === 'restore' || e.action === 'create' ? 'Protokoll' : 'kein Rückweg');

/* ---------- Ansicht ---------- */
function render(root, params) {
  const f = filters();
  const panelOpen = !!(params.id || params.check);
  root.classList.add('ch-root');

  if (!all().length) {
    root.append(h('header', { class: 'place-head' }, h('h1', null, 'Änderungen')),
      h('div', { class: 'sw-empty' }, SW.icon('clock', 40), h('p', null, 'Noch keine Änderungen. Der Verlauf beginnt mit dem Einbau dieser Funktion.'), events()));
    return SW.on('change', () => refresh(root));
  }

  const q = new URLSearchParams(location.search);
  const notes = [q.get('roles') === 'missing' && 'Rollen-Änderungen fehlen gerade.', q.get('history') === 'full' && 'Verlauf voll: Löschen, Import und Entfernen von Varianten werden abgelehnt.'].filter(Boolean);
  const bar = h('header', { class: 'ch-bar' });
  const alarm = h('div', { class: 'ch-alarm' });
  const listHead = h('div', { class: 'ch-listhead' });
  const list = h('div', { class: 'ch-list' });
  const side = h('aside', { class: 'ch-side', 'aria-label': params.check ? 'Zurückholen prüfen' : params.id ? 'Eintrag' : 'Überblick' });
  root.classList.toggle('ch-open', panelOpen);
  root.append(bar, h('div', { class: 'ch-cols' }, alarm, h('section', { class: 'ch-main panel', 'aria-label': 'Einträge' }, listHead, list), side));

  const set = (patch, keepFocus) => {
    const next = { ...filters(), ...patch };
    limit = PAGE;
    history.replaceState(null, '', query({ ...next, id: params.id, check: params.check }));
    paint(keepFocus);
  };

  const search = h('input', { type: 'search', class: 'ch-search', placeholder: 'Name suchen', 'aria-label': 'Nach Name suchen', value: f.name || '', oninput: (ev) => set({ name: ev.target.value }, true) });

  /* Art und Person: ein beschrifteter Knopf, darin Mehrfachwahl mit Anzahl. Die Knöpfe bleiben dieselben, damit das Popover hält. */
  const toggle = (key, value) => {
    const now = list_(filters()[key]);
    set({ [key]: (now.includes(value) ? now.filter((v) => v !== value) : [...now, value]).join(',') });
  };
  const picker = (key, label, options) => {
    const button = h('button', { type: 'button', class: 'btn ch-pick', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', onclick: () => {
      const cur = filters(), pool = all().filter((e) => matches(e, cur, key));
      SW.popover(button, h('fieldset', { class: 'ch-options' }, h('legend', null, label), options().map(([value, text, mark, has]) => h('label', { class: 'ch-check ch-option' },
        h('input', { type: 'checkbox', checked: list_(cur[key]).includes(value), onchange: () => toggle(key, value) }),
        mark, h('span', { title: text }, text), h('span', { class: 'muted' }, SW.num(pool.filter(has).length))))), { label: `Nach ${label} filtern` });
    } });
    return button;
  };
  const kindPick = picker('kind', 'Art', () => KINDS.map(([k, label, icon]) => [k, label, SW.icon(icon, 18), (e) => e.items.some((i) => i.kind === k)]));
  const personPick = picker('who', 'Person', () => [...new Set(all().map(who))].map((p) => [p, p, null, (e) => who(e) === p]));

  function paintBar(keepFocus) {
    const cur = filters(), deleted = all().filter((e) => e.action === 'delete' && restorable(e)).length;
    const views = h('nav', { class: 'sw-tabs ch-views', 'aria-label': 'Ansicht' },
      [['', 'Alle'], ['papierkorb', 'Papierkorb']].map(([v, label]) => h('button', { type: 'button', 'aria-current': (cur.tab || '') === v ? 'page' : false, onclick: () => {
        set({ tab: v });
        bar.querySelector('.ch-views [aria-current]')?.focus();
      } }, label, v && h('span', { class: 'ch-count' }, SW.num(deleted)))));
    for (const [pick, value, one, many] of [[kindPick, cur.kind, 'Art', 'Arten'], [personPick, cur.who, 'Person', 'Personen']]) {
      const n = list_(value).length;
      pick.textContent = n ? plural(n, one, many) : `Alle ${many}`;
    }
    const bucket = !PERIODS.some(([k]) => k === (cur.period || '')) && BUCKETS.find((b) => b.key === cur.period);
    const period = h('select', { class: 'ch-period', 'aria-label': 'Zeitraum', onchange: (ev) => set({ period: ev.target.value }) },
      [...PERIODS, ...(bucket ? [[bucket.key, bucket.label]] : [])].map(([k, label]) => h('option', { value: k, selected: k === (cur.period || '') }, label)));
    const pos = keepFocus && search.selectionStart;
    bar.replaceChildren(h('h1', null, 'Änderungen'), views, h('div', { class: 'ch-bar-main' }, search, period), h('div', { class: 'ch-bar-filters' }, kindPick, personPick), ...notes.map((t) => h('p', { class: 'ch-hint', role: 'status' }, SW.icon('warning', 16), t)));
    if (keepFocus) { search.focus(); search.setSelectionRange(pos, pos); }
  }

  function paint(keepFocus) {
    const cur = filters(), newest = newestByElement();
    const rows = all().filter((e) => matches(e, cur));
    const pickable = rows.filter(restorable);
    for (const id of selected) if (!all().some((e) => e.id === id && restorable(e))) selected.delete(id);
    paintBar(keepFocus);
    paintAlarm(newest);
    paintHead(rows, pickable);
    paintList(rows, newest);
    if (!params.check && !params.id) {
      const first = rows.find((e) => e.action === 'delete' && restorable(e)) || rows[0];
      if (first) paintDetail(side, first.id, null, bringBack);
      else side.replaceChildren(h('div', { class: 'ch-body' }, about()));
      list.querySelector(`[data-id="${first?.id}"]`)?.closest('li').classList.add('cur');
    }
  }

  /* Der Notfall zuerst: die jüngste Löschung mit Rückweg, mit einem Knopf. */
  function paintAlarm(newest) {
    const e = all().find((x) => x.action === 'delete' && restorable(x) && x.who !== 'System');
    alarm.classList.toggle('none', !e);
    if (!e) return alarm.replaceChildren(h('span', { class: 'ch-ic' }, SW.icon('check', 18)), h('p', { class: 'muted' }, 'Nichts Gelöschtes offen.'));
    const mins = Math.max(1, Math.round((Date.now() - new Date(e.at)) / 60000));
    const ago = mins < 60 ? `vor ${mins} Min.` : mins < 1440 ? `vor ${Math.round(mins / 60)} Std.` : full(e.at);
    alarm.replaceChildren(kindIcon(e, 20),
      h('button', { type: 'button', class: 'ch-alarm-text', title: `${title(e)}: ansehen`, onclick: () => show({ id: e.id }) },
        h('span', { class: 'muted' }, `Zuletzt gelöscht · ${who(e)} · ${ago}`), h('strong', null, title(e)),
        h('span', { class: 'ch-names muted' }, e.items.map((i) => i.name).join(', '))),
      h('button', { type: 'button', class: `btn ${selected.size || panelOpen ? '' : 'btn-primary'}`, onclick: () => bringBack([e], newest) }, h('span', { class: 'ch-cut' }, foreign() ? `In ${foreign()} zurückholen` : 'Zurückholen')));
  }

  function paintHead(rows, pickable) {
    const cur = filters(), max = Math.min(pickable.length, MAX_SELECT);
    const every = max > 0 && pickable.slice(0, max).every((e) => selected.has(e.id));
    const box = h('input', { type: 'checkbox', checked: every, disabled: !max, onchange: (ev) => {
      selected.clear();
      if (ev.target.checked) pickable.slice(0, MAX_SELECT).forEach((e) => selected.add(e.id));
      paint();
      listHead.querySelector('input')?.focus();
    } });
    box.indeterminate = !every && selected.size > 0;
    const active = [
      ...list_(cur.kind).map((k) => ['kind', KIND[k]?.label || k, k]), ...list_(cur.who).map((p) => ['who', p, p]),
      cur.period && ['period', (PERIODS.find(([k]) => k === cur.period)?.[1]) || BUCKETS.find((b) => b.key === cur.period)?.label || cur.period], cur.name && ['name', `„${cur.name}“`],
    ].filter(Boolean);
    listHead.replaceChildren(
      h('label', { class: 'ch-check ch-all' }, box, h('span', null, selected.size ? `${SW.num(selected.size)} ausgewählt` : max ? (max === 1 ? '1 auswählen' : `Alle ${SW.num(max)} auswählen`) : 'Nichts auswählbar')),
      h('div', { class: 'ch-active', 'aria-label': 'Aktive Filter', role: 'group' },
        active.length ? active.map(([k, label, value], i) => h('button', { type: 'button', class: 'chip', 'aria-label': `Filter ${label} entfernen`, title: `Filter ${label} entfernen`, onclick: () => {
          value ? toggle(k, value) : set({ [k]: '' });
          (listHead.querySelectorAll('.chip')[i] || listHead.querySelector('.chip') || listHead.querySelector('input'))?.focus();
        } }, k === 'kind' && SW.icon(KIND[value].icon, 14), h('span', null, label), SW.icon('close', 14)))
          : h('span', { class: 'muted' }, `${plural(rows.length, 'Eintrag', 'Einträge')}`)),
      selected.size ? h('div', { class: 'ch-acts' },
        h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Auswahl aufheben', title: 'Auswahl aufheben', onclick: () => { selected.clear(); paint(); listHead.querySelector('input').focus(); } }, SW.icon('close', 18)),
        h('button', { type: 'button', class: `btn ${params.check ? '' : 'btn-primary'}`, onclick: () => show({ check: 'sel' }) }, `${SW.num(selected.size)} prüfen`)) : '');
  }

  function row(e, newest, group, child) {
    if (logOnly(e)) {
      return h('li', { class: 'ch-row ch-log' }, h('span'), h('time', { title: full(e.at) }, SW.time(e.at)), kindIcon(e, 16),
        h('p', { class: 'ch-text' }, h('span', { class: 'ch-title', title: title(e) }, title(e)), h('span', { class: 'ch-sub' }, [who(e), role(e), 'nur Protokoll'].filter(Boolean).join(' · '))), h('span'));
    }
    const many = group.length > 1 && !child;
    const ids = many ? group.map((x) => x.id) : [e.id];
    const names = e.items.map((i) => i.name).join(', ');
    const head = many ? `${ONE[e.items[0].kind] || KIND[e.items[0].kind].label} „${e.items[0].name}“ ${group.length}-mal geändert`.trim() : title(e);
    const can = ids.every((id) => restorable(all().find((x) => x.id === id)));
    const checked = ids.every((id) => selected.has(id));
    return h('li', { class: `ch-row${checked ? ' sel' : ''}${child ? ' child' : ''}${params.id === e.id ? ' cur' : ''}` },
      can ? h('label', { class: 'ch-check' }, h('input', { type: 'checkbox', checked, 'aria-label': `${head} auswählen`, onchange: (ev) => {
        for (const id of ids) ev.target.checked && selected.size < MAX_SELECT ? selected.add(id) : selected.delete(id);
        paint();
        list.querySelector(`[data-id="${e.id}"]`)?.closest('li').querySelector('input')?.focus();
      } })) : h('span'),
      h('time', { title: full(e.at) }, SW.time(e.at)), kindIcon(e),
      h('button', { type: 'button', class: 'ch-text', dataset: { id: e.id }, 'aria-current': params.id === e.id ? 'true' : false, title: `${head}: ${names}`, onclick: () => show({ id: e.id }) },
        h('span', { class: 'ch-title' }, head, e.items.length > 1 && h('span', { class: 'ch-names' }, ` · ${names}`)),
        h('span', { class: 'ch-sub' }, h('span', { class: 'ch-who' }, who(e), role(e) && h('span', { class: 'ch-role' }, ` · ${role(e)}`)), left(e), note(e))),
      h('div', { class: 'ch-acts' },
        many && h('button', { type: 'button', class: 'btn btn-quiet ch-fold', 'aria-expanded': String(open.has(e.id)), 'aria-label': `${group.length} einzelne Änderungen ${open.has(e.id) ? 'zuklappen' : 'aufklappen'}`, onclick: () => {
          open.has(e.id) ? open.delete(e.id) : open.add(e.id);
          paint();
          list.querySelector(`[data-id="${e.id}"]`)?.closest('li').querySelector('[aria-expanded]')?.focus();
        } }, open.has(e.id) ? 'Weniger' : `${group.length} zeigen`),
        can && e.action === 'delete' && h('button', { type: 'button', class: 'btn btn-quiet ch-link ch-undo', 'aria-label': `Zurückholen: ${head}`, onclick: () => bringBack(ids.map((id) => all().find((x) => x.id === id)), newest) }, 'Zurückholen')));
  }

  /* Im Papierkorb: Medien haben ihren eigenen in der Mediathek, mit denselben Dateien und 30 Tagen. */
  const bin = () => {
    if (filters().tab !== 'papierkorb') return null;
    const n = (SW.state.media || []).filter((m) => m.trashedAt).length;
    return h('p', { class: 'ch-bin' }, `${plural(n, 'Datei', 'Dateien')} im Papierkorb der Mediathek, je 30 Tage. `, h('a', { href: '#material?tab=medien&view=trash' }, 'Dort ansehen'));
  };

  function paintList(rows, newest) {
    if (!rows.length) {
      const cur = filters(), onlyView = cur.tab && !cur.kind && !cur.who && !cur.period && !cur.name;
      list.replaceChildren(...[bin()].filter(Boolean), h('div', { class: 'sw-empty' }, SW.icon(onlyView ? 'check' : 'search', 32), h('p', null, onlyView ? 'Der Papierkorb ist leer.' : 'Keine passenden Änderungen.'),
        h('button', { type: 'button', class: 'btn', onclick: () => { search.value = ''; set({ kind: '', who: '', period: '', name: '' }); } }, 'Filter zurücksetzen')));
      return;
    }
    const groups = fold(rows), out = [bin()].filter(Boolean);
    let day = '', ul = null;
    for (const g of groups.slice(0, limit)) {
      const label = dayLabel(g[0].at);
      if (label !== day) { day = label; ul = h('ul', { class: 'ch-day' }); out.push(h('h2', { class: 'ch-dayhead' }, label), ul); }
      ul.append(row(g[0], newest, g));
      if (g.length > 1 && open.has(g[0].id)) ul.append(...g.map((e) => row(e, newest, g, true)));
    }
    if (groups.length > limit) out.push(h('button', { type: 'button', class: 'btn ch-more', onclick: () => { limit += PAGE; paint(); list.querySelector('.ch-more')?.focus(); } }, `Ältere laden (${SW.num(groups.length - limit)} weitere)`));
    list.replaceChildren(...out);
  }

  const show = (p) => {
    scroll = scrollY;
    lastOpened = p.id || (p.check === 'sel' ? [...selected][0] : p.check?.split(',')[0]) || null;
    if (p.check && p.check !== params.check) plan = null;
    SW.go('changes', { ...filters(), ...p });
  };
  const close = () => { SW.go('changes', filters()); };
  const bringBack = (entries, newest) => {
    const [e] = entries;
    const simple = entries.length === 1 && e.action === 'delete' && e.result === 'full' && !e.reasons.length && !e.suggest && !e.cap && !e.items.some((i) => i.gap || i.versions || i.chat) && !e.items.some((i) => newerThan(newest, e, i)) && SW.demo !== 'conflict' && !SW.isForeign();
    // lastOpened: nach dem Neuzeichnen steht der Fokus wieder auf der Zeile
    if (simple) return askLive([e.id], () => { lastOpened = e.id; restoreNow([e.id]); });
    show({ check: entries.map((x) => x.id).join(',') });
  };

  side.addEventListener('keydown', (ev) => { if (ev.key === 'Escape' && panelOpen) close(); });
  alarm.after(h('div', { class: 'ch-about-narrow' }, about()));
  paint();
  if (params.check) paintCheck(side, params.check, close);
  else if (params.id) paintDetail(side, params.id, close, bringBack);

  requestAnimationFrame(() => {
    if (!root.isConnected) return;
    root.style.setProperty('--ch-bar', `${bar.offsetHeight}px`);
    if (panelOpen) side.querySelector('h2')?.focus({ preventScroll: true });
    else if (lastOpened) { scrollTo(0, scroll); (list.querySelector(`[data-id="${lastOpened}"]`) || listHead.querySelector('input'))?.focus({ preventScroll: true }); lastOpened = null; }
    else if (scroll) scrollTo(0, scroll);
    if (panelOpen && matchMedia('(max-width: 1099px)').matches) scrollTo(0, 0);
    scroll = panelOpen ? scroll : 0;
  });
  return SW.on('change', () => refresh(root));
}
/* Änderungen von außen (neuer Eintrag, „Rückgängig“ im Toast): Ort neu zeichnen. */
let queued = false;
function refresh(root) {
  if (queued) return;
  queued = true;
  queueMicrotask(() => {
    queued = false;
    if (!root.isConnected) return;
    const y = scrollY;
    for (const el of [...root.children]) if (!el.classList.contains('sw-strip')) el.remove(); // Ladefehler-Zeile des Kerns bleibt
    render(root, SW.params());
    scrollTo(0, y);
  });
}

const about = () => h('div', { class: 'ch-about muted' }, h('p', null, 'Einträge bleiben 90 Tage, gelöschte Medien 30 Tage.'), events());
const events = () => h('p', { class: 'ch-events muted' }, 'Änderungen macht das Team. Was von Twitch kam, steht unter ', h('a', { href: '#live?view=log' }, 'Ereignisse'), '.');

const panelHead = (text, close, sub) => h('header', { class: 'ch-phead' },
  close && h('button', { type: 'button', class: 'btn btn-quiet ch-back', 'aria-label': 'Zurück zu den Änderungen', onclick: close }, 'Zurück'),
  h('div', null, h('h2', { tabindex: '-1', title: text }, text), sub && h('p', { class: 'muted', title: sub }, sub)));

/* ---------- Ansehen ---------- */
function diff(before, after) {
  const a = before.split(' '), b = after.split(' ');
  let s = 0, t = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (t < a.length - s && t < b.length - s && a[a.length - 1 - t] === b[b.length - 1 - t]) t++;
  const pre = a.slice(0, s).join(' '), post = a.slice(a.length - t).join(' ');
  return [pre && `${pre} `, h('del', null, a.slice(s, a.length - t).join(' ')), ' ', h('ins', null, b.slice(s, b.length - t).join(' ')), post && ` ${post}`];
}
const val = (field, v) => (SECRET.test(field.label) ? 'wird nicht gespeichert' : v);

function condText(c) {
  if (c.field === 'amount') return `${c.op === 'max' ? 'bis' : 'ab'} ${c.value}`;
  if (c.field === 'time') return `zwischen ${c.value?.from} und ${c.value?.to} Uhr`;
  if (c.field === 'user') return `von ${[].concat(c.value).join(' oder ')}`;
  if (c.field === 'text') return `mit „${c.value}“`;
  return null;
}
/* Der Satz der Regel, wie sie heute ist; geänderte Teile stehen als alt und neu darin. */
function sentence(item) {
  const rule = (SW.state.rules || []).find((r) => r.name === item.name) || item.snapshot;
  if (!rule) return null;
  const changed = (re) => item.fields.find((f) => re.test(f.label));
  const part = (f, now) => (f ? [h('del', null, f.before), ' ', h('ins', null, f.after)] : now);
  const conds = changed(/^Bedingung/), alerts = item.fields.filter((f) => /^Alert/.test(f.label)), pause = changed(/^Pause/);
  // jeder geänderte Ausgang steht an seiner Stelle als alt und neu
  const names = rule.outs.flatMap((o, i) => {
    const name = o.kind === 'alert' ? `„${SW.state.alerts.find((a) => a.id === o.alert)?.name || 'fehlt'}“` : o.kind === 'topfi' ? 'Topfi' : 'nichts';
    const f = alerts.find((x) => name === `„${x.after}“`);
    return [i ? ' oder ' : '', f ? [h('del', null, f.before), ' ', h('ins', null, f.after)] : name];
  });
  const texts = rule.conds.map(condText).filter(Boolean);
  return h('p', { class: 'ch-sentence' }, `Wenn ${SW.EV[rule.ev]?.label || rule.ev}`, (conds || texts.length) ? [' ', part(conds, texts.join(' und '))] : '', ', dann spielt ', names, '.',
    (pause || rule.pause) ? [' Pause: ', part(pause, `${rule.pause} s`), '.'] : '');
}

/* SW.stage nimmt nur eine ID: den gespeicherten Stand kurz einhängen. */
function stageOf(alert) {
  if (!alert) return SW.stage(null);
  SW.state.alerts.push({ ...alert, id: 'ch-preview' });
  const el = SW.stage('ch-preview');
  SW.state.alerts.pop();
  return el;
}
function compare(item, e) {
  const gone = e.action === 'delete';
  const now = SW.state.alerts.find((a) => a.name === item.name);
  const before = stageOf(item.snapshot), after = gone ? h('div', { class: 'ch-gone' }, SW.icon('trash', 24), 'Gelöscht') : stageOf(now);
  const box = h('div', { class: 'ch-compare' },
    h('figure', null, h('figcaption', null, 'Vorher'), before),
    h('figure', null, h('figcaption', null, 'Nachher'), after));
  const range = h('input', { type: 'range', class: 'range', min: 0, max: 100, value: 50, 'aria-label': `${item.name}: Vergleichsschieber, links vorher, rechts nachher`, oninput: (ev) => box.style.setProperty('--cut', `${ev.target.value}%`) });
  const toggle = h('button', { type: 'button', class: 'btn btn-quiet ch-link', 'aria-pressed': 'false', onclick: () => {
    const on = box.classList.toggle('wipe');
    toggle.setAttribute('aria-pressed', String(on));
  } }, 'Übereinander');
  return h('div', { class: 'ch-cmpwrap' }, box, h('div', { class: 'ch-cmpctl' }, toggle, range));
}

function paintDetail(side, id, close, bringBack) {
  const e = all().find((x) => x.id === id);
  if (!e) return side.replaceChildren(panelHead('Eintrag nicht mehr vorhanden', close), h('p', { class: 'ch-body muted' }, 'Der Eintrag ist abgelaufen oder wurde nie angelegt.'));
  const newest = newestByElement();
  const newer = e.items.map((i) => newerThan(newest, e, i)).find(Boolean);
  const items = e.items.slice(0, 20).map((item, i) => h('article', { class: 'ch-item' },
    e.items.length > 1 && h('h3', { title: item.name }, SW.icon(KIND[item.kind].icon, 16), h('span', null, item.name)),
    item.kind === 'rule' && sentence(item),
    item.fields?.length ? h('dl', { class: 'ch-fields' }, h('div', { class: 'ch-cols-head', 'aria-hidden': true }, h('span'), h('span', null, 'Vorher'), h('span', null, 'Nachher')), item.fields.map((f) => h('div', null, h('dt', null, f.label),
      h('dd', null, h('span', { class: 'sr-only' }, 'vorher '), h('del', null, val(f, f.before))),
      h('dd', null, h('span', { class: 'sr-only' }, 'nachher '), h('ins', null, val(f, f.after))))))
      : item.kind !== 'alert' && e.action !== 'delete' && h('p', { class: 'muted' }, 'Keine Einzelheiten gespeichert.'),
    e.action === 'delete' && item.gap && h('p', { class: 'ch-line' }, item.gap[1]),
    e.action === 'delete' && item.chat && h('p', { class: 'ch-line' }, SW.state.chatSlot === 'full' ? 'Kein Chat-Platz frei' : 'Chat-Platz wird bestätigt'),
    // eine Bühne je Ansicht: die erste zeigt sich sofort, weitere auf Wunsch
    item.kind === 'alert' && (i === 0 ? compare(item, e) : h('button', { type: 'button', class: 'btn btn-quiet ch-link', onclick: (ev) => ev.currentTarget.replaceWith(compare(item, e)) }, 'Vorschau zeigen'))));
  const group = fold(all().filter((x) => matches(x, filters()))).find((g) => g[0] === e && g.length > 1 && g.every(restorable));
  side.replaceChildren(
    panelHead(title(e), close, `${!close && e.action === 'delete' ? 'Zuletzt gelöscht · ' : ''}${[who(e), role(e)].filter(Boolean).join(' · ')} · ${full(e.at)}`),
    h('div', { class: 'ch-body' },
      e.reasons.length ? h('div', { class: `ch-why ${e.result}` }, SW.icon(e.result === 'none' ? 'lock' : 'warning', 18),
        h('div', null, h('strong', null, e.result === 'partial' ? 'Kommt nicht vollständig zurück' : e.result === 'none' ? 'Nicht möglich' : 'Hinweis'), e.reasons.map((r) => h('p', null, r)))) : '',
      newer && restorable(e) ? h('div', { class: 'ch-why partial' }, SW.icon('warning', 18), h('p', null, `Seitdem geändert von ${by(newer)}, ${SW.time(newer.at)}.`)) : '',
      items, e.items.length > 20 && h('p', { class: 'muted' }, `und ${plural(e.items.length - 20, 'weiteres Element', 'weitere Elemente')}`), about()),
    h('footer', { class: 'ch-pfoot' }, left(e) || h('span'),
      group && h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => bringBack(group, newest) }, `Alle ${group.length} zurücksetzen`),
      restorable(e) && h('button', { type: 'button', class: `btn ${selected.size ? '' : 'btn-primary'}`, onclick: () => bringBack([e], newest) }, h('span', { class: 'ch-cut' }, foreign() ? `In ${foreign()} ${verb(e).toLowerCase()}` : verb(e)))));
}

/* ---------- Prüfen und Anwenden ---------- */
const excluded = new Set(), choice = new Map();
function paintCheck(side, param, close) {
  const ids = param === 'sel' ? [...selected] : param.split(',');
  const newest = newestByElement();
  const entries = all().filter((e) => ids.includes(e.id)); // neueste zuerst, so wird auch angewendet
  const elements = entries.flatMap((e) => e.items.map((item, i) => {
    const newer = newerThan(newest, e, item);
    const status = e.result === 'none' ? 'none' : item.gap?.[0] || (e.result === 'partial' && i === 0 ? 'partial' : 'full');
    return { key: `${e.id}:${i}`, e, item, newer, status, reason: item.gap?.[1] || e.reasons.join(' ') };
  }));
  const signature = JSON.stringify(entries.map((e) => [e.id, e.result, e.items.map((i) => newerThan(newest, e, i)?.id)]));
  if (!plan || plan.param !== param) { plan = { param, signature, warned: false, versions: new Map(), suggested: new Set(), drop: true }; excluded.clear(); choice.clear(); }
  else if (plan.signature !== signature) { plan.signature = signature; plan.warned = true; }

  const takes = () => elements.filter((x) => x.status !== 'none' && !excluded.has(x.key));
  const newerOf = (x) => all().slice(0, all().indexOf(x.e)).filter((e) => e.action !== 'restore' && e.items.some((i) => i.kind === 'rule' && i.name === x.item.name));
  const request = () => {
    const live = takes(), ids = [...new Set(live.map((x) => x.e.id))];
    // bei „old“ nimmt der Kern die neueren Änderungen derselben Regel mit: in der Zahl auf dem Knopf mitzählen
    const extra = all().filter((e) => plan.suggested.has(e.id));
    ids.push(...extra.map((e) => e.id));
    const count = extra.reduce((n, e) => n + e.items.length, 0) + live.reduce((n, x) => n + 1 + (choice.get(x.key) === 'old' ? newerOf(x).filter((e) => !ids.includes(e.id)).length : 0), 0);
    return { ids, skip: [...excluded, ...elements.filter((x) => x.item.gap?.[0] === 'none').map((x) => x.key)], ruleChoices: Object.fromEntries(choice), count };
  };
  const belonging = elements.filter((x) => x.item.kind === 'rule' && x.e.action === 'delete' && x.e.items[0].kind !== 'rule' && x.status !== 'none');
  const byKind = KINDS.map(([k, label]) => { const n = elements.filter((x) => x.item.kind === k).length; return n && `${SW.num(n)} ${(n === 1 && ONE[k]) || label}`; }).filter(Boolean).join(' · ');
  const error = h('p', { class: 'ch-error', role: 'alert' });
  const warn = (t) => error.replaceChildren(SW.icon('warning', 16), t);
  if (plan.warned) warn('Inzwischen geändert, bitte noch einmal prüfen.');
  const apply = h('button', { type: 'button', class: 'btn btn-primary' });
  const counts = h('div', { class: 'ch-counts' });
  const paintCounts = () => {
    const live = takes(), group = (s) => elements.filter((x) => x.status === s && !excluded.has(x.key));
    counts.replaceChildren(...[['full', 'check', 'Vollständig'], ['partial', 'warning', 'Mit Einschränkung'], ['none', 'lock', 'Nicht möglich']].map(([s, icon, label]) => {
      const g = group(s);
      return h('div', { class: `ch-cnt ${s}${g.length ? '' : ' zero'}` }, SW.icon(icon, 18), h('span', null, label), h('strong', null, SW.num(g.length)),
        s !== 'full' && g.length ? h('ul', null, g.slice(0, 6).map((x) => h('li', null, h('b', null, `${x.item.name}: `), x.reason)), g.length > 6 && h('li', { class: 'muted' }, `und ${g.length - 6} weitere`)) : '');
    }));
    const n = live.length ? request().count : 0, resets = entries.every((e) => e.action !== 'delete' && e.action !== 'import');
    const text = `${SW.num(n)} ${resets ? 'zurücksetzen' : 'zurückholen'}`;
    apply.title = foreign() ? `In ${foreign()} ${text}` : '';
    apply.replaceChildren(h('span', { class: 'ch-cut' }, foreign() ? `In ${foreign()} ${text}` : text));
    // erst wählen und in die Höchstzahl passen, dann anwenden; die Meldung steht in der festen Fehlerzeile
    const over = entries.find((e) => e.cap && live.filter((x) => x.e === e && x.item.kind === e.cap.kind).length > e.cap.free);
    const open_ = live.some((x) => x.item.versions && !plan.versions.has(x.key));
    const block = over ? `Noch Platz für ${over.cap.free}. Unter „Alle Elemente“ abwählen.` : open_ ? 'Erst eine Fassung wählen.' : '';
    if (block) warn(block); else if (!plan.warned) error.replaceChildren();
    apply.disabled = !n || !!block;
  };

  // gelöschte Regel, die einen der Alerts enthielt: Vorschlag ohne Haken
  const suggestion = (e) => {
    const gone = e.suggest && all().find((x) => x.action === 'delete' && restorable(x) && x.items.some((i) => i.name === e.suggest));
    return gone && h('label', { class: 'ch-check' }, h('input', { type: 'checkbox', checked: plan.suggested.has(gone.id), onchange: (ev) => { ev.target.checked ? plan.suggested.add(gone.id) : plan.suggested.delete(gone.id); paintCounts(); } }),
      h('span', null, `Regel „${e.suggest}“ mit zurückholen`, h('small', { class: 'muted' }, `gelöscht von ${by(gone)}, ${SW.time(gone.at)}`)));
  };

  const choices = belonging.slice(0, 20).map((x) => {
    const set = (v) => { choice.set(x.key, v); v === 'leave' ? excluded.add(x.key) : excluded.delete(x.key); paintCounts(); };
    const canOld = x.newer && newerOf(x).every(restorable);
    const picked = choice.get(x.key) || 'insert';
    return h('fieldset', { class: 'ch-rule' }, h('legend', { title: x.item.name }, `Regel „${x.item.name}“`),
      x.newer ? [h('p', { class: 'muted' }, `Seitdem geändert von ${by(x.newer)}, ${SW.time(x.newer.at)}`),
        [['insert', `${plural(x.item.fields.filter((f) => /^Alert/.test(f.label)).length || 1, 'Variante', 'Varianten')} einfügen`, 'Spätere Änderungen bleiben'], ['old', 'Ganz auf den alten Stand', canOld ? 'Nimmt spätere Änderungen mit zurück' : 'Eine spätere Änderung hat keinen Rückweg'], ['leave', 'Nicht anfassen', 'Regel bleibt, wie sie ist']].map(([v, label, hint]) => h('label', { class: 'ch-check' },
          h('input', { type: 'radio', name: `ch-${x.key}`, checked: picked === v, disabled: v === 'old' && !canOld, onchange: () => set(v) }), h('span', null, label, h('small', { class: 'muted' }, hint))))]
        : h('p', { class: 'muted' }, `Unverändert, bekommt den Stand von ${SW.time(x.e.at)}`));
  });

  const line = (...t) => h('p', { class: 'ch-line' }, ...t);
  const radio = (name, checked, onchange, label, hint, type = 'radio') => h('label', { class: 'ch-check' }, h('input', { type, name, checked, onchange }), h('span', null, label, hint && h('small', { class: 'muted' }, hint)));
  const extras = entries.flatMap((e) => [
    e.deps && line(`Wird mit zurückgeholt: ${e.deps.join(', ')}`),
    e.imported && h('fieldset', { class: 'ch-rule' }, h('legend', null, 'Import'),
      radio('ch-drop', plan.drop, (ev) => { plan.drop = ev.target.checked; ev.target.closest('fieldset').querySelector('.ch-line').hidden = !plan.drop; }, 'Importiertes dabei entfernen', e.stays?.join(' '), 'checkbox'),
      line(`Wird entfernt: ${e.imported.join(', ')}`)),
    ...e.items.map((i, n) => i.versions && h('fieldset', { class: 'ch-rule' }, h('legend', null, `Regel „${i.name}“: Fassung der Variante`),
      i.versions.map(([label, hint], v) => radio(`ch-v${e.id}${n}`, plan.versions.get(`${e.id}:${n}`) === v, () => { plan.versions.set(`${e.id}:${n}`, v); paintCounts(); }, label, hint)))),
    ...e.items.map((i) => i.chat && line(`Regel „${i.name}“: ${SW.state.chatSlot === 'full' ? 'kommt ausgeschaltet zurück: kein Chat-Platz' : 'noch nicht aktiv, Chat-Platz wird bestätigt'}`)),
    suggestion(e),
  ]).filter(Boolean);

  const all_ = h('details', { class: 'ch-elements' }, h('summary', null, `Alle ${plural(elements.length, 'Element', 'Elemente')} anzeigen`));
  let shown = 0;
  const ul = h('ul');
  const more = h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => fill() }, 'Weitere zeigen');
  const fill = () => {
    ul.append(...elements.slice(shown, shown += 100).map((x) => h('li', null, h('label', { class: 'ch-check' },
      h('input', { type: 'checkbox', checked: x.status !== 'none' && !excluded.has(x.key), disabled: x.status === 'none', onchange: (ev) => { ev.target.checked ? excluded.delete(x.key) : excluded.add(x.key); paintCounts(); } }),
      SW.icon(KIND[x.item.kind].icon, 16), h('span', { title: x.item.name }, x.item.name), x.status === 'none' && h('small', null, 'nicht möglich')))));
    more.hidden = shown >= elements.length;
  };
  all_.addEventListener('toggle', () => { if (!shown) { all_.append(ul, more); fill(); } });

  apply.addEventListener('click', () => {
    const fresh = JSON.stringify(entries.map((e) => [e.id, e.result, e.items.map((i) => newerThan(newestByElement(), e, i)?.id)]));
    if (fresh !== plan.signature || (SW.demo === 'conflict' && !plan.warned)) { plan.warned = true; plan.signature = fresh; warn('Inzwischen geändert, bitte noch einmal prüfen.'); return; }
    const { ids, skip, ruleChoices } = request();
    askLive(ids, () => {
      plan = null;
      lastOpened = ids[0];
      const done = restoreNow(ids, { skip, ruleChoices });
      if (done === null) return; // close() schlösse die offene Frage
      if (done) ids.forEach((id) => selected.delete(id));
      close();
    });
  });
  side.replaceChildren(
    panelHead('Zurückholen prüfen', close, byKind + (foreign() ? ` · in ${foreign()}` : '')),
    h('div', { class: 'ch-body' },
      elements.length ? [counts, extras, choices.length ? h('h3', null, 'Zugehörige Regeln') : '', choices, belonging.length > 20 && h('p', { class: 'muted' }, `und ${belonging.length - 20} weitere, alle mit „Variante einfügen“`), all_]
        : h('p', { class: 'muted' }, 'Nichts mehr ausgewählt.')),
    h('footer', { class: 'ch-pfoot ch-checkfoot' }, error, h('button', { type: 'button', class: 'btn btn-quiet', onclick: close }, 'Abbrechen'), apply));
  paintCounts();
}

/* ---------- Beispiele für die seltenen Fälle aus docs/designs/aenderungsverlauf.md ---------- */
function seed() {
  const S = SW.state, base = S.rules.find((r) => !r.fixed);
  if (!base) return;
  const at = (min) => new Date(Date.now() - min * 60000);
  const add = (min, who_, role_, entry, undo) => SW.record({ at: at(min), who: who_, role: role_, ...entry }, undo);
  const bring = (key, objs) => () => objs.forEach((o) => { if (!S[key].some((x) => x.id === o.id)) SW.state[key].splice(Math.max(0, SW.state[key].findIndex((x) => x.ev === o.ev && x.fixed)), 0, structuredClone(o)); });
  const rules = ['Bits-Feier', 'Gewinnspiel-Raid', 'Log-Meldung', 'Topfi-Gruß', 'Chat-Wunsch'].map((name, i) => ({ ...structuredClone(base), id: `x${i}`, name }));
  const gaps = [['partial', 'Name vergeben, kommt als „Bits-Feier wiederhergestellt“'], ['partial', 'Liste „Gewinnspiel“ fehlt: kommt ausgeschaltet und ohne diese Bedingung'],
    ['partial', 'Webhook-Ziel „Log“ fehlt: Aktion entfällt'], ['none', 'Ersatz-Alert fehlt: Topfi-Aktion entfällt, keine Aktion mehr']];
  add(400, 'Kai', 'manager', { action: 'delete', result: 'partial', deps: ['Medium „Fanfare“', 'Zähler „Raids heute“'], suggest: 'Nachtschicht-Raid',
    items: rules.map((r, i) => ({ kind: 'rule', name: r.name, ev: r.ev, fields: [], snapshot: r, gap: gaps[i], chat: i === 4,
      versions: i === 0 ? [['20 %, mit Chat-Nachricht', 'entfernt von Jule, gestern 19:02'], ['35 %, ohne Zusatzaktion', 'entfernt von Kai, heute 18:40']] : null })) },
    bring('rules', rules.filter((_, i) => i !== 3)));
  const goals = ['Siege', 'Niederlagen', 'Unentschieden'].map((name, i) => ({ id: `xc${i}`, name, value: 3 + i, goal: null, icon: 'counter', color: '#8fb8ff' }));
  add(450, 'Jule', 'manager', { action: 'delete', cap: { kind: 'counter', free: 2 }, items: goals.map((c) => ({ kind: 'counter', name: c.name, fields: [], snapshot: c })) }, bring('counters', goals));
  const old = [{ id: 'xl', name: 'Turnier alt', members: ['Waldigel'] }];
  add(95, 'Du', 'owner', { action: 'import', imported: ['Liste „Turnier 2027“', 'Zähler „Runden“'], stays: ['Alert „Raid-Banner“ bleibt: Regel „Großer Raid“ braucht ihn.'],
    items: [{ kind: 'list', name: 'Turnier alt', fields: [], snapshot: old[0] }, { kind: 'config', name: 'Szene und Zeitzone', fields: [field_('Zeitzone', 'Europe/Berlin', 'UTC')] }] },
    bring('lists', old));
  add(200, 'Admin-Zugang (ohne Konto)', 'none', { action: 'update', items: [{ kind: 'config', name: 'Sperrbegriffe', fields: [field_('Begriffe', 4, 5)] }] }, () => {});
  add(2000, 'Unbekannt (während eines Rückfalls)', 'none', { action: 'delete', result: 'none', reasons: ['Nach 30 Tagen endgültig gelöscht'], items: [{ kind: 'media', name: 'Altes Intro', fields: [] }] });
  add(70000, 'Kai', 'manager', { action: 'update', result: 'none', reasons: [EXPIRED], items: [{ kind: 'alert', name: 'Sub-Karte', fields: [] }] });
  SW.state.changes.sort((a, b) => new Date(b.at) - new Date(a.at));
}
const field_ = (label, before, after) => ({ label, before: String(before), after: String(after) });
seed();
SW.place('changes', { title: 'Änderungen', render });
})();
