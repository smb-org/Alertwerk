import { ApiError, displayError, request } from "../data/api";
import type { PreviewSpeech, PreviewSpeechPart, VoiceAudio } from "./preview";
import type { EditorStore } from "./store";

/**
 * Die Stimme der Vorschau: holt beim Abspielen, was noch fehlt, hält den Start so lange an und spielt jeden Teil an
 * seiner Stelle. Die Uhr führt `playback.ts`.
 */

/** `isBlocked`: Der Browser hat den Ton abgelehnt; ein neuer Klick kann helfen. */
export type PreviewIssue = (text: string, isBlocked: boolean) => void;

export interface PreviewVoiceService {
  load: (text: string, voice: string) => Promise<VoiceAudio>;
  /** Warum die Vorschau stumm bleibt; je Abspielen einmal pro Grund. */
  onIssue: PreviewIssue;
}

export interface PreviewVoice {
  /** Im Klick aufzurufen: Danach darf die Stimme auch nach dem Warten noch einsetzen. */
  unlock: () => void;
  /** Nach jeder Änderung der Szene. */
  follow: (speech: PreviewSpeech) => void;
  /** Vor dem Start der Uhr: holt und lädt fehlende Stimmen. `true`, solange der Start auf sie wartet. */
  prepare: (speech: PreviewSpeech) => boolean;
  /** Ob der nächste Durchlauf erst durch `prepare` muss. */
  needsPrepare: (speech: PreviewSpeech) => boolean;
  /** Spielt, was am Abspielkopf zu hören ist; `round` setzt neu an. */
  sync: (speech: PreviewSpeech, volume: number, round: boolean) => void;
  silence: () => void;
  /** Das Abspielen ist vorbei; das nächste versucht Fehlgeschlagenes wieder. */
  end: () => void;
  dispose: () => void;
}

/** Frist für Holen und Laden zusammen; der Server gibt dem Anbieter 4 s. Danach läuft die Vorschau ohne das, was fehlt. */
export const VOICE_WAIT_MS = 6_000;
/** So lange muss ein Text unverändert sein, bis ihn ein neuer Durchlauf der Schleife holt: nie mitten im Tippen. */
const TYPING_MS = 1_500;
/** Eine Stimme, die weniger als das nach ihrem Anfang einsetzt, beginnt bei 0. */
const SEEK_MIN_MS = 50;
/** `HTMLMediaElement.HAVE_FUTURE_DATA` */
const HAVE_FUTURE_DATA = 3;

const REJECTED = "Der Text enthält einen Sperrbegriff oder einen Link.";
const FAILED = "Sie ließ sich nicht erzeugen.";

/** Ein Audioelement und was gerade darin steht. */
interface Player { element: HTMLAudioElement; url: string | null; key: string | null }

export async function loadPreviewVoice(channelId: string, text: string, voice: string): Promise<VoiceAudio> {
  const { url, ms } = await request<VoiceAudio>(`/api/c/${encodeURIComponent(channelId)}/voices/preview`, {
    method: "POST", body: { text, voice }, signal: AbortSignal.timeout(15_000)
  });
  return { url, ms };
}

function issueText(error: unknown): string {
  if (!(error instanceof ApiError)) return FAILED;
  if (error.code === "rate_limited") return "Zu viele neue Texte in kurzer Zeit. Bitte warte eine Minute.";
  if (error.code === "voice_policy_rejected") return REJECTED;
  if (error.status === 401) return displayError(error);
  // Ohne Zugriff auf den Kanal antwortet der Server mit 404.
  if (error.status === 403 || error.status === 404) return "Du hast keinen Zugriff auf diesen Kanal.";
  return FAILED;
}

export function createPreviewVoice(store: EditorStore, service: PreviewVoiceService, document: Document,
  /** Eine Stimme ist spielbar oder bleibt aus: Der Start ist neu zu prüfen. */
  onSettled: () => void): PreviewVoice {
  const view = document.defaultView ?? window;
  const players: Player[] = [];
  const pending = new Set<string>();
  /** Zu spät gekommen: gilt erst ab dem nächsten Durchlauf, damit die laufende Szene nicht springt. */
  const arrived = new Map<string, VoiceAudio>();
  /** In diesem Abspielen ausgeblieben. */
  const failed = new Set<string>();
  /** Geholt, aber die Datei ließ sich nicht laden. */
  const broken = new Set<string>();
  /** Bis zur Frist nicht spielbar; der nächste Durchlauf versucht es wieder. */
  const late = new Set<string>();
  const told = new Set<string>();
  /** Worauf der Start gerade wartet: auf die Antwort des Servers und auf die Datei. */
  let awaited: string[] = [];
  let loading: string[] = [];
  /** Teile der gezeigten Szene. */
  let current: string[] = [];
  let speaking: { key: string; startMs: number; element: HTMLAudioElement } | null = null;
  let waitTimer: number | undefined;
  /** Noch nichts geholt seit dem Klick auf „Abspielen“. */
  let fresh = true;
  let texts: string | null = null;
  let changedAt = -Infinity;
  /** Der Browser hat abgelehnt; der nächste Klick gibt die Elemente erneut frei. */
  let blocked = false;
  let disposed = false;

  const soundOn = (): boolean => store.getSnapshot().preview.sound;
  const typing = (): boolean => !fresh && Date.now() - changedAt < TYPING_MS;
  const missing = ({ parts }: PreviewSpeech): PreviewSpeechPart[] =>
    soundOn() ? parts.filter((part) => !part.audio && !failed.has(part.key)) : [];

  function tell(reason: string, isBlocked = false): void {
    if (told.has(reason)) return;
    told.add(reason);
    service.onIssue(`Stimme fehlt in der Vorschau: ${reason}`, isBlocked);
  }

  function adopt(): boolean {
    if (arrived.size === 0) return false;
    const audios = [...arrived];
    arrived.clear();
    for (const [key, audio] of audios) store.actions.setVoiceAudio(key, audio);
    return true;
  }

  function load({ key, text, voice }: PreviewSpeechPart): void {
    pending.add(key);
    service.load(text, voice).then((audio) => {
      pending.delete(key);
      if (disposed) return;
      const { preview } = store.getSnapshot();
      if (preview.playing && !preview.waiting) arrived.set(key, audio);
      else store.actions.setVoiceAudio(key, audio);
    }, (error: unknown) => {
      pending.delete(key);
      if (disposed || !awaited.includes(key)) return;
      failed.add(key);
      tell(issueText(error));
      onSettled();
    });
  }

  function stopWaiting(): void {
    awaited = [];
    loading = [];
    view.clearTimeout(waitTimer);
    waitTimer = undefined;
    if (store.getSnapshot().preview.loadingVoice) store.actions.setPreview({ loadingVoice: false });
  }

  function createPlayer(): Player {
    const player: Player = { element: document.createElement("audio"), url: null, key: null };
    player.element.preload = "auto";
    player.element.addEventListener("canplay", () => { if (loading.length > 0) onSettled(); });
    player.element.addEventListener("error", () => {
      const { key } = player;
      if (disposed || key === null) return;
      player.url = player.key = null;
      if (!store.getSnapshot().preview.playing) { store.actions.setVoiceAudio(key, null); return; }
      broken.add(key);
      if (soundOn() && current.includes(key)) tell("Sie ließ sich nicht laden.");
      if (loading.includes(key)) onSettled();
    });
    return player;
  }

  /** Höchstens zwei Teile sprechen in einer Szene; dieselben Elemente bleiben, weil der Browser sie einzeln freigibt. */
  function playerOf({ audio, key }: PreviewSpeechPart, parts: readonly PreviewSpeechPart[]): Player {
    const url = audio!.url;
    const known = players.find((player) => player.url === url);
    if (known) return known;
    let player = players.find((item) => !parts.some((part) => part.audio?.url === item.url));
    if (!player) players.push(player = createPlayer());
    player.url = url;
    player.key = key;
    player.element.src = url;
    player.element.load();
    return player;
  }

  function silence(): void {
    speaking?.element.pause();
    speaking = null;
  }

  function end(): void {
    silence();
    stopWaiting();
    fresh = true;
    texts = null;
    changedAt = -Infinity;
    failed.clear();
    told.clear();
    adopt();
    for (const key of broken) store.actions.setVoiceAudio(key, null);
    broken.clear();
    late.clear();
  }

  const isReady = (player: Player): boolean => player.element.readyState >= HAVE_FUTURE_DATA;

  return {
    unlock() {
      if (players.length > 0 && !blocked) return;
      blocked = false;
      while (players.length < 2) players.push(createPlayer());
      for (const { element } of players) {
        void element.play().catch(() => undefined);
        element.pause();
      }
    },
    follow({ parts }) {
      current = parts.map((part) => part.key);
      const next = current.join("\n");
      if (texts !== null && texts !== next) changedAt = Date.now();
      texts = next;
    },
    prepare(speech) {
      // Die übernommenen Längen ergeben eine neue Szene, mit ihr kommt der nächste Aufruf.
      if (adopt()) return true;
      if (speech.rejected && soundOn()) tell(REJECTED);
      const open = missing(speech);
      if (!typing()) for (const part of open) if (!pending.has(part.key)) load(part);
      fresh = false;
      awaited = open.filter((part) => pending.has(part.key)).map((part) => part.key);
      loading = soundOn() ? speech.parts.filter((part) => part.audio && !broken.has(part.key) && !late.has(part.key) &&
        !isReady(playerOf(part, speech.parts))).map((part) => part.key) : [];
      if (awaited.length + loading.length === 0) {
        stopWaiting();
        return false;
      }
      if (!store.getSnapshot().preview.loadingVoice) store.actions.setPreview({ loadingVoice: true });
      waitTimer ??= view.setTimeout(() => {
        waitTimer = undefined;
        for (const key of awaited) failed.add(key);
        for (const key of loading) late.add(key);
        tell("Sie braucht gerade zu lange.");
        onSettled();
      }, VOICE_WAIT_MS);
      return true;
    },
    needsPrepare(speech) {
      return arrived.size > 0 || missing(speech).some((part) => pending.has(part.key) || !typing());
    },
    sync({ parts }, volume, round) {
      const now = store.getTimeSnapshot();
      if (round) for (const { key } of players.filter(isReady)) if (key !== null) late.delete(key);
      // Der zuletzt begonnene Teil. Er darf ausklingen, denn seine Länge ist aus der Dateigröße gerechnet.
      const due = soundOn() ? parts.filter((part) => part.audio && part.span && part.span.startMs <= now &&
        !broken.has(part.key) && !late.has(part.key)).at(-1)
        : undefined;
      if (round || due?.key !== speaking?.key || due?.span?.startMs !== speaking?.startMs) silence();
      if (speaking) { speaking.element.volume = volume; return; }
      if (!due?.audio || !due.span || now >= due.span.endMs) return;
      const { element } = playerOf(due, parts);
      const offsetMs = now - due.span.startMs;
      element.currentTime = offsetMs >= SEEK_MIN_MS ? offsetMs / 1_000 : 0;
      element.volume = volume;
      speaking = { key: due.key, startMs: due.span.startMs, element };
      // Ein Abbruch durch das eigene `pause()` ist kein Fehler, eine kaputte Datei meldet das Element selbst.
      void element.play().catch((error: unknown) => {
        if (speaking?.element === element && error instanceof Error && error.name === "NotAllowedError") {
          blocked = true;
          tell("Der Browser hat sie blockiert. Klick noch einmal auf „Abspielen“.", true);
        }
      });
    },
    silence,
    end,
    dispose() {
      end();
      disposed = true;
      players.length = 0;
    }
  };
}
