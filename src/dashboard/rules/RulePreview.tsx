import type { AlertDocument, Rule } from "../../shared/types";
import { sceneRatioStyle, useSavedSceneSize } from "../data/scene-size";
import { TopfiScenePreview } from "../editor/TopfiScenePreview";
import { AlertPreview, PreviewText } from "../sections/AlertPreview";
import { previewOfRule } from "./rule-preview";
import type { TestSample } from "./rule-test-values";

/** Ob die Daten da sind, von denen die Vorschau abhängt. */
export type PreviewSource = "ready" | "loading" | "failed";

const sourceMessages = { loading: "Vorschau wird geladen …", failed: "Die Vorschau ist nicht verfügbar." };

/**
 * Vorschau der gewählten Regel mit ihren ungespeicherten Änderungen. `checkedText` ist der Text aus
 * „Würde die Regel greifen?“ und steht anstelle der Bildunterschrift. `sample` sind die Testwerte der Regel.
 */
export function RulePreview({ channelId, rule, ruleSource, forcedIndex, alerts, alertSource, checkedText, sample }: {
  channelId: string; rule: Rule; ruleSource: PreviewSource; forcedIndex: number | null;
  alerts: ReadonlyArray<{ id: number; name: string; doc?: AlertDocument }>; alertSource: PreviewSource; checkedText: string | null;
  sample: TestSample;
}) {
  const sceneSize = useSavedSceneSize(channelId);
  const result = ruleSource === "ready" ? previewOfRule(rule, forcedIndex) : null;
  const variant = result?.variant
    ? `Variante ${String(result.variant.index + 1)} von ${String(result.variant.count)} · ${String(result.variant.weight)} %` : null;

  if (result?.kind === "topfi") return <>
    <TopfiScenePreview channelId={channelId} />
    <PreviewText variant={variant} caption={checkedText ?? "Topfi spielt diesen Alert."} />
  </>;

  const alert = result?.kind === "alert" ? alerts.find((item) => item.id === result.alert_id) : undefined;
  if (alert?.doc) return <AlertPreview channelId={channelId} alert={{ name: alert.name, doc: alert.doc }}
    eventType={rule.event_type} conditions={rule.conditions} textOverride={rule.text_override}
    variant={variant} caption={checkedText} forRule sample={sample} />;

  let message: string;
  if (ruleSource !== "ready") message = sourceMessages[ruleSource];
  else if (result?.kind === "none") {
    // Gezielt erzwungen und mehrere Varianten: Andere Varianten können durchaus etwas zeigen.
    message = result.variant && result.variant.index === forcedIndex ? "Diese Variante zeigt keinen Alert." : "Diese Regel zeigt keinen Alert.";
  }
  else if (alertSource !== "ready") message = sourceMessages[alertSource];
  else message = alert ? sourceMessages.failed : "Der Alert dieser Regel fehlt.";
  return <>
    <div className="aside-preview scene-ratio-preview" style={sceneRatioStyle(sceneSize)}><p>{message}</p></div>
    <PreviewText variant={variant} caption={checkedText} />
  </>;
}
