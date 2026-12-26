import { useJump, type Jump } from "../shell/jump";
import { shownListName } from "./list-name";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import { confirmLive, mayBeLive } from "../shell/live-ask";
import type { Rule } from "../../shared/types";
import { toast } from "../shell/toast";
import { eventLabels } from "../labels";
import { rulesUsingList, useRules } from "./rule-usage";
import { revealStacked } from "./stacked";
import { toastDeleted } from "../changes/restore";

interface ListItem {
  id: number;
  record_id: string;
  name: string;
  system: boolean;
  revision: number;
}

interface ListsResponse {
  lists: ListItem[];
}

interface Member {
  user_id: string;
  login: string;
  display_name: string;
}

interface MembersResponse {
  members: Member[];
  total: number;
  next_cursor: string | null;
}

interface ConfigResponse {
  config?: Record<string, unknown>;
  block_terms?: string[];
  revision?: number;
}

interface BlockTermsDraft {
  terms: string[];
  giftUserId: string;
  suppressAnonymous: boolean;
  revision: number;
}

interface ConfigSaveBody {
  expected_revision: number;
  block_terms: string[];
  platform_gift_user_id?: string | null;
  suppress_anonymous_gifts?: boolean;
}

interface ListMutationResult {
  revision?: number;
  added?: number;
  not_found?: { values?: string[] };
}

const emptyTerms: string[] = [];
const emptyLists: ListItem[] = [];
/** Grenzen der Server-Prüfung (`src/channel/admin.ts`, `block_terms`). */
const BLOCK_TERM_LIMIT = 100;
const BLOCK_TERM_LENGTH = 100;

export function ListsSection({ channelId, active = true, jump }: { channelId: string; active?: boolean; jump?: Jump }) {
  const queryClient = useQueryClient();
  const [showGifts, setShowGifts] = useState(false);
  // An der Identität der Liste, nicht an der Position: Umbenennen sortiert um, vorbereitete Logins bleiben bei ihr.
  const [selectedRecord, setSelectedRecord] = useState<string | null>(null);
  /** Was gerade im Feld steht, samt Liste und Modus. */
  const memberEntry = useRef("");
  const [memberCursor, setMemberCursor] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [listName, setListName] = useState("");
  const [memberInput, setMemberInput] = useState("");
  const [memberBy, setMemberBy] = useState<"logins" | "user_ids">("logins");
  const [termError, setTermError] = useState("");
  const [listState, setListState] = useState<{ text: string; error: boolean } | null>(null);
  const [memberState, setMemberState] = useState<{ text: string; error: boolean } | null>(null);

  // Am Handy liegt die Speicherleiste über dem unteren Rand: Eine Meldung darf nicht darunter stehen.
  useEffect(() => {
    if (termError) document.getElementById("block-term-help")?.scrollIntoView?.({ block: "nearest" });
  }, [termError]);

  const listsQuery = useQuery({
    queryKey: keys.lists(channelId),
    queryFn: ({ signal }) => request<ListsResponse>(channelApi(channelId, "/lists"), { signal })
  });
  const lists = listsQuery.data?.lists ?? emptyLists;
  const ownLists = lists.filter((item) => !item.system);
  const blocklist = lists.find((item) => item.system);
  const activeList = lists.find((item) => item.record_id === selectedRecord) ?? ownLists[0] ?? lists[0] ?? null;
  // Auch die Vorauswahl wird festgehalten. Wechselt die Liste, wandert nichts Vorbereitetes mit.
  if (activeList && activeList.record_id !== selectedRecord) {
    setSelectedRecord(activeList.record_id);
    setMemberInput("");
    setMemberCursor(0);
    setMemberState(null);
  }
  const entry = JSON.stringify([activeList?.record_id, memberBy, memberInput]);
  useEffect(() => { memberEntry.current = entry; }, [entry]);
  const rules = useRules(channelId, active);
  const configQuery = useQuery({
    queryKey: keys.config(channelId),
    queryFn: ({ signal }) => request<ConfigResponse>(channelApi(channelId, "/config"), { signal })
  });
  const configReady = configQuery.data?.revision !== undefined;
  const serverTerms = configQuery.data?.block_terms ?? emptyTerms;
  const serverTermsRevision = configQuery.data?.revision ?? 1;
  const serverGiftUserId = typeof configQuery.data?.config?.platform_gift_user_id === "string"
    ? configQuery.data.config.platform_gift_user_id : "";
  const serverSuppressAnonymous = configQuery.data?.config?.suppress_anonymous_gifts === true;
  const serverTermsDraft = useMemo<BlockTermsDraft>(() => ({ terms: serverTerms, giftUserId: serverGiftUserId,
    suppressAnonymous: serverSuppressAnonymous, revision: serverTermsRevision }),
  [serverTerms, serverGiftUserId, serverSuppressAnonymous, serverTermsRevision]);
  const configWrite = useWrite<ConfigSaveBody, ConfigResponse>({
    channelId,
    resource: "config",
    fn: (variables) => request<ConfigResponse>(channelApi(channelId, "/config"), { method: "PUT", body: variables })
  });
  const blockTermsDraft = useDraft("lists", serverTermsDraft, {
    validate: (draft) => configReady && !configWrite.isPending && giftUserIdValid(draft.giftUserId),
    save: async (draft, confirmed) => {
      const body: ConfigSaveBody = { expected_revision: draft.revision, block_terms: draft.terms };
      const giftUserId = draft.giftUserId.trim();
      if (giftUserId !== serverGiftUserId) body.platform_gift_user_id = giftUserId === "" ? null : giftUserId;
      if (draft.suppressAnonymous !== serverSuppressAnonymous) body.suppress_anonymous_gifts = draft.suppressAnonymous;
      const saved = await configWrite.run(body, confirmed);
      if (!saved) throw new Error("Die Änderungen konnten nicht gespeichert werden.");
      toast("Änderungen gespeichert.");
      const savedConfig = saved.config;
      return {
        terms: saved.block_terms ?? draft.terms,
        giftUserId: savedConfig ? typeof savedConfig.platform_gift_user_id === "string" ? savedConfig.platform_gift_user_id : ""
          : giftUserId,
        suppressAnonymous: savedConfig ? savedConfig.suppress_anonymous_gifts === true : draft.suppressAnonymous,
        revision: saved.revision ?? draft.revision + 1
      };
    }
  });

  const search = searchInput.trim();
  const membersQuery = useQuery({
    queryKey: activeList
      ? keys.listMembers(channelId, activeList.id, { ...(search ? { q: search } : {}), cursor: String(memberCursor) })
      : keys.channel(channelId, "lists", "members", { q: search, cursor: String(memberCursor) }),
    enabled: activeList !== null,
    queryFn: ({ signal }) => {
      if (!activeList) return Promise.resolve({ members: [], total: 0, next_cursor: null });
      const params = new URLSearchParams({ limit: "30", after: String(memberCursor) });
      if (search) params.set("search", search);
      return request<MembersResponse>(channelApi(channelId, `/lists/${String(activeList.id)}/members?${params}`), { signal });
    }
  });

  const revealPane = (from: HTMLElement): void => {
    const page = from.closest(".mt-page");
    revealStacked(() => page?.querySelector(".mt-pane"));
  };

  const selectList = useCallback((item: ListItem) => {
    setSelectedRecord((previous) => {
      if (previous !== item.record_id) setMemberInput("");
      return item.record_id;
    });
    setShowGifts(false);
    setMemberCursor(0);
    setMemberState(null);
  }, []);
  useJump(jump, active, (target) => {
    if (target.kind !== "list" || (!listsQuery.data && !listsQuery.isError)) return false;
    const item = lists.find((list) => list.id === target.listId);
    if (item) selectList(item);
    return true;
  });

  const updateListRevision = useCallback((listId: number, revision: number | undefined) => {
    if (!Number.isSafeInteger(revision)) return;
    queryClient.setQueryData<ListsResponse>(keys.lists(channelId), (current) => current ? {
      ...current,
      lists: current.lists.map((item) => item.id === listId ? { ...item, revision: revision! } : item)
    } : current);
  }, [channelId, queryClient]);

  /**
   * Keine Wirkung im Stream: keine Systemliste und laut den jetzt geladenen Regeln nicht verwendet. Die Regeln im
   * Speicher können alt sein, eine in einem anderen Fenster gespeicherte Regel fehlt dort. Sonst fragen.
   */
  async function unused(listId: number): Promise<boolean> {
    // Ohne Stream fragt niemand, dann braucht es auch keine Abfrage.
    if (!mayBeLive() || !lists.some((list) => list.id === listId && !list.system)) return false;
    try {
      const { rules: current } = await request<{ rules: Rule[] }>(channelApi(channelId, "/rules"));
      return rulesUsingList(current, listId).length === 0;
    } catch { return false; }
  }

  const createListWrite = useWrite<{ name: string }, ListItem>({
    // Eine neue Liste verwendet noch keine Regel.
    ask: false,
    channelId,
    resource: "lists",
    fn: ({ name }) => request<ListItem>(channelApi(channelId, "/lists"), {
      method: "POST", body: { name, expected_revision: 0 }
    }),
    onSaved: (item) => {
      selectList(item);
      toast("Liste angelegt.");
    }
  });
  const renameListWrite = useWrite<{ id: number; name: string; revision: number; record_id: string; quiet: boolean }, ListItem>({
    ask: ({ quiet }) => quiet ? false : "save",
    channelId,
    resource: "lists",
    fn: ({ id, name, revision, record_id }) => request<ListItem>(channelApi(channelId, `/lists/${String(id)}`), {
      method: "PUT", body: { name, expected_revision: revision, expected_record_id: record_id }
    }),
    onSaved: () => toast("Liste umbenannt.")
  });
  const deleteListWrite = useWrite<{ id: number; revision: number; record_id: string; quiet: boolean }, void>({
    ask: ({ quiet }) => quiet ? false : "delete",
    channelId,
    resource: "lists",
    fn: ({ id, revision, record_id }) => request<void>(channelApi(channelId, `/lists/${String(id)}`), {
      method: "DELETE", body: { expected_revision: revision, expected_record_id: record_id }
    }),
    onSaved: (_result, { record_id }) => toastDeleted(channelId, "Liste gelöscht.", { kind: "list", key: record_id })
  });
  const addMembersWrite = useWrite<{
    list: ListItem;
    by: "logins" | "user_ids";
    values: string[];
    quiet: boolean;
  }, ListMutationResult>({
    ask: ({ quiet }) => quiet ? false : "save",
    channelId,
    resource: "lists",
    fn: ({ list, by, values }) => request<ListMutationResult>(channelApi(channelId, `/lists/${String(list.id)}/members`), {
      method: "POST", body: { [by]: values, expected_revision: list.revision, expected_record_id: list.record_id }
    }),
    onSaved: (result, variables) => {
      updateListRevision(variables.list.id, result.revision ?? variables.list.revision + 1);
      const missing = result.not_found?.values?.length ? ` Nicht gefunden: ${result.not_found.values.join(", ")}.` : "";
      toast(`${result.added ?? variables.values.length} hinzugefügt.${missing}`, result.not_found?.values?.length ? "error" : "status");
    }
  });
  const removeMemberWrite = useWrite<{ list: ListItem; member: Member; quiet: boolean }, ListMutationResult>({
    ask: ({ quiet }) => quiet ? false : "delete",
    channelId,
    resource: "lists",
    fn: ({ list, member }) => request<ListMutationResult>(
      channelApi(channelId, `/lists/${String(list.id)}/members/${encodeURIComponent(member.user_id)}`), {
        method: "DELETE", body: { expected_revision: list.revision, expected_record_id: list.record_id }
      }),
    onSaved: (result, variables) => {
      updateListRevision(variables.list.id, result.revision ?? variables.list.revision + 1);
      toast("Mitglied entfernt.");
    }
  });

  async function createList(): Promise<void> {
    const name = listName.trim();
    if (!name) {
      setListState({ text: "Gib einen Listennamen ein.", error: true });
      toast("Gib einen Listennamen ein.", "error");
      return;
    }
    const created = await createListWrite.run({ name });
    if (created) {
      setListName("");
      setListState(null);
    }
  }

  async function renameList(item: ListItem): Promise<void> {
    const name = window.prompt("Listenname", item.name)?.trim();
    if (!name || name === item.name) return;
    try { await renameListWrite.run({ id: item.id, name, revision: item.revision, record_id: item.record_id,
      quiet: await unused(item.id) }); }
    catch { /* The write hook reports the conflict or error. */ }
  }

  async function deleteList(item: ListItem): Promise<void> {
    const message = `Liste „${item.name}“ löschen?`;
    const quiet = await unused(item.id);
    const ok = quiet ? window.confirm(message) : confirmLive("delete", message);
    if (ok !== true && !(await ok)) return;
    try { await deleteListWrite.run({ id: item.id, revision: item.revision, record_id: item.record_id, quiet }, true); }
    catch { /* The write hook reports the conflict or error. */ }
  }

  async function addMembers(): Promise<void> {
    if (!activeList) return;
    const listAtRequest = activeList;
    const sent = entry;
    // Doppelte lehnt der Server ab, Logins unabhängig von der Schreibweise.
    const values = [...new Map(memberInput.split(/[\s,;]+/u)
      .map((value) => memberBy === "logins" ? value.replace(/^@/u, "") : value).filter(Boolean)
      .map((value) => [value.toLowerCase(), value])).values()];
    const problem = !values.length ? `Gib mindestens ${memberBy === "logins" ? "einen Login" : "eine Nutzer-ID"} ein.`
      : memberBy === "user_ids" && !values.every((value) => /^[0-9]{1,25}$/u.test(value))
        ? "Eine Nutzer-ID besteht nur aus Ziffern (höchstens 25)." : "";
    if (problem) {
      setMemberState({ text: problem, error: true });
      toast(problem, "error");
      return;
    }
    setMemberState(null);
    const result = await addMembersWrite.run({ list: listAtRequest, by: memberBy, values,
      quiet: await unused(listAtRequest.id) });
    if (result && memberEntry.current === sent) setMemberInput("");
  }

  async function removeMember(member: Member): Promise<void> {
    if (!activeList || membersQuery.isPlaceholderData) return;
    const list = activeList;
    await removeMemberWrite.run({ list, member, quiet: await unused(list.id) });
  }

  /** Nimmt alle Begriffe oder keinen. Kommas trennen nicht: Sie dürfen Teil eines Begriffs sein. */
  function addBlockTerms(values: string[]): boolean {
    const known = new Set(blockTermsDraft.draft.terms.map((value) => value.toLocaleLowerCase("de-DE")));
    const added = values.map((value) => value.trim()).filter((value) => {
      const key = value.toLocaleLowerCase("de-DE");
      if (!value || known.has(key)) return false;
      known.add(key);
      return true;
    });
    const free = Math.max(0, BLOCK_TERM_LIMIT - blockTermsDraft.draft.terms.length);
    const problem = added.length > free
      ? `Zu viele: ${String(added.length)} neue Begriffe, Platz für ${String(free)}. Nichts hinzugefügt.`
      : added.some((value) => value.length > BLOCK_TERM_LENGTH)
        ? `Ein Begriff darf höchstens ${String(BLOCK_TERM_LENGTH)} Zeichen haben. Nichts hinzugefügt.` : "";
    setTermError(problem);
    if (problem) return false;
    if (added.length) blockTermsDraft.setDraft({ ...blockTermsDraft.draft, terms: [...blockTermsDraft.draft.terms, ...added] });
    return true;
  }

  function addBlockTerm(): void {
    const input = document.querySelector<HTMLInputElement>("[data-block-term-input]");
    if (input && addBlockTerms([input.value])) input.value = "";
  }

  const memberMutationPending = addMembersWrite.isPending || removeMemberWrite.isPending;
  const currentMembers = membersQuery.isPlaceholderData ? [] : membersQuery.data?.members ?? [];
  const total = membersQuery.data?.total ?? currentMembers.length;
  const nextCursor = membersQuery.isPlaceholderData ? null : membersQuery.data?.next_cursor ?? null;
  const placeholderMemberRows = membersQuery.isPlaceholderData ? Math.max(1, membersQuery.data?.members.length ?? 0) : 0;

  const isBlocklist = activeList?.name.toLowerCase() === "blocklist";
  const usedBy = activeList && rules ? rulesUsingList(rules, activeList.id) : [];
  const termsFull = blockTermsDraft.draft.terms.length >= BLOCK_TERM_LIMIT;
  const giftsOn = serverGiftUserId !== "" || serverSuppressAnonymous;
  const giftIdValid = giftUserIdValid(blockTermsDraft.draft.giftUserId);
  const ruleLinks = usedBy.map((rule, index) => <span key={rule.id}>{index > 0 && ", "}
    <a href="#regeln">{rule.name || eventLabels[rule.event_type] || "Unbenannte Regel"}</a></span>);

  const listButton = (item: ListItem) => {
    const count = rules ? rulesUsingList(rules, item.id).length : 0;
    return <li key={item.id}>
      <button type="button" aria-label={shownListName(item.name)} aria-describedby={`list-note-${String(item.id)}`}
        aria-pressed={!showGifts && activeList?.id === item.id} onClick={(event) => { selectList(item); revealPane(event.currentTarget); }}>
        <span>{shownListName(item.name)}</span>
        <small id={`list-note-${String(item.id)}`}>{item.system ? "sperrt Namen und Chat"
          : !rules ? "" : count === 0 ? "ohne Regel" : `${String(count)} ${count === 1 ? "Regel" : "Regeln"}`}</small>
      </button>
    </li>;
  };

  const members = <div className="mt-members">
    <form className="mt-row member-add-row" onSubmit={(event) => { event.preventDefault(); void addMembers(); }}>
      <div className="mt-segments" role="group" aria-label="Hinzufügen nach">
        {(["logins", "user_ids"] as const).map((by) => <button type="button" key={by} aria-pressed={memberBy === by}
          onClick={() => { setMemberBy(by); setMemberState(null); }}>{by === "logins" ? "Login" : "Nutzer-ID"}</button>)}
      </div>
      <input data-member-logins autoComplete="off" inputMode={memberBy === "logins" ? "text" : "decimal"}
        aria-label={memberBy === "logins" ? "Logins hinzufügen" : "Nutzer-IDs hinzufügen"}
        placeholder={`${memberBy === "logins" ? "Logins" : "Nutzer-IDs"}, mit Komma`}
        value={memberInput} onChange={(event) => setMemberInput(event.currentTarget.value)} />
      <button type="submit" className={isBlocklist ? "btn-small" : "btn-primary"} data-member-add
        disabled={!activeList || memberMutationPending}>Hinzufügen</button>
    </form>
    <div className="mt-row member-toolbar">
      <input data-member-search aria-label="Mitglieder suchen" placeholder="Mitglieder suchen" value={searchInput}
        onChange={(event) => { setSearchInput(event.currentTarget.value); setMemberCursor(0); }} />
      <span className="mt-pager">
        <span className="mt-muted" data-member-page>{membersQuery.isPlaceholderData ? "Mitglieder werden geladen …" :
          `Seite ${String(Math.floor(memberCursor / 30) + 1)} · ${String(total)} Treffer`}</span>
        <button type="button" className="mt-icon" aria-label="Vorherige Seite" data-member-previous disabled={memberCursor === 0}
          onClick={() => setMemberCursor(Math.max(0, memberCursor - 30))}>‹</button>
        <button type="button" className="mt-icon" aria-label="Nächste Seite" data-member-next disabled={!nextCursor}
          onClick={() => { if (nextCursor !== null) setMemberCursor(Number(nextCursor)); }}>›</button>
      </span>
    </div>
    <ul className="mt-member-list" aria-label="Listenmitglieder" data-member-items aria-busy={membersQuery.isPlaceholderData}>
      {!activeList
        ? <li className="member-empty">Wähle eine Liste aus.</li>
        : membersQuery.isPlaceholderData
          ? Array.from({ length: placeholderMemberRows }, (_, index) => <li className="member-row member-row-placeholder"
            key={`loading-${String(index)}`} aria-hidden={index > 0}>{index === 0 ? "Mitglieder werden geladen …" : "\u00a0"}</li>)
          : membersQuery.error
            ? <li className="member-empty">Mitglieder konnten nicht geladen werden: {displayError(membersQuery.error)}</li>
            : currentMembers.length === 0 && !membersQuery.isPending
              ? <li className="member-empty">Keine passenden Mitglieder.</li>
              : currentMembers.map((member) => <li className="member-row" key={member.user_id}>
                <span>{member.display_name} <small>· @{member.login}</small></span>
                <button type="button" className="mt-icon" aria-label={`${member.display_name} entfernen`}
                  disabled={memberMutationPending} onClick={() => { void removeMember(member); }}>×</button>
              </li>)}
    </ul>
    <div className="mt-feedback" data-member-state aria-live="polite" data-kind={memberState?.error ? "error" : "ok"}>
      {memberState?.text ?? ""}
    </div>
  </div>;

  return <div className="mt-page">
    <h1 className="panel-title" data-panel-heading="lists">Listen</h1>
    <p className="mt-hint mt-intro">Eine Liste ist eine Gruppe von Zuschauern, die Regeln abfragen. Gespeichert wird die stabile Nutzer-ID.</p>
    <div className="mt-lists">
      <nav className="mt-index" aria-label="Listen">
        <form className="mt-row" onSubmit={(event) => { event.preventDefault(); void createList(); }}>
          <input data-list-name aria-label="Neue Liste" placeholder="Neue Liste" maxLength={64} value={listName}
            onChange={(event) => setListName(event.currentTarget.value)} />
          <button type="submit" className="btn-small" data-list-create disabled={createListWrite.isPending}>Anlegen</button>
        </form>
        <div className="mt-feedback" data-list-state aria-live="polite" data-kind={listState?.error ? "error" : "ok"}>
          {listState?.text ?? ""}
        </div>
        <ul className="mt-names mt-system">
          {blocklist && listButton(blocklist)}
          <li><button type="button" data-gifts-open aria-label="Geschenke" aria-describedby="list-note-gifts" aria-pressed={showGifts}
            onClick={(event) => { setShowGifts(true); revealPane(event.currentTarget); }}>
            <span>Geschenke</span><small id="list-note-gifts">{giftsOn ? "Filter an" : "Filter aus"}</small></button></li>
        </ul>
        <ul className="mt-names" data-list-items>
          {ownLists.map(listButton)}
          {listsQuery.error && !listsQuery.data
            ? <li role="alert">Listen konnten nicht geladen werden.{" "}
              <button type="button" className="mt-link" onClick={() => { void listsQuery.refetch(); }}>Listen erneut laden</button></li>
            : ownLists.length === 0 && !listsQuery.isPending && <li className="mt-muted">Keine eigenen Listen.</li>}
        </ul>
        <p className="mt-muted">Umbenannte Konten bleiben auf der Liste.</p>
      </nav>

      {showGifts ? <section className="mt-pane mt-narrow" data-gift-filters>
        <div className="mt-title"><h2>Geschenke</h2><span className="mt-muted">Filter für Geschenk-Abos (Gift-Subs)</span></div>
        <p className="mt-muted">Ein gefilterter Geschenk-Alert erscheint nicht; die Beschenkten werden weiterhin gezählt.</p>
        <label className="mt-stack gift-user-id">Nutzer-ID des Twitch-Absenders
          <input data-gift-user-id disabled={!configReady || configWrite.isPending} inputMode="numeric" autoComplete="off"
            placeholder="leer = Filter aus" aria-invalid={!giftIdValid} aria-describedby="gift-user-id-help"
            value={blockTermsDraft.draft.giftUserId}
            onChange={(event) => blockTermsDraft.setDraft({ ...blockTermsDraft.draft, giftUserId: event.currentTarget.value })} />
        </label>
        <p id="gift-user-id-help" className="mt-help" data-kind={giftIdValid ? "ok" : "error"}>
          {giftIdValid
            ? "Nur Ziffern, nicht der Name. So erscheinen Twitch-Geschenke nicht doppelt."
            : "Die Nutzer-ID darf nur aus Ziffern bestehen (höchstens 25)."}
        </p>
        <label className="mt-check"><input type="checkbox" data-suppress-anonymous
          disabled={!configReady || configWrite.isPending} checked={blockTermsDraft.draft.suppressAnonymous}
          onChange={(event) => blockTermsDraft.setDraft({ ...blockTermsDraft.draft, suppressAnonymous: event.currentTarget.checked })} />
          <span>Anonyme Geschenke nicht anzeigen</span></label>
        <p className="mt-help">Gilt auch für Aufstockungen durch Twitch selbst: Twitch markiert sie ebenfalls als anonym.</p>
      </section> : <section className="mt-pane">
        <div className="mt-title">
          <h2 data-members-title>{activeList ? shownListName(activeList.name) : "Mitglieder"}</h2>
          {activeList && (activeList.system
            ? <span className="mt-muted mt-push">Systemliste · nicht löschbar</span>
            : <>
              <button type="button" className="mt-link" disabled={renameListWrite.isPending}
                onClick={() => { void renameList(activeList); }}>Umbenennen</button>
              <button type="button" className="mt-link mt-danger mt-push" disabled={deleteListWrite.isPending}
                onClick={() => { void deleteList(activeList); }}>Liste löschen</button>
            </>)}
        </div>
        {isBlocklist ? <>
          <dl className="mt-facts" aria-label="Was Sperren bewirkt">
            <div><dt>Follow, Abo oder Raid</dt><dd>Alert ohne Name, Bild und Nachricht</dd></div>
            <div><dt>Chat</dt><dd>Es passiert nichts</dd></div>
            <div><dt>Topfi</dt><dd>Erfährt nichts davon</dd></div>
            {usedBy.length > 0 && <div><dt>Zusätzlich abgefragt von</dt><dd>{ruleLinks}</dd></div>}
          </dl>
        </> : <p className="mt-effect" data-list-effect>
          {!activeList || !rules ? "" : usedBy.length
            ? <>Abgefragt von {ruleLinks}</>
            : <span className="mt-muted">Noch ohne Wirkung. Keine Regel fragt diese Liste ab.</span>}
        </p>}
        <div className={isBlocklist ? "mt-two" : undefined}>
          <div className="mt-stack">{activeList && <h3>{isBlocklist ? "Konten" : "Mitglieder"}</h3>}{members}</div>
          <div className="mt-stack" data-block-terms-wrap hidden={!isBlocklist}>
            <h3>Sperrbegriffe <span className="mt-muted mt-count" data-block-term-count>
              {String(blockTermsDraft.draft.terms.length)} von {String(BLOCK_TERM_LIMIT)}</span></h3>
            <div className="mt-row">
              <input data-block-term-input aria-label="Sperrbegriff" aria-describedby="block-term-help"
                disabled={!configReady || termsFull} placeholder="Begriff eingeben" onChange={() => setTermError("")}
                onPaste={(event) => {
                  // Ein einzeiliges Feld würde Zeilen zu einem Wort zusammenkleben: Jede Zeile ist ein Begriff.
                  const lines = event.clipboardData.getData("text").split(/[\r\n]+/u).map((line) => line.trim()).filter(Boolean);
                  if (lines.length < 2) return;
                  event.preventDefault();
                  addBlockTerms(lines);
                }}
                onKeyDown={(event) => { if (event.key === "Enter") { event.preventDefault(); addBlockTerm(); } }} />
              <button type="button" className="btn-small" data-block-term-add disabled={!configReady || termsFull}
                onClick={addBlockTerm}>Hinzufügen</button>
            </div>
            <p id="block-term-help" className="mt-help mt-term-help" data-kind={termError ? "error" : "ok"}>
              <span role="alert">{termError}</span>
              {!termError && (termsFull
                ? `Voll: höchstens ${String(BLOCK_TERM_LIMIT)} Begriffe. Entferne einen, um neue hinzuzufügen.`
                : "Ein Begriff sperrt auch jeden, dessen Name ihn enthält.")}
            </p>
            <div className="mt-chips" data-block-term-chips aria-label="Aktuelle Sperrbegriffe">
              {blockTermsDraft.draft.terms.map((term) => <span className="term-chip" key={term}>
                <span>{term}</span>
                <button type="button" className="term-chip-remove" aria-label={`Sperrbegriff „${term}“ entfernen`}
                  onClick={() => { setTermError(""); blockTermsDraft.setDraft({ ...blockTermsDraft.draft,
                    terms: blockTermsDraft.draft.terms.filter((value) => value !== term) }); }}>×</button>
              </span>)}
            </div>
            <textarea className="sr-only" data-block-terms aria-hidden="true" tabIndex={-1}
              value={blockTermsDraft.draft.terms.join("\n")} onChange={(event) => {
                blockTermsDraft.setDraft({ ...blockTermsDraft.draft,
                  terms: event.currentTarget.value.split(/[\n,]/u).map((term) => term.trim()).filter(Boolean) });
              }} />
          </div>
        </div>
      </section>}
    </div>
  </div>;
}

function giftUserIdValid(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === "" || /^[0-9]{1,25}$/u.test(trimmed);
}

function channelApi(channelId: string, path: string): string {
  return `/api/c/${encodeURIComponent(channelId)}${path}`;
}
