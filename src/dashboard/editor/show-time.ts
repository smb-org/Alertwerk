import type { ResolvedLayer, ResolvedScene } from "../../shared/types";
import type { LayerWindow } from "../../shared/voice-order";
import type { VoiceClipEnd } from "../../shared/voice-parts-plan";
import type { renderScene } from "../../stage";
import { layerStateAt, type LayerState } from "./layer-state";
import { clipEndOf, layerEnded } from "./video-clip";

/** Shows every layer as it is at scene time `ms`. `stateOf` gives a layer another state than the running scene has. */
export function showSceneAt(rendered: ReturnType<typeof renderScene>, { scene, windows, clips }: {
  scene: ResolvedScene; windows: ReadonlyMap<string, LayerWindow | null>; clips?: ReadonlyMap<string, VoiceClipEnd>;
}, ms: number, sound: boolean, stateOf?: (element: HTMLElement, layer: ResolvedLayer, atTime: () => LayerState) => LayerState): void {
  for (const { element, geometry, type } of rendered.layers) {
    const window = windows.get(geometry.id) ?? null;
    const atTime = (): LayerState => layerStateAt(scene, geometry, window, ms);
    const state = stateOf ? stateOf(element, geometry, atTime) : atTime();
    element.style.transition = "none";
    element.style.visibility = !state.visible ? "hidden" : type === "speaking" ? "visible" : "";
    element.style.transform = state.transform;
    element.style.opacity = String(state.opacity);
    const video = element.querySelector<HTMLVideoElement>("video");
    if (video) video.muted = !sound || geometry.audio !== true || window === null || ms < window.startMs ||
      layerEnded(window, scene.visible_ms, ms) || ms >= (clipEndOf(video, clips)?.silentMs ?? Infinity);
  }
  rendered.seekEffects(ms, scene.after_voice || scene.voice_order ? (id) => windows.get(id) ?? null : undefined);
}
