import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { displayError, request } from "../data/api";
import { keys } from "../data/keys";
import { useWrite } from "../data/writes";
import { useDraft } from "../shell/drafts";
import { toast } from "../shell/toast";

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

export function ListsSection({ channelId }: { channelId: string }) {
  const queryClient = useQueryClient();
  const [selectedListId, setSelectedListId] = useState<number | null>(null);
  const selectedListIdRef = useRef<number | null>(null);
  const [memberCursor, setMemberCursor] = useState(0);
  const [searchInput, setSearchInput] = useState("");
  const [listName, setListName] = useState("");
  const [memberLogins, setMemberLogins] = useState("");
  const [listState, setListState] = useState<{ text: string; error: boolean } | null>(null);
  const [memberState, setMemberState] = useState<{ text: string; error: boolean } | null>(null);

  const listsQuery = useQuery({
    queryKey: keys.lists(channelId),
    queryFn: ({ signal }) => request<ListsResponse>(channelApi(channelId, "/lists"), { signal })
  });
  const lists = listsQuery.data?.lists ?? emptyLists;
  useEffect(() => {
    if (selectedListIdRef.current === null && lists.length > 0) selectedListIdRef.current = lists[0]!.id;
  }, [lists]);
  const activeList = lists.find((item) => item.id === selectedListId) ?? lists[0] ?? null;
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
    save: async (draft) => {
      const body: ConfigSaveBody = { expected_revision: draft.revision, block_terms: draft.terms };
      const giftUserId = draft.giftUserId.trim();
      if (giftUserId !== serverGiftUserId) body.platform_gift_user_id = giftUserId === "" ? null : giftUserId;
      if (draft.suppressAnonymous !== serverSuppressAnonymous) body.suppress_anonymous_gifts = draft.suppressAnonymous;
      const saved = await configWrite.run(body);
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

  const selectList = useCallback((item: ListItem) => {
    selectedListIdRef.current = item.id;
    setSelectedListId(item.id);
    setMemberCursor(0);
    setMemberState(null);
  }, []);

  const updateListRevision = useCallback((listId: number, revision: number | undefined) => {
    if (!Number.isSafeInteger(revision)) return;
    queryClient.setQueryData<ListsResponse>(keys.lists(channelId), (current) => current ? {
      ...current,
      lists: current.lists.map((item) => item.id === listId ? { ...item, revision: revision! } : item)
    } : current);
  }, [channelId, queryClient]);

  const createListWrite = useWrite<{ name: string }, ListItem>({
    channelId,
    resource: "lists",
    fn: ({ name }) => request<ListItem>(channelApi(channelId, "/lists"), {
      method: "POST", body: { name, expected_revision: 0 }
    }),
    onSaved: (item) => {
      selectedListIdRef.current = item.id;
      setSelectedListId(item.id);
      setMemberCursor(0);
      toast("Liste angelegt.");
    }
  });
  const renameListWrite = useWrite<{ id: number; name: string; revision: number; record_id: string }, ListItem>({
    channelId,
    resource: "lists",
    fn: ({ id, name, revision, record_id }) => request<ListItem>(channelApi(channelId, `/lists/${String(id)}`), {
      method: "PUT", body: { name, expected_revision: revision, expected_record_id: record_id }
    }),
    onSaved: () => toast("Liste umbenannt.")
  });
  const deleteListWrite = useWrite<{ id: number; revision: number; record_id: string }, void>({
    channelId,
    resource: "lists",
    fn: ({ id, revision, record_id }) => request<void>(channelApi(channelId, `/lists/${String(id)}`), {
      method: "DELETE", body: { expected_revision: revision, expected_record_id: record_id }
    }),
    onSaved: (_data, variables) => {
      if (selectedListIdRef.current === variables.id) {
        selectedListIdRef.current = null;
        setSelectedListId(null);
      }
      toast("Liste gelöscht.");
    }
  });
  const addMembersWrite = useWrite<{
    list: ListItem;
    logins: string[];
  }, ListMutationResult>({
    channelId,
    resource: "lists",
    fn: ({ list, logins }) => request<ListMutationResult>(channelApi(channelId, `/lists/${String(list.id)}/members`), {
      method: "POST", body: { logins, expected_revision: list.revision, expected_record_id: list.record_id }
    }),
    onSaved: (result, variables) => {
      updateListRevision(variables.list.id, result.revision ?? variables.list.revision + 1);
      const missing = result.not_found?.values?.length ? ` Nicht gefunden: ${result.not_found.values.join(", ")}.` : "";
      toast(`${result.added ?? variables.logins.length} hinzugefügt.${missing}`, result.not_found?.values?.length ? "error" : "status");
    }
  });
  const removeMemberWrite = useWrite<{ list: ListItem; member: Member }, ListMutationResult>({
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
    try { await renameListWrite.run({ id: item.id, name, revision: item.revision, record_id: item.record_id }); }
    catch { /* The write hook reports the conflict or error. */ }
  }

  async function deleteList(item: ListItem): Promise<void> {
    if (!window.confirm(`Liste „${item.name}“ löschen?`)) return;
    await deleteListWrite.run({ id: item.id, revision: item.revision, record_id: item.record_id });
  }

  async function addMembers(): Promise<void> {
    if (!activeList) return;
    const listAtRequest = activeList;
    const logins = memberLogins.split(/[\s,;]+/u).map((value) => value.trim().replace(/^@/u, "")).filter(Boolean);
    if (!logins.length) {
      setMemberState({ text: "Gib mindestens einen Login ein.", error: true });
      toast("Gib mindestens einen Login ein.", "error");
      return;
    }
    setMemberState(null);
    const result = await addMembersWrite.run({ list: listAtRequest, logins });
    if (result && selectedListIdRef.current === listAtRequest.id) setMemberLogins("");
  }

  async function removeMember(member: Member): Promise<void> {
    if (!activeList || membersQuery.isPlaceholderData) return;
    await removeMemberWrite.run({ list: activeList, member });
  }

  function addBlockTerm(): void {
    const input = document.querySelector<HTMLInputElement>("[data-block-term-input]");
    const term = input?.value.trim() ?? "";
    if (!input || !term) return;
    if (blockTermsDraft.draft.terms.some((value) => value.toLocaleLowerCase("de-DE") === term.toLocaleLowerCase("de-DE"))) {
      input.value = "";
      return;
    }
    blockTermsDraft.setDraft({ ...blockTermsDraft.draft, terms: [...blockTermsDraft.draft.terms, term] });
    input.value = "";
  }

  const memberMutationPending = addMembersWrite.isPending || removeMemberWrite.isPending;
  const currentMembers = membersQuery.isPlaceholderData ? [] : membersQuery.data?.members ?? [];
  const total = membersQuery.data?.total ?? currentMembers.length;
  const nextCursor = membersQuery.isPlaceholderData ? null : membersQuery.data?.next_cursor ?? null;
  const placeholderMemberRows = membersQuery.isPlaceholderData ? Math.max(1, membersQuery.data?.members.length ?? 0) : 0;

  return <>
    <div>
      <h1 className="panel-title" data-panel-heading="lists">Listen</h1>
      <p className="panel-intro">Listen speichern Twitch-Nutzer anhand ihrer stabilen Nutzer-ID.</p>
    </div>
    <div className="list-layout">
      <section className="card">
        <div className="card-head">
          <h2>Eigene Listen</h2>
          <div className="toolbar">
            <label className="list-name-field">Neue Liste<input data-list-name maxLength={64} value={listName}
              onChange={(event) => setListName(event.currentTarget.value)} /></label>
            <button type="button" data-list-create disabled={createListWrite.isPending} onClick={() => { void createList(); }}>Anlegen</button>
          </div>
        </div>
        <div data-list-items>
          {lists.length === 0 && !listsQuery.isPending ? "Keine Listen vorhanden." : lists.map((item) => <div className="list-row" key={item.id}>
            <button type="button" aria-pressed={activeList?.id === item.id} onClick={() => selectList(item)}>{shownListName(item.name)}</button>
            {item.system
              ? <span className="badge">Systemliste · nicht löschbar</span>
              : <>
                <button type="button" disabled={renameListWrite.isPending} onClick={() => { void renameList(item); }}>Umbenennen</button>
                <button type="button" disabled={deleteListWrite.isPending} onClick={() => { void deleteList(item); }}>Löschen</button>
              </>}
          </div>)}
        </div>
        <div className="section-state" data-list-state aria-live="polite" data-kind={listState?.error ? "error" : "ok"} hidden>
          {listState?.text ?? ""}
        </div>
      </section>
      <section className="card">
        <div className="card-head">
          <h2 data-members-title>{activeList ? `Mitglieder von ${shownListName(activeList.name)}` : "Mitglieder"}</h2>
          <div className="member-toolbar">
            <label>Suche<input data-member-search placeholder="Login oder Anzeigename" value={searchInput}
              onChange={(event) => { setSearchInput(event.currentTarget.value); setMemberCursor(0); }} /></label>
            <span data-member-page>{membersQuery.isPlaceholderData ? "Mitglieder werden geladen …" :
              `Seite ${String(Math.floor(memberCursor / 30) + 1)} · ${String(total)} Treffer`}</span>
            <button type="button" aria-label="Vorherige Seite" data-member-previous disabled={memberCursor === 0}
              onClick={() => setMemberCursor(Math.max(0, memberCursor - 30))}>‹</button>
            <button type="button" aria-label="Nächste Seite" data-member-next disabled={!nextCursor}
              onClick={() => { if (nextCursor !== null) setMemberCursor(Number(nextCursor)); }}>›</button>
          </div>
        </div>
        <div className="member-table-scroll">
          <table className="member-table" aria-label="Listenmitglieder">
            <thead><tr><th>Mitglied</th><th>Aktion</th></tr></thead>
            <tbody data-member-items aria-busy={membersQuery.isPlaceholderData}>
              {!activeList
                ? <tr><td className="member-empty" colSpan={2}>Wähle eine Liste aus.</td></tr>
              : membersQuery.isPlaceholderData
                ? Array.from({ length: placeholderMemberRows }, (_, index) => <tr className="member-row member-row-placeholder"
                  key={`loading-${String(index)}`} aria-hidden={index > 0}>
                  <td colSpan={2}>{index === 0 ? "Mitglieder werden geladen …" : "\u00a0"}</td>
                </tr>)
                : membersQuery.error
                  ? <tr><td className="member-empty" colSpan={2}>Mitglieder konnten nicht geladen werden: {displayError(membersQuery.error)}</td></tr>
                  : currentMembers.length === 0 && !membersQuery.isPending
                    ? <tr><td className="member-empty" colSpan={2}>Keine passenden Mitglieder.</td></tr>
                    : currentMembers.map((member) => <tr className="member-row" key={member.user_id}>
                      <td>{member.display_name} · @{member.login}</td>
                      <td><button type="button" disabled={memberMutationPending} onClick={() => { void removeMember(member); }}>Entfernen</button></td>
                    </tr>)}
            </tbody>
          </table>
        </div>
        <div className="toolbar member-add-row">
          <label>Logins hinzufügen<input data-member-logins autoComplete="off" placeholder="Login oder Anzeigename"
            value={memberLogins} onChange={(event) => setMemberLogins(event.currentTarget.value)} /></label>
          <button type="button" data-member-add disabled={!activeList || memberMutationPending}
            onClick={() => { void addMembers(); }}>Hinzufügen</button>
        </div>
        <div className="block-term-group" data-block-terms-wrap hidden={activeList?.name.toLowerCase() !== "blocklist"}>
          <label>Sperrbegriffe
            <div className="term-chips" data-block-term-chips aria-label="Aktuelle Sperrbegriffe">
              {blockTermsDraft.draft.terms.map((term) => <span className="term-chip" key={term}>
                <span>{term}</span>
                <button type="button" className="term-chip-remove" aria-label={`Sperrbegriff „${term}“ entfernen`}
                  onClick={() => blockTermsDraft.setDraft({ ...blockTermsDraft.draft,
                    terms: blockTermsDraft.draft.terms.filter((value) => value !== term) })}>×</button>
              </span>)}
            </div>
            <div className="term-entry-row">
              <input data-block-term-input disabled={!configReady} placeholder="Begriff eingeben" onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); addBlockTerm(); }
              }} />
              <button type="button" className="btn-small" data-block-term-add disabled={!configReady} onClick={addBlockTerm}>Hinzufügen</button>
            </div>
            <textarea className="sr-only" data-block-terms aria-hidden="true" tabIndex={-1}
              value={blockTermsDraft.draft.terms.join("\n")} onChange={(event) => {
                blockTermsDraft.setDraft({ ...blockTermsDraft.draft,
                  terms: event.currentTarget.value.split(/[\n,]/u).map((term) => term.trim()).filter(Boolean) });
              }} />
          </label>
        </div>
        <div className="section-state" data-member-state aria-live="polite" data-kind={memberState?.error ? "error" : "ok"} hidden>
          {memberState?.text ?? ""}
        </div>
      </section>
    </div>
    <section className="card gift-card" data-gift-filters>
      <div className="card-head"><h2>Geschenke</h2></div>
      <p className="panel-intro">Filter für Geschenk-Abos (Gift-Subs). Ein gefilterter Geschenk-Alert erscheint nicht;
        die beschenkten Zuschauer werden weiterhin gezählt.</p>
      <label className="gift-user-id">Nutzer-ID des Twitch-Absenders
        <input data-gift-user-id disabled={!configReady || configWrite.isPending} inputMode="numeric" autoComplete="off" placeholder="leer = Filter aus"
          aria-invalid={!giftUserIdValid(blockTermsDraft.draft.giftUserId)}
          aria-describedby="gift-user-id-help" value={blockTermsDraft.draft.giftUserId}
          onChange={(event) => blockTermsDraft.setDraft({ ...blockTermsDraft.draft, giftUserId: event.currentTarget.value })} />
      </label>
      <p id="gift-user-id-help" className="section-state" data-kind={giftUserIdValid(blockTermsDraft.draft.giftUserId) ? "ok" : "error"}>
        {giftUserIdValid(blockTermsDraft.draft.giftUserId)
          ? "Geschenke dieses Kontos werden nicht als Alert gezeigt, damit Twitch-Geschenke nicht doppelt erscheinen. Die Nutzer-ID besteht nur aus Ziffern, nicht aus dem Namen."
          : "Die Nutzer-ID darf nur aus Ziffern bestehen (höchstens 25)."}
      </p>
      <label className="property-check"><input type="checkbox" data-suppress-anonymous
        disabled={!configReady || configWrite.isPending} checked={blockTermsDraft.draft.suppressAnonymous}
        onChange={(event) => blockTermsDraft.setDraft({ ...blockTermsDraft.draft, suppressAnonymous: event.currentTarget.checked })} />
        <span>Anonyme Geschenke nicht anzeigen</span></label>
      <p className="section-state">Twitch markiert Aufstockungen durch Twitch selbst ebenfalls als anonym. Mit diesem Schalter
        entfällt deshalb jedes anonyme Geschenk, auch das eines Zuschauers.</p>
    </section>
  </>;
}

function giftUserIdValid(value: string): boolean {
  const trimmed = value.trim();
  return trimmed === "" || /^[0-9]{1,25}$/u.test(trimmed);
}

function channelApi(channelId: string, path: string): string {
  return `/api/c/${encodeURIComponent(channelId)}${path}`;
}

function shownListName(name: string): string {
  return name.toLowerCase() === "blocklist" ? "Sperrliste" : name;
}
