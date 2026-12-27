import { ApiError, displayError, request } from "../data/api";
import type { PreviewSpeech, PreviewSpeechPart, VoiceAudio } from "./preview";
import type { EditorStore } from "./store";

/**
 * Die Stimme der Vorschau: holt beim Abspielen, was noch fehlt, hält den Start so lange an und spielt jeden Teil an
 * seiner Stelle. Die Uhr führt `playback.ts`.
 */

export interface PreviewVoiceService {
  load: (text: string, voice: string) => Promise<VoiceAudio>;
  /** Warum die Vorschau stumm bleibt; je Abspielen einmal pro Grund. */
  onIssue: (text: string) => void;
}

export interface PreviewVoice {
  /** Nach jeder Änderung der Szene. */
  follow: (speech: PreviewSpeech) => void;
  /** Vor dem Start der Uhr: holt fehlende Stimmen. `true`, solange der Start auf sie wartet. */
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

/** Der Server gibt dem Anbieter 4 s; danach läuft die Vorschau stumm. */
export const VOICE_WAIT_MS = 6_000;
/** So lange muss ein Text unverändert sein, bis ihn ein neuer Durchlauf der Schleife holt: nie mitten im Tippen. */
const TYPING_MS = 1_500;
/** Eine Stimme, die weniger als das nach ihrem Anfang einsetzt, beginnt bei 0. */
const SEEK_MIN_MS = 50;

const REJECTED = "Der Text enthält einen Sperrbegriff oder einen Link.";
const FAILED = "Sie ließ sich nicht erzeugen.";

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
  /** Der Start wartet nicht mehr auf eine Stimme, die ausbleibt. */
  onSettled: () => void): PreviewVoice {
  const view = document.defaultView ?? window;
  const elements = new Map<string, HTMLAudioElement>();
  const pending = new Set<string>();
  /** Zu spät gekommen: gilt erst ab dem nächsten Durchlauf, damit die laufende Szene nicht springt. */
  const arrived = new Map<string, VoiceAudio>();
  /** In diesem Abspielen ausgeblieben. */
  const failed = new Set<string>();
  /** Geholt, aber die Datei ließ sich nicht laden. */
  const broken = new Set<string>();
  const told = new Set<string>();
  /** Worauf der Start gerade wartet. */
  let awaited: string[] = [];
  let speaking: { key: string; startMs: number; element: HTMLAudioElement } | null = null;
  let waitTimer: number | undefined;
  /** Noch nichts geholt seit dem Klick auf „Abspielen“. */
  let fresh = true;
  let texts: string | null = null;
  let changedAt = -Infinity;
  let disposed = false;

  const soundOn = (): boolean => store.getSnapshot().preview.sound;
  const typing = (): boolean => !fresh && Date.now() - changedAt < TYPING_MS;
  const missing = ({ parts }: PreviewSpeech): PreviewSpeechPart[] =>
    soundOn() ? parts.filter((part) => !part.audio && !failed.has(part.key)) : [];

  function tell(reason: string): void {
    if (told.has(reason)) return;
    told.add(reason);
    service.onIssue(`Stimme fehlt in der Vorschau: ${reason}`);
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
    view.clearTimeout(waitTimer);
    waitTimer = undefined;
    if (store.getSnapshot().preview.loadingVoice) store.actions.setPreview({ loadingVoice: false });
  }

  function elementOf(audio: VoiceAudio, key: string): HTMLAudioElement {
    let element = elements.get(audio.url);
    if (!element) {
      element = document.createElement("audio");
      element.preload = "auto";
      element.addEventListener("error", () => {
        if (disposed || broken.has(key)) return;
        broken.add(key);
        elements.delete(audio.url);
        tell("Sie ließ sich nicht laden.");
      });
      element.src = audio.url;
      elements.set(audio.url, element);
    }
    return element;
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
  }

  return {
    follow({ parts }) {
      const next = parts.map((part) => part.key).join("\n");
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
      if (awaited.length === 0) {
        stopWaiting();
        if (soundOn()) for (const { audio, key } of speech.parts) if (audio && !broken.has(key)) elementOf(audio, key);
        return false;
      }
      if (!store.getSnapshot().preview.loadingVoice) store.actions.setPreview({ loadingVoice: true });
      waitTimer ??= view.setTimeout(() => {
        waitTimer = undefined;
        for (const key of awaited) failed.add(key);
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
      // Der zuletzt begonnene Teil. Er darf ausklingen, denn seine Länge ist aus der Dateigröße gerechnet.
      const due = soundOn() ? parts.filter((part) => part.audio && part.span && part.span.startMs <= now && !broken.has(part.key)).at(-1)
        : undefined;
      if (round || due?.key !== speaking?.key || due?.span?.startMs !== speaking?.startMs) silence();
      if (speaking) { speaking.element.volume = volume; return; }
      if (!due?.audio || !due.span || now >= due.span.endMs) return;
      const element = elementOf(due.audio, due.key);
      const offsetMs = now - due.span.startMs;
      element.currentTime = offsetMs >= SEEK_MIN_MS ? offsetMs / 1_000 : 0;
      element.volume = volume;
      speaking = { key: due.key, startMs: due.span.startMs, element };
      void element.play().catch(() => undefined);
    },
    silence,
    end,
    dispose() {
      end();
      disposed = true;
      elements.clear();
    }
  };
}
