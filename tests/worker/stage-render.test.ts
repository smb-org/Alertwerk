import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createOverlayReloadGuard, createOverlayTopfiExpectation, goalValueText, overlayAnimationStyle, overlayApplyTopfiConfig,
  overlayApplyTopfiVisibility, overlayTopfiSource, overlayWebPagesAllowed,
  overlayCanvasFit, overlayCanFinish, overlayFlushTopfiConfig,
  overlayPlacement, overlayTiming,
  overlayCanReload, overlaySceneFit, readVideoTrim, topfiFrameSource, topfiScenePlacement,
  renderGoalHtml, renderOverlayHtml, videoStartReady
} from "../../src/stage";
import { obsAuthentication } from "../../src/actions/obs_scene";
import { lateWaitUntil, voiceTransition } from "../../src/shared/voice-order";

describe("overlay rendering helpers", () => {
  it("renders a transparent responsive canvas with scene playback and reconnect support", () => {
    const rendered = renderOverlayHtml("test-overlay-token", "https://alertwerk.test");

    expect(rendered.body).toContain("id=\"canvas\"");
    expect(rendered.body).toContain("sizeCanvas(scene.canvas,scene.place)");
    expect(rendered.body).toContain("canvas.style.transform='translate('+placement.left+'px,'+placement.top+'px) scale('+placement.scale+')'");
    expect(rendered.body).toContain("position:absolute;left:0;top:0");
    expect(rendered.body).toContain("const overlayPlacement=" + overlayPlacement.toString());
    expect(rendered.body).toContain("const overlayWebPagesAllowed=" + overlayWebPagesAllowed.toString());
    expect(rendered.body).toContain('layer.type === "text"');
    expect(rendered.body).toContain('layer.type === "video"');
    expect(rendered.body).toContain("scene.sound&&scene.sound.url");
    expect(rendered.body).toContain("scene.tts&&scene.tts.url");
    expect(rendered.body).toContain("element.style.visibility='hidden'");
    expect(rendered.body).toContain("scene.visible_ms");
    expect(rendered.body).toContain("active===playing");
    expect(rendered.body).toContain("sendSocket({t:'hello',v:1,w:canvasSize.w,h:canvasSize.h,caps:['trim','after_voice','voice_parts','widgets','text_image','volume',webPages?'web_page':'web_page_denied',...(obsSettings?['obs']:[])]})");
    expect(rendered.body).toContain("t:'started'");
    expect(rendered.body).toContain("t:'done'");
    expect(rendered.body).toContain("Math.min(30000,750*Math.pow(2,retry++))+Math.floor(Math.random()*400)");
    expect(rendered.body).toContain("setInterval(ping,20000)");
    expect(rendered.body).toContain("Date.now()-lastPong>45000");
    expect(rendered.body).toContain("sessionStorage.setItem(key,String(Date.now()))");
    expect(rendered.body).toContain("const requestReload=(markerRequired=false)=>");
    expect(rendered.body).toContain("reloadRequested=true;stopped=true;clearTimers()");
    expect(rendered.body).toContain("if(response.status===200)requestReload(true)");
    expect(rendered.body).not.toContain("response.status===200&&markReload()");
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
    expect(rendered.contentSecurityPolicy).toContain("img-src 'self' data: https://static-cdn.jtvnw.net https://cdn.7tv.app;");
    expect(rendered.contentSecurityPolicy).toContain("; frame-src https:; ");
    expect(rendered.body).not.toContain('id="topfi"');
  });

  it("renders Topfi as a transparent full-canvas layer beneath alert rendering", () => {
    const rendered = renderOverlayHtml("owner-overlay-token", "https://alertwerk.test", {
      overlayUrl: "https://topfi.example/widget#key=widget-key&keep=this&topfiX=old",
      embed: { x: 1200, foot: 800, size: 500, subtitles: false }, scene: { w: 1920, h: 1080 }
    });

    expect(rendered.body).toContain('id="topfi-canvas"');
    expect(rendered.body).toContain('id="topfi" title="Topfi"');
    expect(rendered.body).toContain('allow="autoplay" referrerpolicy="no-referrer"');
    expect(rendered.body).toContain("#topfi-canvas{position:absolute;left:50%;top:50%;width:1920px;height:1080px");
    expect(rendered.body).toContain("#topfi-canvas{position:absolute;left:50%;top:50%;width:1920px;height:1080px;overflow:hidden;transform-origin:center center;z-index:0");
    expect(rendered.body).toContain('src="https://topfi.example/widget#key=widget-key&amp;keep=this&amp;topfiX=1200&amp;topfiFuss=800&amp;topfiGroesse=500&amp;untertitel=0&amp;sichtbar=1"');
    expect(rendered.body).toContain("event.origin!==topfiState.expectedOrigin");
    expect(rendered.body).toContain("event.source!==topfiState.frame.contentWindow");
    expect(rendered.body).toContain("data.source!=='topfi'||data.version!==1");
    expect(rendered.body).toContain("data.type==='discarded'&&typeof data.sent_to_widget!=='boolean'");
    expect(rendered.body).toContain("createSocketClient(token,'overlay'");
    expect(rendered.body).toContain("value.t==='stage_expect'");
    expect(rendered.contentSecurityPolicy).toContain("; frame-src https: https://topfi.example; ");
  });

  it("fragt die Seitenberechtigungen von OBS vor allem anderen und antwortet genau einmal", () => {
    vi.useFakeTimers();
    try {
      const ask = (obsstudio: unknown): boolean[] => {
        const answers: boolean[] = [];
        overlayWebPagesAllowed(obsstudio, (allowed) => { answers.push(allowed); });
        return answers;
      };
      const levels = [0, 1, 2, 3, 4, 5, "1", null];
      expect(ask(undefined)).toEqual([true]);
      expect(levels.map((level) => ask({ getControlLevel: (answer: (level: unknown) => void) => { answer(level); answer(1); } })))
        .toEqual([[true], [true], [false], [false], [false], [false], [false], [false]]);
      expect([{}, null, { getControlLevel: () => { throw new Error("no"); } }].map(ask)).toEqual([[false], [false], [false]]);
      expect(vi.getTimerCount()).toBe(0);
      const silent = ask({ getControlLevel: () => undefined });
      vi.advanceTimersByTime(1_999);
      expect(silent).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(silent).toEqual([false]);
    } finally { vi.useRealTimers(); }
    const { body } = renderOverlayHtml("test-overlay-token", "https://alertwerk.test");
    const asked = body.indexOf("overlayWebPagesAllowed(globalThis.obsstudio");
    expect(asked).toBeGreaterThan(-1);
    expect(asked).toBeLessThan(body.indexOf("client=createSocketClient(token,'overlay'"));
  });

  it("applies owner Topfi config in place and defers CSP reloads until playback and OBS return work finish", () => {
    const body = renderOverlayHtml("owner-overlay-token", "https://alertwerk.test", {
      overlayUrl: "https://topfi.example/widget#key=widget-key",
      embed: { x: 1200, foot: 800, size: 500, subtitles: false }, scene: { w: 1920, h: 1080 }
    }).body;

    expect(body).toContain("value.t==='topfi_config'");
    expect(body).toContain("state.frame.src = nextSrc");
    expect(body).toContain("state.expectedOrigin = nextUrl.origin");
    expect(body).toContain("const overlayApplyTopfiConfig=" + overlayApplyTopfiConfig.toString());
    expect(body).toContain("const createOverlayTopfiExpectation=" + createOverlayTopfiExpectation.toString());
    expect(body).toContain("const createOverlayReloadGuard=" + createOverlayReloadGuard.toString());
    expect(body).toContain("const canReloadNow=()=>overlayCanReload(active!==null,pendingObsReturns,topfiExpectation!==null)");
    expect(body).toContain("createOverlayReloadGuard(canReloadNow,()=>client&&client.requestReloadNow())");
    expect(body).toContain("overlayApplyTopfiConfig(value,topfiState,resizeTopfi,requestCspReload,cancelCspReload,topfiExpectation!==null)");
    expect(body).toContain("requestReloadNow:()=>{if(stopped||reloadRequested)return;markReload();performReload();}");
    expect(body).not.toContain("onClose:()=>{topfiExpectation=null}");
    expect(body).toContain("stage_clear'){topfiExpectationDeadline.clear();topfiExpectation=null;overlayFlushTopfiConfig(topfiState);attemptDeferredReload();}");
    expect(body).toContain("pendingObsReturns++");
    expect(body).toContain("pendingObsReturns--");
    const obsAction = body.slice(body.indexOf("const changeObsScene="), body.indexOf("const sizeCanvas="));
    const pendingCount = obsAction.indexOf("if(returnPending)pendingObsReturns++");
    expect(pendingCount).toBeGreaterThan(-1);
    expect(pendingCount).toBeLessThan(obsAction.indexOf("new WebSocket(obsSettings.url)"));
    expect(body).toContain("location.reload();");
  });

  it("updates a same-origin Topfi iframe only when its source changes and refreshes its scene geometry", () => {
    let src = "https://topfi.example/widget#key=old-key";
    let srcWrites = 0;
    const frame = Object.defineProperty({}, "src", {
      get: () => src,
      set: (value: string) => { src = value; srcWrites++; }
    }) as HTMLIFrameElement;
    const canvas = { style: { width: "1920px", height: "1080px" }, remove() {} } as unknown as HTMLElement;
    let resizeCalls = 0;
    let reloadCalls = 0;
    const state = { version: 3, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
      frame, canvas, scene: { w: 1920, h: 1080 } };
    const config = { version: 4, src: "https://topfi.example/widget#key=new-key",
      scene: { w: 1600, h: 400 } };

    expect(overlayApplyTopfiConfig(config, state, () => resizeCalls++, () => reloadCalls++)).toBe(true);
    expect(src).toBe("https://topfi.example/widget#key=new-key");
    expect(srcWrites).toBe(1);
    expect(state.expectedOrigin).toBe("https://topfi.example");
    expect(canvas.style).toMatchObject({ width: "1600px", height: "400px" });
    expect(resizeCalls).toBe(1);
    expect(reloadCalls).toBe(0);

    expect(overlayApplyTopfiConfig(config, state, () => resizeCalls++, () => reloadCalls++)).toBe(true);
    expect(srcWrites).toBe(1);
  });

  it("requests a guarded reload when Topfi moves outside the page CSP origin", () => {
    let src = "https://topfi.example/widget#key=old-key";
    const frame = Object.defineProperty({}, "src", {
      get: () => src,
      set: (value: string) => { src = value; }
    }) as HTMLIFrameElement;
    const canvas = { style: { width: "1920px", height: "1080px" }, remove() {} } as unknown as HTMLElement;
    let reloadCalls = 0;
    const state = { version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
      frame, canvas, scene: { w: 1920, h: 1080 } };

    expect(overlayApplyTopfiConfig({ version: 2, src: "https://topfi.example:8443/widget#key=new-key",
      scene: { w: 1600, h: 400 } }, state, () => {}, () => reloadCalls++)).toBe(true);
    expect(src).toBe("https://topfi.example/widget#key=old-key");
    expect(reloadCalls).toBe(1);
    expect(canvas.style).toMatchObject({ width: "1600px", height: "400px" });
  });

  it("cancels a deferred CSP reload when the latest Topfi config returns to the allowed origin", () => {
    let src = "https://topfi.example/widget#key=old-key";
    const frame = Object.defineProperty({}, "src", {
      get: () => src,
      set: (value: string) => { src = value; }
    }) as HTMLIFrameElement;
    const canvas = { style: { width: "1920px", height: "1080px" }, remove() {} } as unknown as HTMLElement;
    let canReload = false;
    let reloadCalls = 0;
    let timerId = 0;
    const scheduled = new Map<number, () => void>();
    const schedule = (callback: () => void) => {
      timerId++;
      scheduled.set(timerId, callback);
      return timerId as unknown as ReturnType<typeof setTimeout>;
    };
    const cancelTimer = (timer: ReturnType<typeof setTimeout>) => {
      scheduled.delete(timer as unknown as number);
    };
    const guard = createOverlayReloadGuard(() => canReload, () => reloadCalls++, schedule, cancelTimer);
    const runNext = () => {
      const next = scheduled.entries().next().value as [number, () => void] | undefined;
      if (!next) return;
      scheduled.delete(next[0]);
      next[1]();
    };
    const state = { version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
      frame, canvas, scene: { w: 1920, h: 1080 } };
    const applyConfig = overlayApplyTopfiConfig as unknown as (
      value: unknown, runtime: typeof state, resize: () => void, requestReload: () => void, cancelReload: () => void
    ) => boolean;
    applyConfig({ version: 2, src: "https://topfi.example:8443/widget#key=new-key",
      scene: { w: 1600, h: 400 } }, state, () => {}, guard.requestCspReload, guard.cancelCspReload);
    expect(scheduled.size).toBe(1);
    runNext();
    expect(reloadCalls).toBe(0);
    canReload = true;
    guard.attemptDeferredReload();
    expect(scheduled.size).toBe(1);
    applyConfig({ version: 3, src: "https://topfi.example/widget#key=latest-key",
      scene: { w: 1600, h: 400 } }, state, () => {}, guard.requestCspReload, guard.cancelCspReload);
    expect(scheduled.size).toBe(0);
    runNext();
    expect(reloadCalls).toBe(0);
    expect(src).toBe("https://topfi.example/widget#key=latest-key");
  });

  it("keeps a CSP reload blocked by an active Topfi expectation until stage_clear", () => {
    let topfiExpectation = true;
    let reloadCalls = 0;
    let timerId = 0;
    const scheduled = new Map<number, () => void>();
    const guard = createOverlayReloadGuard(() => overlayCanReload(false, 0, topfiExpectation), () => reloadCalls++,
      (callback) => {
        timerId++;
        scheduled.set(timerId, callback);
        return timerId as unknown as ReturnType<typeof setTimeout>;
      }, (timer) => { scheduled.delete(timer as unknown as number); });
    const runNext = () => {
      const next = scheduled.entries().next().value as [number, () => void] | undefined;
      if (!next) return;
      scheduled.delete(next[0]);
      next[1]();
    };

    guard.requestCspReload();
    runNext();
    expect(reloadCalls).toBe(0);
    topfiExpectation = false;
    guard.attemptDeferredReload();
    runNext();
    expect(reloadCalls).toBe(1);
  });

  it("retries a deferred reload when the Topfi expectation deadline expires", () => {
    vi.useFakeTimers();
    let reloadCalls = 0;
    try {
      let retryReload = () => {};
      const expectation = createOverlayTopfiExpectation(() => retryReload());
      const guard = createOverlayReloadGuard(() => overlayCanReload(false, 0, expectation.get() !== null),
        () => reloadCalls++);
      retryReload = guard.attemptDeferredReload;

      expectation.set({ event_id: "event-a", job_id: "job-a", deadline_at: Date.now() + 250 });
      guard.requestCspReload();
      vi.advanceTimersByTime(1);
      expect(reloadCalls).toBe(0);

      vi.advanceTimersByTime(250);
      vi.advanceTimersByTime(1);

      expect(expectation.get()).toBeNull();
      expect(reloadCalls).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  describe("a Topfi widget that was removed from the loaded page", () => {
    const element = (tag: string) => ({ tag, style: {} as Record<string, string>, attributes: {} as Record<string, string>,
      children: [] as unknown[], removed: false, src: "", id: "",
      setAttribute(name: string, value: string) { this.attributes[name] = value; },
      appendChild(child: unknown) { this.children.push(child); }, remove() { this.removed = true; } });
    const page = () => {
      const body: Array<ReturnType<typeof element>> = [];
      vi.stubGlobal("document", { createElement: element, body: {
        get firstChild() { return body[0] ?? null; },
        insertBefore: (child: ReturnType<typeof element>, before: unknown) => {
          expect(before).toBe(body[0] ?? null);
          body.unshift(child);
        } } });
      const frame = { ...element("iframe"), src: "https://topfi.example/widget#key=old&sichtbar=1" };
      const state = { version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
        frame: frame as unknown as HTMLIFrameElement | null, canvas: element("div") as unknown as HTMLElement | null,
        scene: { w: 1920, h: 1080 }, sourceVisible: undefined as boolean | undefined };
      const calls = { reload: 0, cancel: 0, resize: 0 };
      const apply = (version: number, src: string | null) => overlayApplyTopfiConfig({ version, src,
        scene: { w: 1600, h: 400 } }, state, () => { calls.resize++; }, () => { calls.reload++; }, () => { calls.cancel++; });
      return { body, state, calls, apply };
    };
    afterEach(() => { vi.unstubAllGlobals(); });

    it("comes back without a reload while the page allows its origin", () => {
      const { body, state, calls, apply } = page();
      apply(2, null);
      expect(state.frame).toBeNull();
      state.sourceVisible = false;
      expect(apply(3, "https://topfi.example/widget#key=new&sichtbar=1")).toBe(true);
      expect(calls.reload).toBe(0);
      expect(body).toHaveLength(1);
      expect(body[0]).toMatchObject({ tag: "div", id: "topfi-canvas", style: { width: "1600px", height: "400px" } });
      expect(body[0]!.children).toEqual([state.frame]);
      expect(state.frame).toMatchObject({ id: "topfi", src: "https://topfi.example/widget#key=new&sichtbar=0",
        attributes: { title: "Topfi", allow: "autoplay", referrerpolicy: "no-referrer" } });
      expect(state.expectedOrigin).toBe("https://topfi.example");
      expect(calls.resize).toBe(3);
      apply(4, "https://topfi.example/widget#key=new&sichtbar=1");
      expect(body).toHaveLength(1);
    });

    it("still needs a reload for another origin and for a page that was loaded without Topfi", () => {
      const other = page();
      other.apply(2, null);
      other.apply(3, "https://elsewhere.example/widget#key=new");
      expect([other.calls.reload, other.body.length]).toEqual([1, 0]);
      const bare = page();
      Object.assign(bare.state, { frame: null, canvas: null, cspOrigin: "" });
      bare.apply(2, "https://topfi.example/widget#key=new");
      expect([bare.calls.reload, bare.body.length]).toEqual([1, 0]);
    });
  });

  it("drops a removed Topfi iframe at the job deadline at the latest", () => {
    vi.useFakeTimers();
    try {
      let removed = 0;
      const node = { style: {}, src: "https://topfi.example/widget#key=old", remove: () => { removed++; } };
      const state = { version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
        frame: node as unknown as HTMLIFrameElement, canvas: node as unknown as HTMLElement, scene: { w: 1920, h: 1080 } };
      const expectation = createOverlayTopfiExpectation(() => overlayFlushTopfiConfig(state));
      expectation.set({ event_id: "event-a", job_id: null, deadline_at: Date.now() + 250 });
      overlayApplyTopfiConfig({ version: 2, src: null, scene: { w: 1920, h: 1080 } }, state, () => {}, () => {}, () => {},
        expectation.get() !== null);
      expect(removed).toBe(0);
      vi.advanceTimersByTime(250);
      expect(removed).toBe(2);
      expect(state.frame).toBeNull();
    } finally { vi.useRealTimers(); }
  });

  it("defers Topfi document navigation during a job but applies fragment changes immediately", () => {
    let src = "https://topfi.example/widget?theme=old#key=old-key";
    let srcWrites = 0;
    const frame = Object.defineProperty({}, "src", {
      get: () => src,
      set: (value: string) => { src = value; srcWrites++; }
    }) as HTMLIFrameElement;
    const canvas = { style: { width: "1920px", height: "1080px" }, remove() {} } as unknown as HTMLElement;
    const state = { version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
      frame, canvas, scene: { w: 1920, h: 1080 }, pendingSrc: undefined as string | null | undefined };
    const applyConfig = overlayApplyTopfiConfig as unknown as (
      value: unknown, runtime: typeof state, resize: () => void, requestReload: () => void,
      cancelReload: () => void, activeTopfiJob: boolean
    ) => boolean;
    applyConfig({ version: 2, src: "https://topfi.example/other?theme=new#key=new-key",
      scene: { w: 1600, h: 400 } }, state, () => {}, () => {}, () => {}, true);
    expect(src).toBe("https://topfi.example/widget?theme=old#key=old-key");
    expect(srcWrites).toBe(0);
    expect(state.pendingSrc).toBe("https://topfi.example/other?theme=new#key=new-key");

    overlayFlushTopfiConfig(state);
    expect(src).toBe("https://topfi.example/other?theme=new#key=new-key");
    expect(srcWrites).toBe(1);

    applyConfig({ version: 3, src: "https://topfi.example/other?theme=new#key=latest-key",
      scene: { w: 1600, h: 400 } }, state, () => {}, () => {}, () => {}, true);
    expect(src).toBe("https://topfi.example/other?theme=new#key=latest-key");
    expect(srcWrites).toBe(2);
  });

  it("accepts a Topfi iframe URL expanded by fragment encoding beyond the original input limit", () => {
    const longSrc = "https://topfi.example/widget#key=" + "a".repeat(4_100);
    const frame = { src: "https://topfi.example/widget#key=old-key" } as HTMLIFrameElement;
    const canvas = { style: { width: "1920px", height: "1080px" }, remove() {} } as unknown as HTMLElement;
    const state = { version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
      frame, canvas, scene: { w: 1920, h: 1080 } };

    expect(overlayApplyTopfiConfig({ version: 2, src: longSrc, scene: { w: 1920, h: 1080 } },
      state, () => {}, () => {})).toBe(true);
    expect(frame.src).toBe(longSrc);
  });

  it("allows reload only after active playback and pending OBS return work have finished", () => {
    expect(overlayCanReload(false, 0)).toBe(true);
    expect(overlayCanReload(true, 0)).toBe(false);
    expect(overlayCanReload(false, 1)).toBe(false);
    expect(overlayCanReload(true, 1)).toBe(false);
    expect(overlayCanReload(false, 0, true)).toBe(false);
  });

  it("preserves replacement tokens in an allowed Topfi query string", () => {
    const rendered = renderOverlayHtml("owner-overlay-token", "https://alertwerk.test", {
      overlayUrl: "https://topfi.example/widget?marker=$&$'$`",
      embed: { x: 1200, foot: 800, size: 500, subtitles: false }, scene: { w: 1920, h: 1080 }
    });

    expect(rendered.body).toContain('src="https://topfi.example/widget?marker=$&amp;$%27$`#topfiX=1200&amp;topfiFuss=800&amp;topfiGroesse=500&amp;untertitel=0&amp;sichtbar=1"');
  });

  it("scales Topfi placement to the configured scene inside the alert overlay", () => {
    const rendered = renderOverlayHtml("owner-overlay-token", "https://alertwerk.test", {
      overlayUrl: "https://topfi.example/widget#key=widget-key",
      embed: { x: 1245, foot: 818, size: 510, subtitles: true }, scene: { w: 1600, h: 400 }
    });

    expect(rendered.body).toContain("#topfi-canvas{position:absolute;left:50%;top:50%;width:1600px;height:400px;");
    expect(rendered.body).toContain("topfiX=2801&amp;topfiFuss=1456&amp;topfiGroesse=1148");
  });

  it("anchors overlay animations, started acknowledgement, exit timers, and effects to one post-mount playback origin", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;
    const mounted = body.indexOf("const rendered=renderScene(canvas,scene");
    const origin = body.indexOf("playing.playbackStartedAt=performance.now()");
    const expectAfterOrigin = (source: string) => expect(body.indexOf(source)).toBeGreaterThan(origin);

    expect(origin).toBeGreaterThan(mounted);
    // Ohne start_wait_ms beginnt die Wiedergabe noch im selben Aufruf, direkt nach dem Aufbau.
    expect(body).toContain("if(startWait===null){begin();return;}");
    expectAfterOrigin("seekEffects(playing)");
    expectAfterOrigin("animate(playing,layer.element,layer.geometry.enter,true");
    expectAfterOrigin("send({t:'started',id:message.id,delivery_id:message.delivery_id})");
    expectAfterOrigin("endVisibleAt(timing.visibleMs,false)");
    expect(body).toContain("playing.rendered.seekEffects(Math.max(0,timestamp-playing.playbackStartedAt))");
    expect(body).toContain("Math.max(0,atMs-(performance.now()-playing.playbackStartedAt))");
    expect(body).not.toContain("effectStartedAt");
  });

  it("prefetch wertet full aus", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;

    expect(body).toContain("const full=kind==='video'&&item.full===true;");
    expect(body).toContain("media.preload=kind==='audio'||full?'auto':'metadata';");
    // Die Referenz hält das ganz vorgeladene Medium, bis das nächste Vorladen sie ersetzt.
    expect(body).toContain("if(full)held.push(media);");
    expect(body).toContain("heldPrefetch=held;");
  });

  it("starts when every video stands at its start and keeps the old rule for untrimmed videos", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;

    // Dieselbe Regel wie im Editor, als Kopie der Funktion, nicht als zweite Fassung.
    expect(body).toContain("const videoStartReady=" + videoStartReady.toString());
    expect(body).toContain("const readVideoTrim=" + readVideoTrim.toString());
    expect(body).toContain("playing.onReady=()=>{if(playing.media.every(video=>videoStartReady(video)))start();};");
    // Auch das Ende eines Sprungs löst die Prüfung aus.
    expect(body).toContain("const readyEvents=['canplay','error','seeked','loadedmetadata','durationchange'];");
    expect(body).not.toContain("video.error||video.readyState>=3");
    // Ein leerer Ausschnitt spielt nicht.
    expect(body).toContain("if(video.getAttribute('data-trim-error')==='empty')continue;");
  });

  it("embeds the rules for the order after the voice as copies of the shared functions", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;

    expect(body).toContain("const overlayTiming=" + overlayTiming.toString());
    expect(body).toContain("const lateWaitUntil=" + lateWaitUntil.toString());
    expect(body).toContain("const voiceTransition=" + voiceTransition.toString());
  });

  it("ends sound and speech at audio_end_ms and finishes early on an uncertain end", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;

    expect(body).toContain("const audioEnd=Number.isSafeInteger(scene.audio_end_ms)?Math.max(0,Math.min(60000,scene.audio_end_ms)):null;");
    expect(body).toContain("const soundEnd=soundMs===null?audioEnd:audioEnd===null?soundMs:Math.min(soundMs,audioEnd);");
    expect(body).toContain("audioEnd!==null?(stop)=>later(playing,stop,audioEnd):null");
    // Only the layers the scene names end the visible phase early, never before min_ms, never a repeated one.
    expect(body).toContain("const early=scene.end_uncertain===true&&scene.early_end&&Array.isArray(scene.early_end.layers)?scene.early_end:null;");
    expect(body).toContain("watched.length===earlyIds.length&&watched.every(video=>{const trim=readVideoTrim(video);return trim!==null&&!trim.loop;})");
    // The guard reports the end of a clip at its trim end and at the end of its file; the exit keeps its length.
    expect(body).toContain("const endAt=Math.min(visible,Math.max(elapsed+timing.exitWindowMs,minMs,speech));");
    expect(body).toContain("video.addEventListener('aw-clip-end',onEnded)");
    expect(body).toContain("endVisibleAt(endAt,true);");
    expect(body).toContain("endVisibleAt(timing.visibleMs,false);");
    // Ohne die neuen Felder bleibt der Ablauf wie bisher: der Ton endet nur an sound.ms.
    expect(body).toContain("const soundMs=scene.sound&&Number.isFinite(scene.sound.ms)?Math.max(0,Math.min(60000,scene.sound.ms)):null;");
  });

  it("buffers a held video from start_ms", () => {
    const body = renderOverlayHtml("test-overlay-token", "https://alertwerk.test").body;

    expect(body).toContain("if(full&&Number.isSafeInteger(item.start_ms)&&item.start_ms>0){try{media.currentTime=item.start_ms/1000;}catch{}}");
    expect(body).toContain("if(full)held.push(media);");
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

  it.each([
    [{ w: 1920, h: 1080 }, 1245, 818, 510],
    [{ w: 2560, h: 1440 }, 1245, 818, 510],
    [{ w: 1280, h: 720 }, 1245, 818, 510],
    [{ w: 1080, h: 1920 }, 1245, 818, 510],
    [{ w: 1600, h: 400 }, 600, 300, 200]
  ])("sends Topfi values in the 1920x1080 grid for scene %j", (scene, x, foot, size) => {
    const embed = { x, foot, size, subtitles: true };
    const params = new URLSearchParams(new URL(topfiFrameSource({ overlayUrl: "https://topfi.example/widget#key=k", embed, scene })).hash.slice(1));
    const sentX = Number(params.get("topfiX")), sentFoot = Number(params.get("topfiFuss")), sentSize = Number(params.get("topfiGroesse"));
    const fit = Math.min(scene.w / 1920, scene.h / 1080);
    const wanted = topfiScenePlacement(embed, scene);
    const wantedSize = wanted.sw / 100 * scene.w, wantedY = wanted.y / 100 * scene.h;
    expect(Math.abs(sentX * fit - wanted.x / 100 * scene.w)).toBeLessThanOrEqual(fit / 2 + 1e-9);
    expect(Math.abs(sentSize * fit - wantedSize)).toBeLessThanOrEqual(fit / 2 + 1e-9);
    expect(Math.abs((sentFoot - sentSize) * fit - wantedY)).toBeLessThanOrEqual(fit + 1e-9);
    if (scene.w === 1920 && scene.h === 1080) expect([sentX, sentFoot, sentSize]).toEqual([x, foot, size]);
  });

  it.each([
    [{ w: 1920, h: 1080 }, "1245", "818", "510"],
    [{ w: 2560, h: 1440 }, "1245", "818", "510"],
    [{ w: 1280, h: 720 }, "1245", "818", "510"],
    [{ w: 1080, h: 1920 }, "1245", "1483", "510"],
    [{ w: 3840, h: 400 }, "6723", "3062", "2754"],
    [{ w: 4096, h: 200 }, "14342", "6183", "5875"],
    [{ w: 200, h: 4096 }, "1245", "11724", "510"]
  ])("divides the default Topfi placement by the widget scale exactly once for scene %j", (scene, x, foot, size) => {
    const params = new URLSearchParams(new URL(topfiFrameSource({ overlayUrl: "https://topfi.example/widget#key=k",
      embed: { x: 1245, foot: 818, size: 510, subtitles: true }, scene })).hash.slice(1));
    expect([params.get("topfiX"), params.get("topfiFuss"), params.get("topfiGroesse")]).toEqual([x, foot, size]);
  });

  it("keeps every storable placement inside the widget's value range for extreme scenes", () => {
    for (const scene of [{ w: 4096, h: 200 }, { w: 200, h: 4096 }, { w: 200, h: 200 }, { w: 4096, h: 4096 }]) {
      for (const x of [0, 1920]) for (const foot of [0, 1080]) for (const size of [100, 1920]) {
        const params = new URLSearchParams(new URL(topfiFrameSource({ overlayUrl: "https://topfi.example/widget",
          embed: { x, foot, size, subtitles: true }, scene })).hash.slice(1));
        for (const name of ["topfiX", "topfiFuss"]) {
          expect(Math.abs(Number(params.get(name)))).toBeLessThanOrEqual(100_000);
        }
        expect(Number(params.get("topfiGroesse"))).toBeGreaterThanOrEqual(20);
        expect(Number(params.get("topfiGroesse"))).toBeLessThanOrEqual(100_000);
      }
    }
  });

  it("overrides managed parameters entered in the overlay URL and keeps all others", () => {
    const src = topfiFrameSource({
      overlayUrl: "https://topfi.example/widget#topfiX=1&key=a%2Bb&stil=3d&sichtbar=0&topfiGroesse=2&topfiX=3&vorlauf=0.5",
      embed: { x: 1245, foot: 818, size: 510, subtitles: true }, scene: { w: 2560, h: 1440 }
    });
    expect(src).toBe("https://topfi.example/widget#topfiX=1245&key=a%2Bb&stil=3d&sichtbar=1&topfiGroesse=510" +
      "&vorlauf=0.5&topfiFuss=818&untertitel=1");
  });

  describe("OBS source visibility", () => {
    const VISIBLE = "obsSourceVisibleChanged";
    const ACTIVE = "obsSourceActiveChanged";
    const source = (key: string, visible: string, x = "1245") =>
      `https://topfi.example/widget?theme=a#key=${key}&topfiX=${x}&stil=3d&sichtbar=${visible}`;
    const runtime = (initial = source("k%2B1", "1")) => {
      const writes: string[] = [];
      let src = initial;
      const frame = Object.defineProperty({ remove() {} }, "src", {
        get: () => src,
        set: (value: string) => { src = value; writes.push(value); }
      }) as unknown as HTMLIFrameElement;
      const canvas = { style: {}, remove() {} } as unknown as HTMLElement;
      const state: Parameters<typeof overlayApplyTopfiVisibility>[2] = {
        version: 1, cspOrigin: "https://topfi.example", expectedOrigin: "https://topfi.example",
        frame, canvas, scene: { w: 1920, h: 1080 } };
      const config = (version: number, next: string | null, job = false) => overlayApplyTopfiConfig(
        { version, src: next, scene: { w: 1920, h: 1080 } }, state, () => {}, () => {}, () => {}, job);
      return { writes, state, config, src: () => src };
    };

    it("changes only the visibility parameter and only when the combined state changes", () => {
      const { writes, state } = runtime();
      overlayApplyTopfiVisibility(VISIBLE, { visible: true }, state);
      overlayApplyTopfiVisibility(ACTIVE, { active: true }, state);
      expect(writes).toEqual([]);
      overlayApplyTopfiVisibility(VISIBLE, { visible: false }, state);
      overlayApplyTopfiVisibility(ACTIVE, { active: false }, state);
      overlayApplyTopfiVisibility(VISIBLE, { visible: false }, state);
      expect(writes).toEqual([source("k%2B1", "0")]);
      overlayApplyTopfiVisibility(ACTIVE, { active: true }, state);
      expect(writes).toHaveLength(1);
      overlayApplyTopfiVisibility(VISIBLE, { visible: true }, state);
      expect(writes).toEqual([source("k%2B1", "0"), source("k%2B1", "1")]);
    });

    it.each([
      [VISIBLE, { visible: false }, ACTIVE, { active: false }],
      [ACTIVE, { active: false }, VISIBLE, { visible: false }]
    ])("hides on the first event when %s arrives first", (first, firstDetail, second, secondDetail) => {
      const { writes, state } = runtime();
      overlayApplyTopfiVisibility(first, firstDetail, state);
      expect(writes).toEqual([source("k%2B1", "0")]);
      overlayApplyTopfiVisibility(second, secondDetail, state);
      expect(writes).toHaveLength(1);
    });

    it("ignores malformed event details", () => {
      const { writes, state } = runtime();
      for (const detail of [undefined, null, false, {}, { visible: "false" }, { visible: 0 }, { active: false }]) {
        overlayApplyTopfiVisibility(VISIBLE, detail, state);
      }
      expect(writes).toEqual([]);
    });

    it("keeps the hidden state when a later or repeated config arrives", () => {
      const { writes, state, config, src } = runtime();
      overlayApplyTopfiVisibility(VISIBLE, { visible: false }, state);
      expect(config(1, source("k%2B1", "1"))).toBe(true);
      expect(writes).toHaveLength(1);
      expect(config(2, source("k2", "1", "900"))).toBe(true);
      expect(src()).toBe(source("k2", "0", "900"));
      expect(writes).toHaveLength(2);
      overlayApplyTopfiVisibility(VISIBLE, { visible: true }, state);
      expect(src()).toBe(source("k2", "1", "900"));
    });

    it("applies visibility during a job and again to a navigation deferred by that job", () => {
      const { state, config, src } = runtime();
      const next = "https://topfi.example/other#key=k2&sichtbar=1";
      config(2, next, true);
      overlayApplyTopfiVisibility(ACTIVE, { active: false }, state);
      expect(src()).toBe(source("k%2B1", "0"));
      overlayFlushTopfiConfig(state);
      expect(src()).toBe("https://topfi.example/other#key=k2&sichtbar=0");
    });

    it("remembers events without an iframe", () => {
      const { writes, state, config } = runtime();
      config(2, null);
      expect(() => overlayApplyTopfiVisibility(VISIBLE, { visible: false }, state)).not.toThrow();
      expect(writes).toEqual([]);
    });

    it("treats a missing parameter as visible", () => {
      expect(overlayTopfiSource("https://topfi.example/widget", {})).toBe("https://topfi.example/widget");
      expect(overlayTopfiSource("https://topfi.example/widget", { sourceActive: false }))
        .toBe("https://topfi.example/widget#sichtbar=0");
    });

    it("embeds the handlers in the overlay page", () => {
      const body = renderOverlayHtml("overlay-token", "https://alertwerk.test").body;
      for (const helper of [overlayTopfiSource, overlayApplyTopfiVisibility]) {
        expect(body).toContain(`const ${helper.name}=${helper.toString()}`);
      }
    });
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

  it("shares the socket heartbeat and recovery client across overlay and goal", () => {
    const pages = [
      renderOverlayHtml("overlay-token", "https://alertwerk.test").body,
      renderGoalHtml("goal-token", "https://alertwerk.test", "subs").body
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
