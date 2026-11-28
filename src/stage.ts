export interface StageEmbed {
  x: number;
  foot: number;
  size: number;
  subtitles: boolean;
}

export function renderStageHtml(
  origin: string | null,
  widgetKey: string | undefined,
  stageToken: string,
  debug: boolean,
  workerOrigin: string,
  embed: StageEmbed = { x: 1_245, foot: 818, size: 510, subtitles: true }
): {
  body: string;
  contentSecurityPolicy: string;
} {
  const nonce = makeNonce();
  const configured = origin !== null && typeof widgetKey === "string" && widgetKey.length > 0;
  const frameSrc = configured ? makeWidgetSrc(origin, widgetKey, embed) : null;
  const frame = frameSrc
    ? `<iframe id="topfi" title="Topfi" src="${escapeAttribute(frameSrc)}" allow="autoplay" referrerpolicy="no-referrer"></iframe>`
    : "";
  const originScriptValue = safeScriptJson(origin ?? "");
  const debugScriptValue = debug ? "true" : "false";
  const script = configured ? stageScript(stageToken, originScriptValue, debugScriptValue) : "";
  const style = `<style nonce="${nonce}">html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}iframe{position:fixed;inset:0;width:100%;height:100%;border:0;background:transparent}#debug{position:fixed;z-index:2;left:8px;top:8px;max-width:40vw;max-height:30vh;overflow:auto;padding:8px;background:#111d;color:#fff;font:12px monospace;white-space:pre-wrap}#debug[hidden]{display:none}</style>`;
  const body = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Stage</title>${style}</head><body>${frame}<pre id="debug" hidden></pre>${script ? `<script nonce="${nonce}">${script}</script>` : ""}</body></html>`;
  const frameDirective = origin ? `frame-src ${origin}` : "frame-src 'none'";
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)}; ${frameDirective}; base-uri 'none'; object-src 'none'; form-action 'none'; frame-ancestors 'none'`
  };
}

export function renderOverlayHtml(token: string, workerOrigin: string): { body: string; contentSecurityPolicy: string } {
  const nonce = makeNonce();
  const safeToken = safeScriptJson(token);
  const body = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Overlay</title><style nonce="${nonce}">html,body{width:100%;height:100%;margin:0;background:transparent;overflow:hidden}</style></head><body><script nonce="${nonce}">(()=>{const p=location.protocol==='https:'?'wss:':'ws:';const ws=new WebSocket(p+'//'+location.host+'/ws?r=overlay',['alertwerk.v1','tok.'+${safeToken}]);ws.addEventListener('open',()=>ws.send(JSON.stringify({t:'hello',v:1,w:1920,h:1080})));})();</script></body></html>`;
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)}; base-uri 'none'; object-src 'none'`
  };
}

export function renderGoalHtml(token: string, workerOrigin: string, counter: string | null = null): {
  body: string;
  contentSecurityPolicy: string;
} {
  const nonce = makeNonce();
  const safeToken = safeScriptJson(token);
  const safeCounter = safeScriptJson(counter ?? "");
  const body = `<!doctype html><html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>Alertwerk Ziel</title><style nonce="${nonce}">html,body{width:100%;height:100%;margin:0;background:transparent;color:#fff;font:700 8vh system-ui}body{display:grid;place-items:center}#goal{white-space:pre-wrap}</style></head><body><div id="goal"></div><script nonce="${nonce}">(()=>{const p=location.protocol==='https:'?'wss:':'ws:';const ws=new WebSocket(p+'//'+location.host+'/ws?r=goal&c='+encodeURIComponent(${safeCounter}),['alertwerk.v1','tok.'+${safeToken}]);ws.addEventListener('open',()=>ws.send(JSON.stringify({t:'hello',v:1})));ws.addEventListener('message',event=>{let value;try{value=JSON.parse(event.data)}catch{return}if(value&&value.t==='counter')document.getElementById('goal').textContent=String(value.label||value.name)+': '+String(value.value)+(value.goal===null?'':' / '+String(value.goal));});})();</script></body></html>`;
  return {
    body,
    contentSecurityPolicy: `default-src 'none'; script-src 'self' 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self' ${getWebSocketOrigin(workerOrigin)}; base-uri 'none'; object-src 'none'`
  };
}

function makeWidgetSrc(origin: string, widgetKey: string, embed: StageEmbed): string {
  const params = new URLSearchParams({
    key: widgetKey,
    topfiX: String(embed.x),
    topfiFuss: String(embed.foot),
    topfiGroesse: String(embed.size),
    untertitel: embed.subtitles ? "1" : "0"
  });
  const fragment = params.toString().replace(/\+/gu, "%20");
  return `${origin}/widget#${fragment}`;
}

function stageScript(stageToken: string, expectedOriginJson: string, debugEnabled: string): string {
  return `(()=>{
    const expectedOrigin=${expectedOriginJson};
    const debug=document.getElementById('debug');
    const debugEnabled=${debugEnabled};
    if(debugEnabled) debug.hidden=false;
    const log=(state)=>{if(!debugEnabled)return;const stamp=new Date().toISOString();debug.textContent=(debug.textContent+'\\n'+stamp+' '+state).trim().slice(-6000);};
    const frame=document.getElementById('topfi');
    const protocol=location.protocol==='https:'?'wss:':'ws:';
    const token=${safeScriptJson(stageToken)};
    let socket;
    let expected=null;
    let retry=1000;
    let stopped=false;
    const connect=()=>{
      socket=new WebSocket(protocol+'//'+location.host+'/ws?r=stage',['alertwerk.v1','tok.'+token]);
      socket.addEventListener('open',()=>{retry=1000;socket.send(JSON.stringify({t:'hello',v:1,w:1920,h:1080}));log('stage connected');});
      socket.addEventListener('message',(event)=>{let message;try{message=JSON.parse(event.data)}catch{return}if(message&&message.t==='stage_expect'){expected={event_id:message.event_id,job_id:message.job_id??null};log('expect '+String(message.event_id||''));}else if(message&&message.t==='stage_clear'){expected=null;log('stage clear');}});
      socket.addEventListener('close',()=>{log('stage disconnected');expected=null;if(stopped)return;const wait=retry;retry=Math.min(retry*2,15000);setTimeout(connect,wait);});
      socket.addEventListener('error',()=>log('stage socket error'));
    };
    const stringField=(data,key)=>data[key]===undefined||(typeof data[key]==='string'&&data[key].length<=256);
    const handle=(event)=>{
      if(event.origin!==expectedOrigin){log('rejected origin');return;}
      if(!frame||event.source!==frame.contentWindow){log('rejected source');return;}
      const data=event.data;
      const types=['ready','offline','accepted','speaking','done','discarded'];
      if(!data||typeof data!=='object'||Array.isArray(data)||data.source!=='topfi'||data.version!==1||!types.includes(data.type)){log('rejected shape');return;}
      if(!stringField(data,'job_id')||!stringField(data,'event_id')||!stringField(data,'reason')){log('rejected fields');return;}
      if(data.duration_ms!==undefined&&(!Number.isSafeInteger(data.duration_ms)||data.duration_ms<0)){log('rejected duration');return;}
      if(data.latest_end_at!==undefined&&(typeof data.latest_end_at!=='string'||!Number.isFinite(Date.parse(data.latest_end_at)))){log('rejected deadline');return;}
      if(data.type==='discarded'&&typeof data.sent_to_widget!=='boolean'){log('rejected discarded');return;}
      if(['accepted','speaking','done','discarded'].includes(data.type)){
        if(!expected||data.event_id!==expected.event_id||(expected.job_id!==null&&data.job_id!==expected.job_id)){log('rejected job');return;}
      }
      log('topfi '+data.type);
      if(socket.readyState===WebSocket.OPEN){const relay={t:'topfi_msg',type:data.type};for(const key of ['job_id','event_id','duration_ms','latest_end_at','reason','sent_to_widget'])if(data[key]!==undefined)relay[key]=data[key];socket.send(JSON.stringify(relay));}
    };
    window.addEventListener('message',handle);
    connect();
  })();`;
}

function safeScriptJson(value: string): string {
  return JSON.stringify(value).replace(/</gu, "\\u003c").replace(/>/gu, "\\u003e").replace(/&/gu, "\\u0026");
}

function escapeAttribute(value: string): string {
  return value.replace(/&/gu, "&amp;").replace(/"/gu, "&quot;").replace(/</gu, "&lt;").replace(/>/gu, "&gt;");
}

function makeNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function getWebSocketOrigin(workerOrigin: string): string {
  const url = new URL(workerOrigin);
  return `${url.protocol === "https:" ? "wss:" : "ws:"}//${url.host}`;
}
