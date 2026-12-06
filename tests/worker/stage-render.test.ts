import { describe, expect, it } from "vitest";
import {
  goalValueText, overlayAnimationStyle, overlayCanvasFit, overlayCanFinish, overlayPlacement, overlayTiming,
  overlaySceneFit, topfiScenePlacement,
  renderGoalHtml, renderOverlayHtml, renderStageHtml
} from "../../src/stage";
import { obsAuthentication } from "../../src/actions/obs_scene";

describe("overlay rendering helpers", () => {
  it("renders a transparent responsive canvas with scene playback and reconnect support", () => {
    const rendered = renderOverlayHtml("test-overlay-token", "https://alertwerk.test");

    expect(rendered.body).toContain("id=\"canvas\"");
    expect(rendered.body).toContain("sizeCanvas(scene.canvas,scene.place)");
    expect(rendered.body).toContain("canvas.style.transform='translate('+placement.left+'px,'+placement.top+'px) scale('+placement.scale+')'");
    expect(rendered.body).toContain("position:absolute;left:0;top:0");
    expect(rendered.body).toContain("const overlayPlacement=" + overlayPlacement.toString());
    expect(rendered.body).toContain('layer.type === "text"');
    expect(rendered.body).toContain('layer.type === "video"');
    expect(rendered.body).toContain("scene.sound&&scene.sound.url");
    expect(rendered.body).toContain("scene.tts&&scene.tts.url");
    expect(rendered.body).toContain("element.style.visibility='hidden'");
    expect(rendered.body).toContain("scene.visible_ms");
    expect(rendered.body).toContain("active===playing");
    expect(rendered.body).toContain("t:'started'");
    expect(rendered.body).toContain("t:'done'");
    expect(rendered.body).toContain("Math.min(30000,750*Math.pow(2,retry++))+Math.floor(Math.random()*400)");
    expect(rendered.body).toContain("setInterval(ping,20000)");
    expect(rendered.body).toContain("Date.now()-lastPong>45000");
    expect(rendered.body).toContain("sessionStorage.setItem(key,String(Date.now()))");
    expect(rendered.body).toContain("response.status===404");
    expect(rendered.body).not.toContain("finish(active,'disconnected')");
    expect(rendered.body).toContain("value.t==='prefetch'");
    expect(rendered.body).toContain("const overlayAnimationStyle=" + overlayAnimationStyle.toString());
    expect(rendered.body).toContain("overlayAnimationStyle(animation,entering,opacity,geometry)");
    expect(rendered.body).toContain("media.pause();media.removeAttribute('src');media.load()");
    expect(rendered.body).toContain("scene.layers.map(layer=>layer.exit||{delay_ms:0,duration_ms:0})");
    expect(rendered.body).toContain("/fonts/SchibstedGrotesk-latin.woff2");
    expect(rendered.body).toContain("/fonts/CommitMono-400-latin.woff2");
    expect(rendered.body).toContain("const timing=overlayTiming(visible,");
    expect(rendered.body).toContain("overlayCanFinish(playing.visualComplete,playing.pendingAudio)");
    expect(rendered.body).toContain("value.t==='prefetch'&&Array.isArray(value.media)");
    expect(rendered.body).toContain("document.createElement(kind)");
    expect(rendered.contentSecurityPolicy).toContain("media-src 'self'");
    expect(rendered.contentSecurityPolicy).toContain("font-src 'self'");
    expect(rendered.contentSecurityPolicy).toContain("https://static-cdn.jtvnw.net");
  });

  it("anchors overlay animations, started acknowledgement, exit timers, and effects to one post-mount playback origin", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;
    const mounted = body.indexOf("const rendered=renderScene(canvas,scene");
    const origin = body.indexOf("playing.playbackStartedAt=performance.now()");
    const expectAfterOrigin = (source: string) => expect(body.indexOf(source)).toBeGreaterThan(origin);

    expect(origin).toBeGreaterThan(mounted);
    expectAfterOrigin("seekEffects(playing)");
    expectAfterOrigin("animate(playing,layer.element,layer.geometry.enter,true");
    expectAfterOrigin("send({t:'started',id:message.id,delivery_id:message.delivery_id})");
    expectAfterOrigin("timing.exitStartMs");
    expect(body).toContain("playing.rendered.seekEffects(Math.max(0,timestamp-playing.playbackStartedAt))");
    expect(body).toContain("Math.max(0,atMs-(performance.now()-playing.playbackStartedAt))");
    expect(body).not.toContain("effectStartedAt");
  });

  it("disposes particle effects at visual completion while TTS audio keeps the alert alive", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;
    const visualCleanup = "if(active===playing){playing.rendered.disposeEffects();canvas.replaceChildren();}playing.visualComplete=true;maybeFinish(playing);";

    expect(body).toContain("const createLayerEffectFactory=");
    expect(body).toContain('effectName === "particles"');
    expect(body).toContain("playing.rendered.disposeEffects();canvas.replaceChildren();");
    expect(body.indexOf(visualCleanup)).toBeGreaterThan(-1);
    expect(body).toContain("overlayCanFinish(playing.visualComplete,playing.pendingAudio)");
    expect(body).toContain("canvas.width = 0;");
  });

  it("centers a large alert canvas when the browser source is smaller", () => {
    expect(overlayCanvasFit({ width: 960, height: 540 }, { w: 1920, h: 1080 }))
      .toEqual({ scale: 0.5, centerX: 480, centerY: 270 });
  });

  it("places a framed alert over the scene at full and half browser-source size", () => {
    const place = { scene: { w: 1920, h: 1080 }, x: 10, y: 80, sw: 50 };
    expect(overlayPlacement({ width: 1920, height: 1080 }, { w: 800, h: 200 }, place))
      .toEqual({ left: 192, top: 864, scale: 1.2 });
    expect(overlayPlacement({ width: 960, height: 540 }, { w: 800, h: 200 }, place))
      .toEqual({ left: 96, top: 432, scale: 0.6 });
    expect(overlayPlacement({ width: 960, height: 540 }, { w: 1920, h: 1080 }))
      .toEqual({ left: 0, top: 0, scale: 0.5 });
  });

  it("clips positioned alerts to the fitted scene boundary", () => {
    const rendered = renderOverlayHtml("test-overlay-token", "https://alertwerk.test");
    const place = { scene: { w: 1920, h: 1080 }, x: 0, y: -5, sw: 100 };

    expect(overlaySceneFit({ width: 1920, height: 1200 }, { w: 1920, h: 1080 }))
      .toEqual({ left: 0, top: 60, scale: 1 });
    expect(overlayPlacement({ width: 1920, height: 1200 }, { w: 1920, h: 1080 }, place).top).toBe(6);
    expect(rendered.body).toContain("#root{position:absolute;left:0;top:0;display:block;overflow:hidden;transform-origin:0 0}");
    expect(rendered.body).toContain("const overlaySceneFit=" + overlaySceneFit.toString());
    expect(rendered.body).toContain("root.style.width=fittedScene.w+'px';root.style.height=fittedScene.h+'px'");
    expect(rendered.body).toContain("root.style.transform='translate('+clip.left+'px,'+clip.top+'px) scale('+clip.scale+')'");
  });

  it("expresses the existing Topfi embed placement in scene percentages", () => {
    expect(topfiScenePlacement({ x: 1245, foot: 818, size: 510, subtitles: true }, { w: 1920, h: 1080 }))
      .toEqual({ scene: { w: 1920, h: 1080 }, x: 1245 / 1920 * 100,
        y: (818 - 510) / 1080 * 100, sw: 510 / 1920 * 100 });
  });

  it("sizes the Topfi Stage source to the scene and scales embed coordinates with it", () => {
    const rendered = renderStageHtml("https://widget.example", "widget-key", "stage-token", false,
      "https://alertwerk.test", { x: 1245, foot: 818, size: 510, subtitles: true }, { w: 1600, h: 400 });

    expect(rendered.body).toContain('id="stage-canvas"');
    expect(rendered.body).toContain("#stage-canvas{position:absolute;left:50%;top:50%;width:1600px;height:400px;");
    expect(rendered.body).toContain("topfiX=1038");
    expect(rendered.body).toContain("topfiFuss=539");
    expect(rendered.body).toContain("topfiGroesse=425");
  });

  it("shares the socket heartbeat and recovery client across overlay, goal, and stage", () => {
    const pages = [
      renderOverlayHtml("overlay-token", "https://alertwerk.test").body,
      renderGoalHtml("goal-token", "https://alertwerk.test", "subs").body,
      renderStageHtml("https://widget.example", "widget-key", "stage-token", false, "https://alertwerk.test").body
    ];

    for (const body of pages) {
      expect(body).toContain("const createSocketClient=");
      expect(body).toContain("setInterval(ping,20000)");
      expect(body).toContain("setInterval(checkPong,5000)");
      expect(body).toContain("document.visibilityState==='visible'");
      expect(body).toContain("Math.floor(Math.random()*400)");
      expect(body).toContain("Date.now()-value<5*60_000");
      expect(body).toContain("failures===5");
      expect(body).toContain("response.status===404");
      expect(body).toContain("event.reason==='link_rotated'||event.reason==='channel_suspended'");
    }
    expect(pages[2]).toContain("#debug{position:fixed");
  });

  it("renders a goal bar in fixed label and value areas and updates a progress fill", () => {
    const rendered = renderGoalHtml("goal-token", "https://alertwerk.test", "subs");
    expect(rendered.body).toContain("id=\"goal-label\"");
    expect(rendered.body).toContain("id=\"goal-value\"");
    expect(rendered.body).toContain("id=\"goal-fill\"");
    expect(rendered.body).toContain("fill.style.transform='scaleX('");
    expect(rendered.body).toContain("valueLabel.textContent");
    expect(rendered.body).toContain("goal&c='+encodeURIComponent(counter)");
  });

  it("keeps signed counter values in the goal label and avoids socket code for an invalid counter", () => {
    expect(goalValueText(-2, 10)).toBe("-2 / 10");
    const rendered = renderGoalHtml("goal-token", "https://alertwerk.test", "bad counter");
    expect(rendered.body).not.toContain("createSocketClient(token,'goal&c='+encodeURIComponent(counter)");
  });

  it("handles OBS websocket authentication from the local URL fragment and reports action results", () => {
    const rendered = renderOverlayHtml("overlay-token", "https://alertwerk.test");
    expect(rendered.body).toContain("location.hash.slice(1)");
    expect(rendered.body).toContain("SetCurrentProgramScene");
    expect(rendered.body).toContain("authentication");
    expect(rendered.body).toContain("const obsAuthentication=" + obsAuthentication.toString());
    expect(rendered.body).toContain("t:'fx_result'");
    expect(rendered.contentSecurityPolicy).toContain("connect-src 'self' wss://alertwerk.test ws:");
  });

  it("starts every exit animation in the shared visible-time exit window", () => {
    expect(overlayTiming(6_000, [
      { delay_ms: 100, duration_ms: 300 },
      { delay_ms: 50, duration_ms: 450 }
    ])).toEqual({ visibleMs: 6_000, exitWindowMs: 500, exitStartMs: 5_500 });
  });

  it("computes all four slide offsets from the same geometry used by the overlay script", () => {
    const geometry = { x: 25, y: 40, w: 20, h: 10 };
    expect(overlayAnimationStyle({ type: "slide", from: "left", delay_ms: 0, duration_ms: 300 }, true, 1, geometry))
      .toEqual({ transform: "translateX(-125%)", opacity: "1" });
    expect(overlayAnimationStyle({ type: "slide", from: "right", delay_ms: 0, duration_ms: 300 }, true, 1, geometry)
      .transform).toBe("translateX(275%)");
    expect(overlayAnimationStyle({ type: "slide", from: "top", delay_ms: 0, duration_ms: 300 }, true, 1, geometry)
      .transform).toBe("translateY(-400%)");
    expect(overlayAnimationStyle({ type: "slide", from: "bottom", delay_ms: 0, duration_ms: 300 }, true, 1, geometry)
      .transform).toBe("translateY(500%)");
    expect(overlayAnimationStyle({ type: "slide", from: "left", delay_ms: 0, duration_ms: 300 }, false, 1, geometry)
      .transform).toBe("none");
  });

  it("holds completion until the visible duration and all scheduled audio finish", () => {
    expect(overlayCanFinish(false, 0)).toBe(false);
    expect(overlayCanFinish(true, 1)).toBe(false);
    expect(overlayCanFinish(true, 0)).toBe(true);
  });
});
