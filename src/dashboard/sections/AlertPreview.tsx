import { useLayoutEffect, useMemo, useRef } from "react";
import { useQuery } from "@tanstack/react-query";
import type { AlertDocument, CanvasSize, Rule } from "../../shared/types";
import { resolveScene } from "../../shared/compose";
import { applyMediaChoice, defaultMediaChoice, exactVisualMs } from "../../shared/media-list";
import { overlayPlacement, renderStaticScenePreview } from "../../stage";
import { request } from "../data/api";
import { keys } from "../data/keys";
import { examplePlaceholdersForType } from "../editor/preview";

interface AlertRow { id: number; name: string; doc?: AlertDocument }
interface MediaRow { id: number; kind: "image" | "video" | "audio"; url: string; duration_ms: number | null }
interface ConfigResponse { config?: { alert_box?: { w?: number; h?: number } } }
interface RuleList { rules?: Rule[] }
const noMedia: MediaRow[] = [];

export function AlertPreview({ channelId, caption }: { channelId: string; caption?: string | null }) {
  const api = "/api/c/" + encodeURIComponent(channelId);
  const alertsQuery = useQuery<{ alerts: AlertRow[] }>({
    queryKey: keys.alerts(channelId),
    queryFn: ({ signal }) => request<{ alerts: AlertRow[] }>(api + "/alerts", { signal })
  });
  const mediaQuery = useQuery<{ media: MediaRow[] }>({
    queryKey: keys.media(channelId),
    queryFn: ({ signal }) => request<{ media: MediaRow[] }>(api + "/media", { signal })
  });
  const configQuery = useQuery<ConfigResponse>({
    queryKey: keys.config(channelId),
    queryFn: ({ signal }) => request<ConfigResponse>(api + "/config", { signal })
  });
  const raidRulesQuery = useQuery<RuleList>({
    queryKey: keys.rules(channelId, "channel.raid"),
    queryFn: ({ signal }) => request<RuleList>(api + "/rules?event_type=channel.raid", { signal })
  });

  const alerts = alertsQuery.data?.alerts ?? [];
  const media = mediaQuery.data?.media ?? noMedia;
  const raidRule = raidRulesQuery.data?.rules?.find((rule) => !rule.is_fallback);
  const previewId = referencedAlertId(raidRule);
  const alert = alerts.find((item) => item.id === previewId) ??
    alerts.find((item) => item.name.toLocaleLowerCase("de-DE") === "raid") ?? alerts[0];
  const previewAlert = alert?.doc ? alert as AlertRow & { doc: AlertDocument } : null;
  const box = configQuery.data?.config?.alert_box;
  const canvas = useMemo<CanvasSize>(() => ({
    w: positiveDimension(box?.w, 1920), h: positiveDimension(box?.h, 1080)
  }), [box?.h, box?.w]);
  const scene = useMemo(() => previewAlert ? resolveAlertPreview(previewAlert, media, canvas) : null,
    [previewAlert, canvas, media]);
  const previewRef = useRef<HTMLDivElement>(null);
  const renderedRef = useRef<ReturnType<typeof renderStaticScenePreview> | null>(null);

  useLayoutEffect(() => {
    const element = previewRef.current;
    const preview = element?.parentElement;
    if (!element) return;
    const dispose = (): void => {
      renderedRef.current?.disposeEffects();
      renderedRef.current = null;
    };
    if (!preview || !scene || !previewAlert) {
      dispose();
      element.replaceChildren();
      for (const property of ["width", "height", "left", "top", "transform"]) element.style.removeProperty(property);
      return;
    }
    const draw = (): void => {
      if (!preview.clientWidth || !preview.clientHeight) return;
      const placement = overlayPlacement({ width: preview.clientWidth, height: preview.clientHeight },
        scene.canvas, scene.place);
      element.style.width = `${String(scene.canvas.w)}px`;
      element.style.height = `${String(scene.canvas.h)}px`;
      element.style.left = `${String(placement.left)}px`;
      element.style.top = `${String(placement.top)}px`;
      element.style.transform = `scale(${String(placement.scale)})`;
      dispose();
      renderedRef.current = renderStaticScenePreview(element, scene, { canvasHeight: scene.canvas.h, muted: true,
        autoplay: false, videoPreload: "metadata", ttsActive: previewAlert.doc.tts.enabled });
    };
    draw();
    const observer = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(draw);
    observer?.observe(preview);
    return () => { observer?.disconnect(); dispose(); };
  }, [previewAlert, canvas, scene]);

  return <>
    <div className="aside-preview" data-sidebar-preview aria-label="Alert-Vorschau">
      <div className="aside-preview-canvas" data-sidebar-preview-canvas ref={previewRef} style={{ overflow: "hidden" }} />
    </div>
    <p className="aside-caption" data-sidebar-caption>
      {caption ?? (previewAlert ? `${previewAlert.name} · Vorschau mit Beispielwerten` : "Standard · Vorschau wird geladen")}
    </p>
  </>;
}

function referencedAlertId(rule: Rule | undefined): number | undefined {
  if (!rule) return undefined;
  const actions = [...(rule.always_actions ?? []), ...(rule.choices ?? []).flatMap((choice) => choice.actions ?? [])];
  const alert = actions.find((action) => action.type === "alert");
  if (alert?.type === "alert") return alert.alert_id;
  return undefined;
}

function resolveAlertPreview(alert: AlertRow & { doc: AlertDocument }, media: MediaRow[], canvas: CanvasSize) {
  const mediaUrls = new Map(media.filter((item) => item.kind === "image" || item.kind === "video")
    .map((item) => [item.id, { url: item.url, kind: item.kind as "image" | "video" }]));
  const mediaDurations = new Map(media.filter((item) => item.duration_ms !== null)
    .map((item) => [item.id, item.duration_ms!]));
  const followWave = alert.name.toLocaleLowerCase("de-DE").includes("follow-welle") ||
    alert.doc.layers.some((layer) => layer.type === "text" && layer.text.includes("{count}"));
  const type = followWave ? "alertwerk.follow_wave" : "channel.raid";
  const placeholders = examplePlaceholdersForType(type);
  const avatar = "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 100 100\"><rect width=\"100\" height=\"100\" fill=\"rgb(52 57 64)\"/><circle cx=\"50\" cy=\"36\" r=\"18\" fill=\"#a6a39b\"/><path d=\"M14 100c2-23 16-36 36-36s34 13 36 36\" fill=\"#a6a39b\"/></svg>";
  const soundUrl = alert.doc.sound_media_id === null ? null : media.find((item) => item.id === alert.doc.sound_media_id)?.url ?? null;
  const choice = defaultMediaChoice(alert.doc, new Map(media.map((item) => [item.id, item.kind])));
  const visualMs = exactVisualMs(alert.doc, choice, "normal", mediaDurations);
  return resolveScene(applyMediaChoice(alert.doc, choice), "normal", {
    type, placeholders, avatarUrl: `data:image/svg+xml,${encodeURIComponent(avatar)}`
  }, { canvas, mediaUrls, mediaDurations, soundUrl, aiText: placeholders.ai,
    availableMediaIds: new Set(media.map((item) => item.id)),
    ...(visualMs === undefined ? {} : { visualMs }) });
}

function positiveDimension(value: number | undefined, fallback: number): number {
  return Number.isSafeInteger(value) && value! >= 200 && value! <= 4096 ? value! : fallback;
}
