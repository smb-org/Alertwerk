import type { VoicePosition } from "../../src/shared/types";

/**
 * Zeitabläufe aus docs/designs/sprachausgabe-ablauf.md, 2.2: Video 10 s mit genauer Dauer, Ansage 3 s, Nachricht 5 s,
 * kein Sound, keine Animation. Alle Zeiten in Sekunden ab Start der Uhr.
 */
export type Seconds = [from: number, to: number];

export interface VoiceOrderCase {
  video: Seconds;
  /** Ab wann „Nach der Sprachausgabe“ und „Mit der Sprachausgabe“ greifen (4.3). */
  anchor: number;
  announcement: Seconds;
  end: number;
}

export interface VoiceOrderRow {
  nr: number;
  announcement: VoicePosition;
  message: VoicePosition;
  withMessage: VoiceOrderCase & { message: Seconds };
  /** Der Zuschauer hat nichts geschrieben; vorgelesen würde die Nachricht. */
  withoutMessage: VoiceOrderCase;
}

const row = (nr: number, announcement: VoicePosition, message: VoicePosition,
  [video, said, read, anchor, end]: [Seconds, Seconds, Seconds, number, number],
  [aloneVideo, alone, aloneAnchor, aloneEnd]: [Seconds, Seconds, number, number]): VoiceOrderRow => ({ nr, announcement, message,
  withMessage: { video, announcement: said, message: read, anchor, end },
  withoutMessage: { video: aloneVideo, announcement: alone, anchor: aloneAnchor, end: aloneEnd } });

export const VOICE_ORDER_TIMES: VoiceOrderRow[] = [
  row(1, "before", "before", [[8, 18], [0, 3], [3, 8], 8, 18], [[3, 13], [0, 3], 3, 13]),
  row(2, "before", "with", [[3, 13], [0, 3], [3, 8], 8, 13], [[3, 13], [0, 3], 3, 13]),
  row(3, "before", "after", [[3, 13], [0, 3], [13, 18], 18, 20], [[3, 13], [0, 3], 13, 13]),
  row(4, "with", "before", [[5, 15], [5, 8], [0, 5], 8, 15], [[0, 10], [0, 3], 3, 10]),
  row(5, "with", "with", [[0, 10], [0, 3], [3, 8], 8, 10], [[0, 10], [0, 3], 3, 10]),
  row(6, "with", "after", [[0, 10], [0, 3], [10, 15], 15, 17], [[0, 10], [0, 3], 10, 10]),
  row(7, "after", "before", [[5, 15], [15, 18], [0, 5], 18, 20], [[0, 10], [10, 13], 13, 15]),
  row(8, "after", "with", [[0, 10], [10, 13], [0, 5], 13, 15], [[0, 10], [10, 13], 13, 15]),
  row(9, "after", "after", [[0, 10], [10, 13], [13, 18], 18, 20], [[0, 10], [10, 13], 13, 15])
];
