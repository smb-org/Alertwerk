import { useEffect, useRef, useState } from "react";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import type { ChangeDetailElement, ChangeDetailResponse, ChangeState } from "../../shared/changes";
import type { AlertDocument } from "../../shared/types";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { initialPreviewTypeForAlert } from "../editor/preview";
import { useScenes } from "../scenes/scene-data";
import { Icon } from "../shell/icons";
import { AlertPreview } from "../sections/AlertPreview";
import { stateHasTable } from "./personal-media-text";
import { channelApi, planRestore, type CheckEntry } from "./restore";
import {
  actorText, canRestore, changedRows, elementName, entryTitle, fieldLabel, fieldValue, flatState, fullTime, isBringBack,
  issueText, kindOf, lastChangeText, noRestoreText, remainingText, ruleSentence, stateHasImages, widgetFields, type SceneNames
} from "./texts";

export function Detail({ channelId, seq, foreign, working, primary, focus, onBack, onBringBack }: {
  channelId: string; seq: number; foreign: string | null; working: boolean; primary: boolean; focus: boolean;
  onBack: () => void; onBringBack: (entry: CheckEntry) => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const detail = useInfiniteQuery({
    queryKey: keys.change(channelId, seq),
    initialPageParam: "",
    placeholderData: undefined,
    queryFn: ({ pageParam, signal }) => request<ChangeDetailResponse>(
      `${channelApi(channelId)}/changes/${String(seq)}${pageParam ? `?cursor=${pageParam}` : ""}`, { signal }),
    getNextPageParam: (last) => last.next_cursor ?? undefined
  });
  const entry = detail.data?.pages[0];
  const restorable = entry ? canRestore({ ...entry, elements: entry.elements }) : false;
  // Der Plan ändert nichts und ist die einzige Auskunft über „seitdem geändert“ und Einschränkungen.
  const plan = useQuery({
    queryKey: keys.restorePlan(channelId, { seqs: [seq] }), enabled: restorable, placeholderData: undefined,
    queryFn: ({ signal }) => planRestore(channelId, { seqs: [seq] }, signal)
  });
  // Nur für die Namen: Ohne sie bleibt der Eintrag lesbar.
  const scenes = useScenes(channelId, { enabled: true });
  const sceneNames: SceneNames = scenes.data && !scenes.isPlaceholderData
    ? new Map(scenes.data.map(({ key, name }) => [key, name])) : undefined;
  const loaded = entry !== undefined;
  // Selbst geöffnet beginnt der Fokus oben in der Ansicht; die von allein gezeigte nimmt ihn nicht.
  useEffect(() => { if (loaded && focus) heading.current?.focus({ preventScroll: true }); }, [loaded, focus]);

  const back = <button type="button" className="cl-link cl-back" onClick={onBack}>Zurück</button>;
  if (!entry) return <>
    <header className="cl-phead">{back}<h2 ref={heading} tabIndex={-1}>{detail.isError ? "Eintrag" : "Lädt …"}</h2></header>
    <div className="cl-body" aria-busy={!detail.isError}>
      {detail.isError && <p role="alert">{displayError(detail.error)} <button type="button" className="cl-link"
        onClick={() => { void detail.refetch(); }}>Erneut laden</button></p>}
    </div>
  </>;

  const elements = detail.data!.pages.flatMap((page) => page.elements);
  const remaining = detail.data!.pages.at(-1)!.remaining_elements;
  const title = entryTitle(entry);
  const troubled = plan.data?.elements.filter((element) => element.status !== "full") ?? [];
  const newer = plan.data?.elements.find((element) => element.overwrites)?.overwrites;
  const compact = entry.element_count > 6;
  const firstAlert = elements.find((element) => element.kind === "alert")?.id;
  const verb = isBringBack(entry.action) ? "Zurückholen" : "Zurücksetzen";

  return <>
    <header className="cl-phead">{back}<div>
      <h2 ref={heading} tabIndex={-1} title={title}>{title}</h2>
      <p className="cl-muted" title={`${actorText(entry.actor)} · ${fullTime(entry.at)}`}>{actorText(entry.actor)} · {fullTime(entry.at)}</p>
    </div></header>
    <div className="cl-body">
      {troubled.length > 0 && <div className="cl-why is-limited"><Icon name="warning" size={18} /><div>
        <strong>{troubled.every((element) => element.status === "impossible") ? "Kein Zurückholen möglich" : "Kommt nicht vollständig zurück"}</strong>
        {troubled.slice(0, 4).map((element) => <p key={`${element.kind}:${element.key}`}>
          {elementName(element)}: {element.issues.map((issue) => issueText(issue, element)).join(" ")}</p>)}
        {troubled.length > 4 && <p className="cl-muted">und {troubled.length - 4} weitere</p>}
      </div></div>}
      {newer && <div className="cl-why is-limited"><Icon name="warning" size={18} />
        <p>Seitdem geändert von {lastChangeText(newer)}.</p></div>}
      {!restorable && <div className="cl-why"><Icon name="lock" size={18} /><p>{elements[0]?.kind === "member"
        ? "Rollen lassen sich hier nicht zurückholen. Manager lädt der Besitzer unter „Team“ ein." : noRestoreText(entry)}</p></div>}
      {/* Ein Team-Eintrag sagt alles in Titel und Hinweis. */}
      {elements.filter((element) => element.kind !== "member").map((element) => <Element key={element.id} channelId={channelId} element={element}
        single={entry.element_count === 1} compact={compact} showPreview={element.id === firstAlert} sceneNames={sceneNames} />)}
      {remaining > 0 && <button type="button" className="btn-small" disabled={detail.isFetchingNextPage}
        onClick={() => { void detail.fetchNextPage(); }}>Weitere Elemente laden ({remaining})</button>}
    </div>
    <footer className="cl-pfoot">
      <span className="cl-muted">{restorable ? remainingText(entry.expires_at - detail.dataUpdatedAt) : ""}</span>
      {restorable && <button type="button" className={primary ? "btn-primary" : "btn-small"} disabled={working}
        onClick={() => onBringBack({ seq: entry.seq, action: entry.action, title })}>
        <span className="cl-cut">{foreign ? `In ${foreign} ${verb.toLowerCase()}` : verb}</span></button>}
    </footer>
  </>;
}

function Element({ channelId, element, single, compact, showPreview, sceneNames }: {
  channelId: string; element: ChangeDetailElement; single: boolean; compact: boolean; showPreview: boolean; sceneNames: SceneNames;
}) {
  const [open, setOpen] = useState(!compact);
  const name = elementName(element);
  const head = <><Icon name={kindOf(element.kind).icon} size={16} /><span title={name}>{name}</span></>;
  if (compact) {
    return <details className="cl-item" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{head}</summary>
      {open && <ElementBody channelId={channelId} element={element} showPreview={false} sceneNames={sceneNames} />}
    </details>;
  }
  return <article className="cl-item">
    {!single && <h3>{head}</h3>}
    <ElementBody channelId={channelId} element={element} showPreview={showPreview || single} sceneNames={sceneNames} />
  </article>;
}

const factFields: Partial<Record<string, readonly string[]>> = {
  counter: ["label", "value", "goal"], list_members: ["members"], list: ["members"], media: ["kind", "bytes"],
  widget: widgetFields
};

function ElementBody({ channelId, element, showPreview, sceneNames }: {
  channelId: string; element: ChangeDetailElement; showPreview: boolean; sceneNames: SceneNames;
}) {
  const [preview, setPreview] = useState(showPreview);
  const { before, after, refs, available } = element;
  const changed = before !== null && after !== null;
  // Die Stände tragen nur die Ids der Videos und Bilder; die Namen kennt allein die heutige Mediathek.
  const media = useQuery({
    queryKey: keys.media(channelId), placeholderData: undefined,
    enabled: [before, after].some((state) => stateHasTable(state) || (changed && stateHasImages(state))),
    queryFn: ({ signal }) => request<{ media?: Array<{ id: number; name: string }> }>(`${channelApi(channelId)}/media`, { signal })
  });
  const rows = changedRows(element, new Map((media.data?.media ?? []).map((item) => [item.id, item.name])),
    sceneNames);
  const stored = !changed && element.kind in factFields ? flatState(element.kind, before ?? after) : null;
  // Den Host einer beim Anlegen eingetragenen Adresse nennt nur der Eintrag.
  const host = element.summary.address_host;
  const facts = stored !== null && typeof stored === "object" && typeof host === "string" ? { ...stored, address: host } : stored;
  const sentences = element.kind === "rule" && !changed
    ? [before !== null ? ["Vorher", ruleSentence(before, refs)] : null, after !== null ? ["Nachher", ruleSentence(after, refs)] : null]
      .filter((item): item is [string, string | null] => item !== null) : [];
  const empty = before === null && after === null;

  return <>
    {sentences.length > 0 && <dl className="cl-sentences">{sentences.map(([label, text]) =>
      <div key={label}><dt>{label}</dt><dd>{text ?? "nicht lesbar"}</dd></div>)}</dl>}
    {element.kind === "rule" && before !== null && after === null && available && <p className="cl-muted">Gelöscht.</p>}
    {rows.length > 0 && <table className="cl-fields">
      <thead><tr><th scope="col"><span className="sr-only">Feld</span></th><th scope="col">Vorher</th><th scope="col">Nachher</th></tr></thead>
      <tbody>{rows.map((row) => <tr key={row.field} className={row.field === "conditions.personal_media" ? "cl-people" : undefined}><th scope="row">{row.label}</th>
        <td><del>{row.before}</del></td><td><ins>{row.after}</ins></td></tr>)}</tbody>
    </table>}
    {element.kind === "alert" && !empty && (!changed || looksDifferent(before, after)) && (preview ? <>
      <div className="cl-compare">
        <Side channelId={channelId} label="Vorher" state={before} missing={available ? "Noch nicht vorhanden" : "Stand nicht mehr vorhanden"} />
        <Side channelId={channelId} label="Nachher" state={after} missing={available ? "Gelöscht" : "Stand nicht mehr vorhanden"} />
      </div>
      <p className="cl-muted">Die Vorschau zeigt die heutigen Medien.</p>
    </> : <button type="button" className="cl-link" onClick={() => setPreview(true)}>Vorschau zeigen</button>)}
    {facts !== null && typeof facts === "object" && <dl className="cl-facts">
      {factFields[element.kind]!.filter((field) => field in facts).map((field) => <div key={field}>
        <dt>{fieldLabel(field)}</dt><dd>{fieldValue(field, facts, refs, sceneNames)}</dd></div>)}</dl>}
    {!available && empty && <p className="cl-muted">Stand nicht mehr vorhanden.</p>}
    {available && empty && <p className="cl-muted">Keine Einzelheiten gespeichert.</p>}
  </>;
}

/** Die Dauer und der Name ändern das Standbild nicht. */
function looksDifferent(before: ChangeState | null, after: ChangeState | null): boolean {
  const look = (state: ChangeState | null) => {
    const doc = state !== null && typeof state === "object" ? state.doc as unknown as Record<string, unknown> | undefined : undefined;
    return JSON.stringify({ ...doc, duration_ms: undefined });
  };
  return look(before) !== look(after);
}

function Side({ channelId, label, state, missing }: { channelId: string; label: string; state: ChangeState | null; missing: string }) {
  const doc = state !== null && typeof state === "object" ? state.doc as AlertDocument | undefined : undefined;
  return <figure>
    <figcaption>{label}</figcaption>
    {state !== null && typeof state === "object" && doc && Array.isArray(doc.layers)
      ? <AlertPreview channelId={channelId} alert={{ name: String(state.name), doc }}
        eventType={initialPreviewTypeForAlert({ id: 0, doc }, []) as never} conditions={{ v: 1, all: [] }}
        textOverride={null} caption="" />
      : <div className="cl-gone"><Icon name={missing === "Gelöscht" ? "trash" : "unknown"} size={20} />
        {state === null ? missing : "Nicht lesbar"}</div>}
  </figure>;
}
