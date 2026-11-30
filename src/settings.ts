import { EVENT_TYPES, type EventType } from "./shared/types";
import { fieldsForEvent } from "./shared/catalog";
import { compositionEditorClientScript } from "./composition-editor";
import { settingsPageClientScript } from "./settings-client";
import { GOOGLE_TTS_VOICES } from "./shared/voice";
import type { DirectoryChannelRow } from "./directory";

export function createSettingsNonce(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/gu, "-").replace(/\//gu, "_").replace(/=+$/gu, "");
}

const SETTINGS_CSS = `@font-face{font-family:"Schibsted Grotesk";font-style:normal;font-weight:100 900;font-display:swap;src:url('/fonts/SchibstedGrotesk-latin.woff2') format('woff2')}
@font-face{font-family:"Commit Mono";font-style:normal;font-weight:400;font-display:swap;src:url('/fonts/CommitMono-400-latin.woff2') format('woff2')}
@font-face{font-family:"Commit Mono";font-style:normal;font-weight:700;font-display:swap;src:url('/fonts/CommitMono-700-latin.woff2') format('woff2')}
*{box-sizing:border-box}
[hidden]{display:none!important}
body{margin:0;min-width:320px}
h1,h2,h3,p{margin-top:0}
h1{font-size:28px;line-height:34px;letter-spacing:-.02em;margin-bottom:4px}
h2{font-size:16px;line-height:20px;margin:0}
h3{font-size:13px;line-height:18px;margin:0;color:var(--ui-muted);font-weight:700;letter-spacing:.06em;text-transform:uppercase}
.app-shell{min-height:100dvh;display:grid;grid-template-columns:200px minmax(0,1fr)}
.side-nav{position:sticky;top:0;height:100dvh;padding:84px 12px 20px;background:rgb(20, 21, 24);border-right:1px solid var(--ui-line);display:flex;flex-direction:column;gap:8px;z-index:3}
.brand{display:none}
.side-nav [role=tablist]{display:grid;gap:2px}
.side-nav button{width:100%;height:36px;min-height:36px;padding:0 12px;text-align:left;background:transparent;border:0;color:var(--ui-muted);font-size:13px}
.side-nav button[aria-selected=true]{background:var(--ui-surface-2);color:var(--ui-fg);font-weight:500;box-shadow:none}
.side-nav button:hover:not([aria-selected=true]){color:var(--ui-fg)}
.workspace{min-width:0;display:grid;grid-template-rows:64px minmax(0,1fr);min-height:0}
.global-header{min-width:0;min-height:64px;padding:12px 28px;border-bottom:1px solid var(--ui-line);display:flex;align-items:center;justify-content:space-between;gap:16px}
.global-brand{display:flex;align-items:baseline;gap:12px;min-width:0}
.global-brand strong{font-size:20px;letter-spacing:-.02em}
.global-brand span{color:var(--ui-muted);font-size:12px}
.global-status{display:flex;align-items:center;gap:8px}
.workspace-main{min-width:0;min-height:0;padding:24px 28px 96px;overflow:auto}
.section-layout{display:grid;grid-template-columns:minmax(0,1fr) minmax(300px,360px);gap:24px;align-items:start}
.section-layout[data-active-panel=alerts],.section-layout[data-active-panel=event-log]{grid-template-columns:minmax(0,1fr)}
.sections{min-width:0}
.panel{display:flex;flex-direction:column;gap:20px;min-width:0}
.panel-intro,.intro{margin:0;color:var(--ui-muted);font-size:13px}
.panel-title{margin:0}
.card,.editor-column{min-width:0;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:8px;padding:16px}
.card-head{min-height:44px;margin:-4px 0 12px;padding:0 0 12px;border-bottom:1px solid var(--ui-line);display:flex;align-items:center;justify-content:space-between;gap:12px}
.card-head h2{font-size:16px;font-weight:700}
.muted{color:var(--ui-muted)}
.mono,input[type=number],.mono-value{font-family:"Commit Mono",ui-monospace,SFMono-Regular,monospace;font-variant-numeric:tabular-nums}
label{display:grid;gap:6px;color:var(--ui-muted);font-size:12px;font-weight:400;min-width:0}
input,select,textarea,button{font:400 13px/1.2 "Schibsted Grotesk",Arial,sans-serif;color:var(--ui-fg);background:var(--ui-bg);border:1px solid var(--ui-line);border-radius:4px;min-width:0;min-height:32px;padding:0 10px}
textarea{min-height:72px;padding:8px 10px;resize:vertical}
input::placeholder,textarea::placeholder{color:color-mix(in srgb,var(--ui-muted) 85%,transparent);font-weight:400}
button{cursor:pointer;background:var(--ui-surface-2);transition:background-color .15s ease,color .15s ease,border-color .15s ease}
button:hover:not(:disabled){border-color:#6c7078;color:var(--ui-fg)}
button:disabled{opacity:1;color:var(--ui-muted);background:transparent;border-color:var(--ui-line);cursor:not-allowed}
button:focus-visible,a:focus-visible,input:focus-visible,select:focus-visible,textarea:focus-visible,[role=tab]:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
a{color:var(--ui-accent);text-decoration:none}
.btn-primary,.savebar [data-page-save]{height:44px;min-height:44px;padding:0 18px;background:var(--ui-accent);border-color:var(--ui-accent);color:var(--ui-accent-ink);font-weight:700}
.btn-quiet{background:transparent;border-color:transparent;color:var(--ui-accent)}
.btn-small{height:32px;min-height:32px}
.toolbar,.action-row{display:flex;align-items:end;gap:8px;flex-wrap:wrap;margin:12px 0}
.toolbar label,.action-row label{min-width:0}
.grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 16px}
.section-state{min-height:20px;height:auto;margin:0;font-size:13px;color:var(--ui-muted)}
.section-state[data-kind=error],[data-kind=error]{color:var(--ui-danger)}
.chip,.badge,.status-chip{min-height:24px;display:inline-flex;align-items:center;gap:7px;padding:0 10px;border:1px solid var(--ui-line);border-radius:999px;color:var(--ui-muted);font-size:12px;white-space:nowrap}
.status-chip::before{content:"";width:8px;height:8px;border-radius:50%;background:currentColor}
.status-chip[data-state=ok]{color:var(--ui-ok);border-color:#2f5a42}
.status-chip[data-state=error]{color:var(--ui-danger);border-color:color-mix(in srgb,var(--ui-danger) 45%,var(--ui-line))}
.status-chip[data-state=warning]{color:var(--ui-accent);border-color:color-mix(in srgb,var(--ui-accent) 45%,var(--ui-line))}
.event-log-filters{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:12px;align-items:end;padding:16px;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:8px}
.event-log-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.event-log-filters .event-log-toolbar{align-self:end}
.event-log-layout{display:grid;grid-template-columns:minmax(0,1.1fr) minmax(320px,.9fr);gap:12px;height:min(640px,calc(100dvh - 460px));min-height:300px;min-width:0}
.event-log-column{height:100%;min-height:0;overflow:hidden;display:flex;flex-direction:column}
.event-log-column .card-head{flex:none}
.event-log-scroll,.event-log-detail{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable}
.event-log-table{width:100%;min-width:520px;border-collapse:collapse;text-align:left;font-size:12px}
.event-log-table th{position:sticky;top:0;z-index:1;padding:9px 8px;background:var(--ui-surface-2);color:var(--ui-muted);font-size:11px;font-weight:600;letter-spacing:.04em}
.event-log-table td{padding:8px;border-top:1px solid var(--ui-line);vertical-align:top;overflow-wrap:anywhere}
.event-log-row{width:100%;min-height:32px;padding:4px 6px;border:0;background:transparent;text-align:left;font:12px "Commit Mono",ui-monospace,monospace;font-variant-numeric:tabular-nums}
.event-log-row[aria-pressed=true]{color:var(--ui-accent);background:color-mix(in srgb,var(--ui-accent) 8%,transparent)}
.event-log-row:focus-visible{outline:2px solid var(--ui-accent);outline-offset:1px}
.event-log-detail{display:grid;align-content:start;gap:16px;padding-right:4px}
.event-log-detail section{display:grid;gap:8px;padding-bottom:12px;border-bottom:1px solid var(--ui-line)}
.event-log-detail h3{margin:0;color:var(--ui-fg);font-size:12px}
.event-log-detail pre{max-height:180px;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;background:var(--ui-bg);border:1px solid var(--ui-line);border-radius:6px;padding:10px;font:11px/1.45 "Commit Mono",ui-monospace,monospace}
.event-log-detail dl{display:grid;grid-template-columns:minmax(100px,.7fr) minmax(0,1.3fr);gap:4px 10px;margin:0;font-size:12px}
.event-log-detail dt{color:var(--ui-muted)}
.event-log-detail dd{margin:0;overflow-wrap:anywhere}
.event-log-empty{margin:0;color:var(--ui-muted);font-size:13px}
.toast-region{position:fixed;right:20px;top:16px;z-index:30;width:min(380px,calc(100vw - 32px));min-height:52px;padding:12px 16px;background:var(--ui-surface-2);border:1px solid var(--ui-line);border-radius:8px;box-shadow:0 8px 30px #0008;pointer-events:none}
.toast-region button{pointer-events:auto}
.toast-region[hidden]{display:block;visibility:hidden;opacity:0;pointer-events:none}
.toast-region:not([hidden]){opacity:1}
.savebar{position:fixed;bottom:0;left:200px;right:0;z-index:20;min-height:68px;padding:12px 28px;background:var(--ui-surface);border-top:1px solid var(--ui-line);display:flex;align-items:center;justify-content:flex-end;gap:8px}
.savebar [data-page-save-state]{margin-right:auto;color:var(--ui-muted);font-size:13px}
.savebar [data-page-save-state][data-dirty=true]{color:var(--ui-accent)}
.savebar [data-page-save-state][data-dirty=true]::before{content:"";display:inline-block;width:8px;height:8px;margin-right:8px;border-radius:50%;background:var(--ui-accent)}
.savebar [data-page-discard]{height:44px;min-height:44px;padding:0 18px}
.rule-layout{display:grid;grid-template-columns:minmax(0,1fr);gap:16px;min-width:0}
.event-tabs{display:flex;gap:4px;overflow-x:auto;border-bottom:1px solid var(--ui-line);scrollbar-width:thin}
.event-tabs button{flex:0 0 auto;height:36px;min-height:36px;background:transparent;border:0;border-radius:0;color:var(--ui-muted);padding:0 12px;white-space:nowrap}
.event-tabs button[aria-selected=true]{color:var(--ui-fg);font-weight:500;box-shadow:inset 0 -2px var(--ui-accent)}
.event-tabs .mono{margin-left:6px;color:var(--ui-muted);font-size:11px}
.rules-list{padding:0;overflow:hidden}
.rules-list .card-head{margin:0;padding:12px 16px;border-bottom:1px solid var(--ui-line)}
.rules{max-height:52vh;display:grid;overflow:auto;overscroll-behavior:contain}
.rule-row{min-height:56px;display:grid;grid-template-columns:32px 44px minmax(0,1fr) auto;gap:12px;align-items:center;padding:10px 16px;border-bottom:1px solid var(--ui-line)}
.rule-row.is-selected{background:var(--ui-surface-2);box-shadow:inset 3px 0 var(--ui-accent)}
.rule-info{min-width:0}
.rule-info strong{font-size:14px;font-weight:500}
.rule-sentence{margin-top:3px;color:var(--ui-muted);font-size:13px;overflow:hidden;text-overflow:ellipsis}
.rule-tags{display:flex;justify-content:flex-end;gap:6px;flex-wrap:wrap}
.rule-tags .rule-edit{min-width:28px;min-height:28px;font-size:12px}
.rule-toggle{width:36px;height:20px;min-height:20px;padding:0;position:relative;border:0;border-radius:999px;background:var(--ui-line)}
.rule-toggle::after{content:"";position:absolute;left:2px;top:2px;width:16px;height:16px;border-radius:50%;background:var(--ui-fg);transition:transform .15s ease}
.rule-toggle[aria-checked=true]{background:var(--ui-accent)}
.rule-toggle[aria-checked=true]::after{transform:translateX(16px);background:var(--ui-accent-ink)}
.rule-switch-label{position:absolute;width:1px;height:1px;clip:rect(0,0,0,0);overflow:hidden}
.rule-edit{background:transparent;border:0;color:var(--ui-muted);min-width:32px;padding:0 4px}
.fallback-row{grid-template-columns:32px 44px minmax(0,1fr) auto}
.fallback-row .rule-toggle{display:none}
.fallback-lock{font-size:12px;color:var(--ui-muted)}
.rule-editor{min-width:0;padding:20px}
.rule-editor-head{display:flex;justify-content:space-between;align-items:center;gap:12px}
.rule-editor-head h2{font-size:20px}
.rule-fields{display:grid;grid-template-columns:minmax(0,1.4fr) minmax(130px,.6fr) minmax(140px,.7fr);gap:12px 16px}
.rule-fields .name-field{grid-column:1}
.rule-fields .cooldown-pair{grid-column:2/4;display:grid;grid-template-columns:1fr 1fr;gap:12px}
.rule-fields .check-field{display:flex;align-items:center;gap:8px;align-self:end;min-height:32px}
.rule-fields .check-field input,.property-check input{width:16px;height:16px;min-height:0;padding:0}
.conditions{display:grid;gap:8px}
.condition{display:grid;grid-template-columns:minmax(0,1.2fr) minmax(0,1fr) minmax(0,1fr) 32px;gap:8px;align-items:end}
.condition button{width:32px;padding:0;font-size:18px;color:var(--ui-muted)}
.rule-section{display:grid;gap:8px}
.rule-section h3{margin:0}
.action-row-editor{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.action-chip{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 8px;background:var(--ui-surface-2);border-radius:4px}
.choice-row{display:grid;grid-template-columns:96px minmax(0,1fr) 32px;grid-template-areas:"weight actions remove" "add actions remove";gap:8px 12px;align-items:center}
.choice-row input[type=number]{width:96px}
.choice-row>[data-choice-weight]{grid-area:weight}
.choice-row>[data-choice-actions]{grid-area:actions}
.choice-row>[data-add-action]{grid-area:add;justify-self:start}
.choice-row>[aria-label="Variante entfernen"]{grid-area:remove;align-self:start}
.weight-status{min-height:20px;display:flex;align-items:center;gap:12px;font:13px "Commit Mono",monospace}
.weight-status[data-valid=true]{color:var(--ui-ok)}
.weight-status[data-valid=false]{color:var(--ui-danger)}
.weight-status button{font:12px "Schibsted Grotesk",Arial,sans-serif}
.editor-error{min-height:20px;font-size:12px;color:var(--ui-danger)}
.section-aside{position:sticky;top:88px;display:grid;gap:16px}
.aside-card{padding:16px}
.aside-card h2{margin-bottom:12px}
.aside-preview{position:relative;aspect-ratio:16/9;overflow:hidden;border-radius:4px;background-color:rgb(32, 34, 39);background-image:linear-gradient(45deg,#292c31 25%,transparent 25%,transparent 75%,#292c31 75%),linear-gradient(45deg,#292c31 25%,transparent 25%,transparent 75%,#292c31 75%);background-size:16px 16px;background-position:0 0,8px 8px}
.aside-caption{margin:8px 0 0;color:var(--ui-muted);font-size:12px}
.aside-fields{display:grid;gap:10px}
.aside-actions{display:flex;gap:8px}
.aside-actions>*{flex:1}
.status-list{display:grid;gap:8px}
.status-line{display:flex;justify-content:space-between;gap:8px;font-size:13px}
.status-line span:first-child{color:var(--ui-muted)}
.connection-source-line{display:grid;grid-template-columns:minmax(110px,140px) minmax(0,1fr);align-items:center}
.connection-source-line>div{display:flex;min-width:0;gap:8px}
.connection-source-line input{min-width:0;flex:1}
.condition-result{display:flex;justify-content:space-between;gap:8px;padding:5px 0;border-bottom:1px solid var(--ui-line);font-size:13px}
.condition-result strong{font:12px "Commit Mono",monospace}
.condition-result strong[data-match=true]{color:var(--ui-ok)}
.condition-result strong[data-match=false]{color:var(--ui-danger)}
.alert-overview{display:grid;gap:20px}
.overview-head{display:flex;align-items:end;justify-content:space-between;gap:16px}
.overview-head h1{margin:0}
.box-settings{display:grid;grid-template-columns:150px minmax(120px,auto) auto minmax(150px,1fr) auto;gap:12px;align-items:end;padding:12px 16px;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:8px}
.box-settings-editor{position:relative;z-index:20;flex:none}
.box-settings-editor>summary{min-height:28px;padding:4px 9px;border:1px solid var(--ui-line);border-radius:5px;background:var(--ui-surface-2);color:var(--ui-fg);cursor:pointer;font-size:12px;list-style:none}
.box-settings-editor>summary::-webkit-details-marker{display:none}
.box-settings-editor>[data-box-settings-slot]{position:absolute;top:calc(100% + 6px);right:0;width:min(560px,calc(100vw - 24px));max-height:calc(100dvh - 160px);overflow:auto;padding:8px;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:8px;box-shadow:0 12px 28px #0009}
.box-settings-editor .box-settings{grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:8px;border:0}
.box-settings-editor .box-settings .box-url{grid-column:1/-1}
.box-settings-editor .box-settings .box-instruction{display:none}
.box-conflict-slot{grid-column:1/-1;height:88px;min-height:88px}
.box-config-conflict{box-sizing:border-box;display:flex;align-content:center;align-items:center;flex-wrap:wrap;gap:4px 10px;width:100%;height:100%;padding:8px 10px;background:#2a2418;border:1px solid #6a5428;border-radius:5px;font-size:12px;line-height:1.35}
.box-config-conflict::before{content:"⚠";color:var(--ui-accent)}
.box-config-conflict button{background:transparent;border:0;color:var(--ui-accent);padding:0;text-decoration:underline}
.canvas-column{position:relative}
.box-settings>label,.box-settings>div{min-width:0;margin:0}
.box-settings [data-obs-size]{font:13px "Commit Mono",monospace;color:var(--ui-accent);min-height:32px;display:flex;align-items:center}
.box-settings [data-custom-size]{grid-column:2;display:grid;grid-template-columns:1fr 1fr;gap:8px}
.box-settings [data-custom-size][hidden]{display:none}
.box-settings .box-url{grid-column:4}
.box-copy-field{display:flex;gap:8px}
.box-copy-field input{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font:12px "Commit Mono",monospace}
.box-instruction{display:none}
.alert-tiles{display:grid;grid-template-columns:repeat(auto-fill,minmax(300px,360px));gap:16px;align-items:start}
.alert-tile{min-width:0;overflow:hidden;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:8px}
.alert-preview{position:relative;aspect-ratio:16/9;overflow:hidden;background-color:rgb(32, 34, 39);background-image:linear-gradient(45deg,#292c31 25%,transparent 25%,transparent 75%,#292c31 75%),linear-gradient(45deg,#292c31 25%,transparent 25%,transparent 75%,#292c31 75%);background-size:32px 32px;background-position:0 0,16px 16px}
.alert-preview-canvas{position:absolute;left:0;top:0;transform-origin:top left}
.alert-preview-canvas .aw-layer,.aside-preview-canvas .aw-layer{position:absolute;box-sizing:border-box}
.alert-tile-open{display:block;width:100%;min-height:0;padding:0;border:0;border-radius:0;background:transparent;text-align:left}
.alert-tile-open:hover{border-color:transparent;background:transparent;color:var(--ui-fg)}
.alert-tile:has(.alert-tile-open:hover),.alert-tile:has(.alert-tile-open:focus-visible){border-color:var(--ui-accent)}
.alert-tile-open:hover .alert-preview{filter:brightness(1.04)}
.alert-tile-open h2{margin:0;padding:12px 12px 0}
.alert-tile-body{padding:0 12px 12px}
.alert-tile-name{font-size:16px;font-weight:700;overflow-wrap:anywhere}
.alert-used-by{min-height:34px;margin:4px 0 12px;color:var(--ui-muted);font-size:12px}
.alert-tile-actions{display:flex;justify-content:flex-end;gap:4px}
.alert-tile-actions button{flex:0 0 32px;width:32px;height:32px;min-height:32px;padding:0;border-color:transparent;background:transparent;color:var(--ui-muted)}
.alert-tile-actions button svg{width:16px;height:16px;stroke:currentColor;stroke-width:1.5;fill:none}
.alert-tile-actions .danger{color:var(--ui-danger)}
body[data-editor-open=true] .workspace{height:calc(100dvh - 68px);min-height:0;grid-template-rows:64px minmax(0,1fr)}
body[data-editor-open=true] .workspace-main{padding:0;overflow:hidden}
body[data-editor-open=true] .section-layout{display:block;height:100%}
body[data-editor-open=true] .sections{height:100%}
body[data-editor-open=true] #panel-alerts{height:100%;gap:0}
body[data-editor-open=true] .alert-overview{display:none}
body[data-editor-open=true] .editor-workspace{display:grid}
body[data-editor-open=true] .section-aside{display:none}
.alert-box-row .back-button{flex:none}
.alert-box-row strong{font-size:13px}
.alert-box-row label{display:flex;align-items:center;gap:8px;white-space:nowrap}
.alert-box-row select{width:96px}
.alert-box-row .box-size-inline{font:12px "Commit Mono",monospace;color:var(--ui-accent);white-space:nowrap}
.alert-box-row .box-inline-url{flex:1;min-width:120px}
.alert-box-row .box-inline-url input{width:100%;font:12px "Commit Mono",monospace;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.editor-toolbar .alert-current{min-width:100px;max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:500}
.editor-toolbar select{height:32px}
.editor-toolbar .preview-type{display:flex;align-items:center;gap:8px;white-space:nowrap}
.editor-toolbar .preview-type-select{width:150px}
.editor-toolbar .spacer{flex:1}
.segmented{display:flex;border:1px solid var(--ui-line);border-radius:4px;overflow:hidden}
.segmented button{height:32px;min-height:32px;border:0;border-right:1px solid var(--ui-line);border-radius:0}
.segmented button:last-child{border-right:0}
.segmented button[aria-pressed=true]{background:var(--ui-accent);color:var(--ui-accent-ink);font-weight:700}
.editor-layout{display:grid;grid-template-columns:232px minmax(0,1fr) 300px;min-height:0;gap:0;overflow:hidden}
.editor-column{min-height:0;padding:12px;background:var(--ui-surface);border:0;border-right:1px solid var(--ui-line);border-radius:0;display:flex;flex-direction:column;gap:8px;overflow:hidden}
.editor-column h3{font-size:12px}
.editor-layout>.editor-column:first-child{padding:10px 8px}
.editor-column-scroll{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:var(--ui-line) transparent}
.editor-layout>.editor-column:first-child .editor-column-scroll{flex:1;max-height:none}
.layer-head{display:flex;justify-content:space-between;align-items:center;gap:8px}
.layer-head button{height:28px;min-height:28px;font-size:12px}
.layer-add-menu{position:relative}
.layer-add-menu details{position:relative}
.layer-add-menu summary{list-style:none;cursor:pointer;height:28px;display:flex;align-items:center;padding:0 8px;border:1px solid var(--ui-line);border-radius:4px;font-size:12px}
.layer-add-menu summary::-webkit-details-marker{display:none}
.layer-add-menu details[open] .layer-menu-popover{display:grid}
.layer-menu-popover{display:none;position:absolute;top:32px;right:0;z-index:8;width:220px;max-height:min(70vh,440px);overflow:auto;padding:8px;background:var(--ui-surface-2);border:1px solid var(--ui-line);border-radius:8px;box-shadow:0 12px 28px #0008}
.layer-menu-popover h4{margin:8px 4px 4px;color:var(--ui-muted);font-size:11px;text-transform:uppercase;letter-spacing:.06em}
.layer-menu-popover button,.layer-menu-popover select{width:100%;min-height:32px;text-align:left}
.layer-menu-popover select{margin-top:4px}
.layer-menu-popover .menu-row{display:flex;gap:4px}
.layer-menu-popover .menu-row>*{flex:1}
.layer-row{display:grid;grid-template-columns:18px minmax(0,1fr) 24px 24px;align-items:center;gap:6px;min-height:44px;padding:4px 6px;border:1px solid transparent;border-radius:4px}
.layer-row.is-selected{border-color:var(--ui-accent);background:var(--ui-surface-2)}
.layer-drag-handle{color:var(--ui-muted);font:11px "Commit Mono",monospace}
.layer-type-icon{display:none}
.layer-row .layer-select{display:grid;min-width:0;overflow:hidden;text-align:left;padding:0 2px;border:0;background:transparent;font-size:13px}
.layer-row .layer-select::after{content:attr(data-kind);color:var(--ui-muted);font-size:11px}
.layer-row>[data-layer-action=visibility],.layer-row>[data-layer-action=lock]{width:24px;height:24px;min-height:24px;padding:0;border:0;background:transparent;color:var(--ui-muted)}
.layer-action-toolbar{display:flex;align-items:center;gap:4px;margin-top:auto;padding:8px 4px;border-top:1px solid var(--ui-line)}
.layer-action-toolbar button{width:32px;height:32px;min-height:32px;padding:0}
.layer-action-toolbar [data-layer-action=remove]{margin-left:auto;color:var(--ui-danger)}
.canvas-tools{display:flex;align-items:center;justify-content:space-between;gap:8px;min-width:0;padding:4px 20px;border-bottom:1px solid var(--ui-line);font:12px "Commit Mono",monospace;color:var(--ui-muted)}
.canvas-tools label{display:flex;align-items:center;gap:8px;font:12px "Schibsted Grotesk",Arial,sans-serif}
.canvas-tools select{width:84px;font:12px "Commit Mono",monospace}
.canvas-stage-area{display:grid;place-items:center;min-width:0;min-height:0;padding:24px}
.canvas-frame{position:relative;width:auto;height:auto;max-width:100%;max-height:100%;aspect-ratio:var(--canvas-ratio,16/9);min-width:0;overflow:hidden;background-color:rgb(32, 34, 39);background-image:linear-gradient(45deg,#292c31 25%,transparent 25%,transparent 75%,#292c31 75%),linear-gradient(45deg,#292c31 25%,transparent 25%,transparent 75%,#292c31 75%);background-size:20px 20px;background-position:0 0,10px 10px;outline:1px solid var(--ui-line)}
.canvas-stage{position:absolute;inset:0;overflow:hidden;touch-action:none;transform-origin:center center}
.canvas-stage [data-canvas],.canvas-stage [data-guides]{position:absolute;inset:0;overflow:hidden}
.canvas-stage [data-guides]{pointer-events:none}
.canvas-stage .aw-layer{position:absolute;box-sizing:border-box;transform-origin:center center;pointer-events:auto;touch-action:none;cursor:move}
.canvas-stage .aw-layer.is-selected{outline:1.5px solid var(--ui-accent)}
.canvas-stage .aw-layer.is-invalid{outline:1.5px solid var(--ui-danger);box-shadow:0 0 0 2px color-mix(in srgb,var(--ui-danger) 25%,transparent)}
.canvas-stage .aw-layer.is-locked{cursor:not-allowed}
.resize-handle{position:absolute;width:8px;height:8px;min-height:0;padding:0;background:#17181b;border:1px solid var(--ui-accent);border-radius:1px;z-index:55}
.resize-nw{left:0;top:0;cursor:nwse-resize}
.resize-n{left:50%;top:0;cursor:ns-resize}
.resize-ne{right:0;top:0;cursor:nesw-resize}
.resize-e{right:0;top:50%;cursor:ew-resize}
.resize-se{right:0;bottom:0;cursor:nwse-resize}
.resize-s{left:50%;bottom:0;cursor:ns-resize}
.resize-sw{left:0;bottom:0;cursor:nesw-resize}
.resize-w{left:0;top:50%;cursor:ew-resize}
.snap-guide{position:absolute;z-index:50;pointer-events:none;border-color:var(--ui-accent);border-style:dashed}
.snap-guide-x{top:0;bottom:0;border-left:1px dashed}
.snap-guide-y{left:0;right:0;border-top:1px dashed}
.canvas-hint{margin:0;padding:3px 12px;color:var(--ui-muted);font-size:11px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.editor-properties{padding:12px;overflow:hidden}
.property-field{margin:0 0 10px;color:var(--ui-muted);font-size:12px;font-weight:400}
.property-field input,.property-field select,.property-field textarea{width:100%;font-size:13px;font-weight:400}
.property-check{display:flex;align-items:center;gap:8px;margin:8px 0;color:var(--ui-muted);font-size:12px;font-weight:400}
.property-group-title{margin:14px 0 6px;padding-top:10px;border-top:1px solid var(--ui-line);font-size:11px;color:var(--ui-muted);letter-spacing:.07em;text-transform:uppercase}
.placeholder-chips{display:flex;gap:5px;flex-wrap:wrap}
.placeholder-chips button{min-height:24px;padding:0 8px;color:var(--ui-accent);font:11px "Commit Mono",monospace}
.timeline-head{display:flex;align-items:center;gap:8px}
.timeline-head h3{color:var(--ui-fg);font-size:14px;letter-spacing:0;text-transform:none}
.timeline-head .timeline-tools{display:flex;align-items:center;gap:8px;margin:0}
.timeline-tools label{display:flex;align-items:center;gap:6px}
.timeline-tools input{min-height:0;padding:0}
.timeline-readout{margin-left:auto;color:var(--ui-muted);font:12px "Commit Mono",monospace}
.timeline-list{display:grid;align-content:start;gap:4px;overflow:auto;scrollbar-width:thin}
.timeline-row{display:grid;grid-template-columns:160px minmax(0,1fr);gap:8px;align-items:center;min-height:18px}
.timeline-track.is-selected{border-color:var(--ui-accent)}
.timeline-row.is-selected>span{color:var(--ui-fg)}
.timeline-row>span{color:var(--ui-muted);font-size:12px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.timeline-track{position:relative;height:18px;background:#17181b;border:1px solid transparent;border-radius:3px;touch-action:none}
.timeline-bar{position:absolute;top:0;height:100%;min-height:0;min-width:18px;padding:0;border:0;border-radius:3px;touch-action:none;background:#6b5426}
.timeline-enter{top:0;background:#6b5426}
.timeline-exit{top:0;background:#4a3d22}
.timeline-end-handle{position:absolute;right:0;top:0;width:6px;height:100%;background:#e9a23b;cursor:ew-resize}
.timeline-markers{display:block;position:relative;height:4px}
.timeline-marker{position:absolute;top:0;bottom:0;width:1px;background:var(--ui-accent)}
.timeline-visible{background:#3b3f46}
.timeline-tts{background:transparent;border-left:1px dashed var(--ui-ok)}
.timeline-playhead{z-index:3;top:-6px;bottom:-6px;width:2px;min-height:0;padding:0;border:0;border-radius:0;background:var(--ui-fg);cursor:ew-resize}
.media-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(200px,1fr));gap:12px;max-height:640px;overflow:auto}
.media-card{position:relative;min-width:0;padding:12px;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:8px}
.media-preview{width:100%;aspect-ratio:16/9;height:auto;object-fit:contain;background:rgb(32, 34, 39);border-radius:4px}
.media-card p{margin:6px 0;font-size:12px}
.media-meta{display:flex;align-items:center;gap:8px;font:12px "Commit Mono",monospace}
.media-card .media-kind{font-family:"Schibsted Grotesk",Arial,sans-serif}
.media-card>p:nth-last-of-type(1){display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.list-layout{display:grid;grid-template-columns:minmax(260px,280px) minmax(0,1fr);gap:16px;align-items:start}
.list-layout>.card:first-child .card-head,.list-layout>.card:nth-child(2) .card-head{display:grid;grid-template-columns:minmax(0,1fr);align-items:stretch;gap:8px;min-height:0;margin:0 0 12px;padding:0 0 12px}
.list-layout>.card:first-child .card-head .toolbar,.list-layout>.card:nth-child(2) .card-head .member-toolbar{width:100%;margin:0;flex-wrap:nowrap}
.list-layout>.card:first-child .card-head .toolbar{align-items:end}
.list-layout>.card:first-child .list-name-field{flex:1 1 0;min-width:0}
.list-layout>.card:nth-child(2) .member-toolbar label{flex:1 1 180px;min-width:0;max-width:320px}
.list-layout>.card:nth-child(2) .member-toolbar label input{width:100%}
.manager-card .card-head{display:grid;grid-template-columns:minmax(0,1fr);align-items:stretch;gap:8px;min-height:0;margin:0 0 12px;padding:0 0 12px}
.manager-card .card-head .toolbar{margin:0;flex-wrap:nowrap;align-items:end}
.manager-card .card-head .toolbar label{flex:1 1 0;min-width:0;max-width:320px}
.member-toolbar{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.member-toolbar label{flex:1;min-width:160px}
.member-toolbar [data-member-page]{font:11px "Commit Mono",monospace;color:var(--ui-muted);white-space:nowrap}
.member-row,.list-row{display:flex;align-items:center;gap:8px;justify-content:space-between;min-height:36px;border-bottom:1px solid var(--ui-line)}
.manager-card .member-login{margin-right:auto}
[data-list-items],[data-member-items],[data-manager-list]{max-height:320px;overflow:auto;overscroll-behavior:contain}
.connection-links{display:grid;gap:8px;overflow-wrap:anywhere}
.status-stack{min-height:20px}
.upload-progress-slot{height:8px;margin:8px 0}
.upload-progress-slot progress{display:block;width:100%;height:8px}
.upload-progress-slot progress[hidden]{visibility:hidden}
.media-kind{display:inline-flex;padding:2px 8px;border:1px solid var(--ui-line);border-radius:999px;color:var(--ui-muted);font-size:11px}
.section-aside details{display:contents}
.section-aside summary{display:none}
.sr-only{position:absolute!important;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.logout-link{display:inline-flex;align-items:center;background:var(--ui-surface-2);border:1px solid var(--ui-line);padding:0 12px;border-radius:4px}
.rule-template-control{position:relative}
.rule-template-menu{position:absolute;top:36px;right:0;z-index:5;display:grid;width:160px;padding:6px;background:var(--ui-surface-2);border:1px solid var(--ui-line);border-radius:6px;box-shadow:0 10px 24px #0008}
.rule-template-menu[hidden]{display:none!important}
.rule-template-menu button{border:0;background:transparent;text-align:left}
.rule-row .rule-info:hover{color:var(--ui-fg)}
.rule-row .rule-toggle:focus-visible,.rule-row .rule-info:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
.rule-tags button{min-width:28px;min-height:28px;padding:0 6px;font-size:11px}
.rule-tags .chip{height:24px}
.danger{color:var(--ui-danger)!important}
.alert-name-field input{width:100%}
.editor-toolbar button svg{width:14px;height:14px;display:block}
.editor-properties .editor-column-scroll{flex:1;max-height:none;display:flex;flex-direction:column;align-items:stretch}
.property-check-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.property-check-grid .property-check{margin:0}
.alert-property-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.property-value-grid{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:8px}
.property-secondary-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.property-animation-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}
.provider-value{min-height:32px;display:flex;align-items:center;color:var(--ui-fg);font-size:13px}
.voice-test-row{align-items:end}
.voice-test-row label{flex:1 1 auto}
.member-toolbar button{width:32px;padding:0}
.manager-card .toolbar label{min-width:160px;flex:1 1 240px}
.list-name-field{flex:1 1 160px}
.connection-links a.btn-small{display:inline-flex;align-items:center;justify-content:center;background:var(--ui-surface-2);border:1px solid var(--ui-line);color:var(--ui-fg);padding:0 12px;border-radius:4px}
a.btn-small{display:inline-flex;align-items:center;justify-content:center;background:var(--ui-surface-2);border:1px solid var(--ui-line);color:var(--ui-fg);padding:0 12px;border-radius:4px}
.connection-links p{margin:0;padding:6px 0;border-bottom:1px solid var(--ui-line)}
.connection-links a{overflow-wrap:anywhere}
.media-card audio{display:none}
.media-card .media-card-delete{position:absolute;right:8px;top:8px;width:32px;height:32px;min-height:32px;padding:0;color:var(--ui-danger)}
.media-card-name{width:calc(100% - 40px);border-color:transparent;background:transparent}
.aside-preview-canvas{position:absolute;left:0;top:0;transform-origin:top left;pointer-events:none}
.alert-box-row>[data-box-settings-slot]{flex:1;min-width:0}
.alert-box-row .box-settings .box-instruction{display:none}
.alert-box-row .box-settings [data-obs-size]{white-space:nowrap}
.alert-box-row .box-copy-field{flex-wrap:nowrap}
.alert-box-row .box-copy-field input{min-width:0}
.editor-toolbar{display:flex;align-items:center;gap:8px;min-width:0;padding:6px 12px;border-bottom:1px solid var(--ui-line);overflow:hidden}
.layer-row:focus-within,.layer-row button:focus-visible{outline:2px solid var(--ui-accent);outline-offset:2px}
.alert-tile-actions .btn-primary{min-width:0}
.canvas-stage[data-zoom="25"]{scale:.25}
.canvas-stage[data-zoom="50"]{scale:.5}
.canvas-stage[data-zoom="75"]{scale:.75}
.canvas-stage[data-zoom="100"]{scale:1}
.timeline-head label{display:flex;align-items:center;gap:6px}
.rule-fields label.check-field{display:flex;color:var(--ui-muted)}
.action-config{display:flex;gap:6px;flex-wrap:wrap}
.action-config input{min-width:130px}
.rule-editor .rule-section[hidden]{display:none!important}
.upload-drop input[type=file]{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0}
.upload-drop:focus-within{outline:2px solid var(--ui-accent);outline-offset:2px}
.upload-drop{min-height:120px;padding:16px;border:1px dashed var(--ui-line);border-radius:8px;display:grid;place-items:center;text-align:center;position:relative;cursor:pointer}
.upload-drop small{font-size:12px;color:var(--ui-muted)}
.editor-workspace{height:100%;min-height:0;display:grid;grid-template-rows:48px minmax(0,1fr) 176px;overflow:hidden;background:var(--ui-bg);position:relative}
.editor-conflict{position:absolute;top:96px;left:0;right:0;z-index:9;min-height:40px;padding:8px 16px;background:#2a2418;border-bottom:1px solid #6a5428;display:flex;align-items:center;gap:12px}
.editor-conflict::before{content:"⚠";color:var(--ui-accent)}
.editor-conflict button{background:transparent;border:0;color:var(--ui-accent);padding:0;text-decoration:underline}
.composition-warning{min-height:20px;color:var(--ui-muted);font-size:12px}
.selection-label{position:absolute;z-index:60;max-width:240px;padding:2px 6px;transform:translateY(-100%);overflow:hidden;text-overflow:ellipsis;white-space:nowrap;border-radius:4px;background:var(--ui-accent);color:var(--ui-accent-ink);font:10px "Commit Mono",monospace;pointer-events:none}
.alert-box-row .box-settings .box-copy-field button{white-space:nowrap}
:root{color-scheme:dark;accent-color:var(--ui-accent);--ui-bg:#17181b;--ui-surface:#1f2125;--ui-surface-2:#292c31;--ui-line:#3b3f46;--ui-fg:#ece9e2;--ui-muted:#a6a39b;--ui-accent:#e9a23b;--ui-accent-ink:#17181b;--ui-ok:#6fcf97;--ui-danger:#f28b7d;font:14px/1.45 "Schibsted Grotesk",Arial,sans-serif;background:var(--ui-bg);color:var(--ui-fg)}
.savebar [data-page-save]:disabled{background:transparent;color:var(--ui-muted);border-color:var(--ui-line)}
.rule-row .rule-info{display:grid;min-width:0;padding:0;border:0;background:transparent;text-align:left;width:100%}
.fallback-row .rule-info{grid-column:3;width:100%}
.fallback-row .rule-tags{grid-column:4}
body[data-editor-open=true] #composition-editor{height:100%;min-height:0}
.alert-box-row{display:flex;align-items:center;gap:10px;min-width:0;padding:6px 12px;border-bottom:1px solid var(--ui-line);background:var(--ui-surface);min-height:48px}
.alert-box-row .box-settings{display:flex;grid-template-columns:110px 96px auto minmax(120px,1fr);gap:8px;align-items:center;padding:0;background:transparent;border:0;border-radius:0;flex:1 1 0;width:auto;min-width:0}
.alert-box-row .box-settings>label:first-child{width:auto;display:flex;align-items:center;flex:0 0 auto;gap:8px;white-space:nowrap}
.alert-box-row .box-settings>label:first-child select{width:96px}
.alert-box-row .box-settings>div:has([data-obs-size]){display:flex;align-items:center;flex:0 0 auto;gap:8px;white-space:nowrap}
.alert-box-row .box-settings:has([data-custom-size]:not([hidden])) [data-custom-size]+div{display:none}
.alert-box-row .box-settings [data-custom-size]:not([hidden]){display:flex;flex:0 0 auto;gap:8px}
.alert-box-row .box-settings [data-custom-size] label{width:96px}
.alert-box-row .box-settings .box-url{grid-column:auto;display:flex;align-items:center;flex:1 1 120px;min-width:0;white-space:nowrap}
.alert-box-row .box-settings .box-copy-field{flex:1;min-width:0}
.alert-box-row .box-settings .box-copy-field input{min-width:0}
.alert-name-field{width:148px;flex:0 0 148px}
.topfi-head-actions{display:flex;align-items:center;gap:8px}
.topfi-fields{grid-template-columns:repeat(3,120px);justify-content:start}
.topfi-switch{display:grid;grid-template-columns:36px auto minmax(0,1fr);align-items:center;gap:8px}
.topfi-switch input{appearance:none;position:relative;width:36px;height:20px;min-height:20px;padding:0;border:0;border-radius:999px;background:var(--ui-line);cursor:pointer}
.topfi-switch input::after{content:"";position:absolute;left:2px;top:2px;width:16px;height:16px;border-radius:50%;background:var(--ui-fg);transition:transform .15s ease}
.topfi-switch input:checked{background:var(--ui-accent)}
.topfi-switch input:checked::after{transform:translateX(16px);background:var(--ui-accent-ink)}
.topfi-switch input:disabled{cursor:not-allowed;opacity:.55}
.topfi-switch small{grid-column:2/-1;color:var(--ui-muted);font-size:12px}
.snap-guide-label{position:absolute;left:4px;top:4px;padding:1px 4px;background:var(--ui-surface-2);color:var(--ui-accent);font:10px "Commit Mono",monospace;white-space:nowrap;border-radius:3px}
.snap-guide-y .snap-guide-label{top:2px}
.canvas-stage .snap-guide{pointer-events:none}
.canvas-column{position:relative;background:rgb(20, 21, 24);display:grid;grid-template-rows:40px minmax(0,1fr) 24px;min-width:0;min-height:0;overflow:hidden;padding:0;gap:0}
.timeline-panel{min-width:0;min-height:0;height:auto;max-height:none;display:grid;grid-template-rows:24px minmax(0,1fr);padding:8px 24px;background:var(--ui-surface);overflow:hidden;gap:4px}
@media(min-width:1800px){
  .editor-layout{grid-template-columns:248px minmax(0,1fr) 320px}
}
@media(max-height:850px) and (min-width:1280px){
  .editor-workspace{grid-template-rows:48px 48px minmax(0,1fr) 152px}
}
@media(max-width:1439px){
  .canvas-hint{display:none}
  .canvas-column{grid-template-rows:40px minmax(0,1fr)}
}
@media(max-width:1279px){
  .app-shell{display:block}
  .side-nav{position:sticky;top:0;width:100%;height:52px;padding:8px 12px;display:block;overflow-x:auto;background:rgb(20, 21, 24);border-right:0;border-bottom:1px solid var(--ui-line)}
  .side-nav [role=tablist]{display:flex;gap:4px;min-width:max-content}
  .side-nav button{width:auto;min-width:max-content;height:36px}
  .side-nav button[aria-selected=true]{box-shadow:inset 0 -2px var(--ui-accent)}
  .brand{display:none}
  .workspace{grid-template-rows:64px minmax(0,1fr)}
  .workspace-main{padding:20px 20px 96px}
  .section-layout{grid-template-columns:minmax(0,1fr)}
  .section-aside{position:static}
  .section-aside details{display:block}
  .section-aside summary{display:block;min-height:36px;padding:8px 12px;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:4px;cursor:pointer}
  .section-aside details[open] .aside-content{height:360px;max-height:360px;overflow:auto;display:grid;grid-template-columns:repeat(3,minmax(0,1fr));align-items:start;gap:12px;margin-top:8px}
  .savebar{left:0}
  .editor-workspace{grid-template-rows:48px 48px minmax(0,1fr) 152px}
  .editor-layout{grid-template-columns:208px minmax(0,1fr) 280px}
  .canvas-stage-area{padding:16px}
  .timeline-panel{padding-left:16px;padding-right:16px}
  .timeline-row{grid-template-columns:130px minmax(0,1fr)}
  body[data-editor-open=true] .workspace{height:calc(100dvh - 52px - 68px)}
  body[data-editor-open=true] .workspace-main{padding:0}
  .box-settings{grid-template-columns:140px minmax(120px,auto) auto minmax(140px,1fr) auto}
  .canvas-hint{display:none}
  .canvas-column{grid-template-rows:40px minmax(0,1fr)}
  .alert-box-row{gap:8px}
  .alert-box-row .box-settings{grid-template-columns:96px 96px auto minmax(120px,1fr);gap:6px}
}
@media(max-width:1279px) and (min-width:900px){
  .editor-layout>.canvas-column{grid-column:2;grid-row:1}
  .editor-layout>.editor-column:first-child{grid-column:1;grid-row:1}
  .editor-properties{grid-column:1/-1;grid-row:2;height:240px}
  body[data-editor-open=true] .workspace-main{overflow:auto}
  .editor-workspace{min-height:1000px}
  .editor-layout{grid-template-columns:200px minmax(0,1fr);grid-template-rows:minmax(512px,1fr) 240px;min-height:752px}
  .editor-properties .editor-column-scroll{display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));gap:16px}
  .editor-properties .property-group-title{margin-top:0}
}
@media(max-width:899px){
  .workspace-main{padding:16px 16px 100px}
  .global-header{padding:10px 16px}
  .section-aside details[open] .aside-content{height:196px;max-height:196px;grid-template-columns:repeat(3,minmax(0,1fr));overflow:hidden;gap:12px}
  .list-layout{grid-template-columns:minmax(0,1fr)}
  body[data-editor-open=true] .workspace{height:auto;min-height:calc(100dvh - 52px)}
  body[data-editor-open=true] .workspace-main{overflow:visible}
  .editor-toolbar{flex-wrap:wrap;min-height:76px}
  .editor-layout{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(320px,65vh) 180px minmax(240px,auto);overflow:visible}
  .editor-layout>.canvas-column{grid-column:1;grid-row:1;min-height:320px}
  .editor-layout>.editor-column:first-child{grid-column:1;grid-row:2;min-height:180px}
  .editor-properties{grid-column:1;grid-row:3;min-height:240px}
  .editor-layout>.editor-column:first-child .editor-column-scroll{max-height:130px}
  .timeline-panel{height:180px;max-height:180px;grid-template-rows:40px minmax(0,1fr);padding:0 12px 10px}
  .timeline-row{grid-template-columns:90px minmax(0,1fr)}
  .timeline-readout{font-size:10px}
  .canvas-stage-area{padding:14px}
  .canvas-hint{display:none}
  .box-settings{grid-template-columns:1fr 1fr}
  .box-settings .box-url{grid-column:1/-1}
  .alert-tiles{grid-template-columns:repeat(auto-fill,minmax(210px,1fr))}
  .editor-conflict{top:124px;left:0;right:0}
  .alert-box-row{flex-wrap:wrap;padding:8px}
  .alert-box-row>[data-box-settings-slot]{order:3;flex:1 0 100%;width:100%}
  .editor-workspace{height:auto;overflow:visible;grid-template-rows:auto 76px auto auto}
  .alert-box-row .box-settings{width:100%;grid-template-columns:repeat(2,minmax(0,1fr));display:grid}
  .alert-box-row .box-settings>label:first-child{display:grid;grid-template-columns:1fr;align-items:stretch}
  .alert-box-row .box-settings:has([data-custom-size]:not([hidden])){grid-template-columns:repeat(2,minmax(0,1fr))}
  .alert-box-row .box-settings [data-custom-size]:not([hidden]){display:grid;grid-template-columns:repeat(2,minmax(0,1fr))}
  .alert-box-row .box-settings .box-url{grid-column:1/-1}
  .alert-name-field{width:auto;flex:1}
  .topfi-fields{grid-template-columns:repeat(3,minmax(0,1fr))}
  .topfi-switch{grid-template-columns:36px minmax(0,1fr)}
  .topfi-switch small{grid-column:2}
  .event-log-layout{display:block;position:relative;height:min(640px,calc(100dvh - 460px));min-height:300px}
  .event-log-layout>.event-log-column:last-child{position:absolute;inset:0;z-index:2;display:none;background:var(--ui-surface)}
  .event-log-layout>.event-log-column:last-child[data-open=true]{display:flex}
}
@media(min-width:900px) and (max-width:1199px){
  .event-log-layout{grid-template-columns:minmax(0,1.35fr) minmax(320px,.65fr)}
}
@media(max-width:600px){
  .connection-source-line{grid-template-columns:minmax(0,1fr)}
  .workspace-main{padding:12px 10px 100px}
  .global-brand span{display:none}
  .global-status .status-chip{display:none}
  .panel{gap:16px}
  .grid,.rule-fields{grid-template-columns:1fr}
  .rule-fields .name-field,.rule-fields .cooldown-pair{grid-column:1}
  .rule-fields .cooldown-pair{grid-template-columns:1fr 1fr}
  .rule-row{grid-template-columns:24px 36px minmax(0,1fr);gap:8px;padding:10px}
  .rule-tags{grid-column:3;justify-content:flex-start}
  .rule-edit{grid-column:1/-1;justify-self:end}
  .condition{grid-template-columns:minmax(0,1fr) 32px}
  .condition select:first-child{grid-column:1}
  .condition select:nth-child(2){grid-column:1}
  .condition input,.condition select:nth-child(3){grid-column:1}
  .condition button{grid-column:2;grid-row:1}
  .choice-row{grid-template-columns:72px minmax(0,1fr) 32px}
  .choice-row input[type=number]{width:72px}
  .overview-head{align-items:start}
  .box-settings{grid-template-columns:1fr}
  .box-settings [data-custom-size],.box-settings .box-url{grid-column:1}
  .box-settings [data-custom-size]{grid-template-columns:1fr 1fr}
  .box-copy-field{flex-wrap:wrap}
  .box-copy-field button{width:100%}
  .alert-box-row{flex-wrap:wrap}
  .alert-box-row .box-inline-url{flex-basis:100%}
  .editor-toolbar{height:auto;min-height:76px;padding:6px}
  .editor-toolbar .preview-type-select{width:126px}
  .editor-layout{grid-template-rows:minmax(280px,50vh) 180px minmax(260px,auto)}
  .canvas-tools{padding:4px 8px}
  .canvas-stage-area{padding:10px}
  .timeline-panel{padding:0 8px 8px}
  .timeline-head h3{display:none}
  .savebar{min-height:64px;padding:8px 10px}
  .savebar [data-page-save-state]{max-width:40%;font-size:11px}
  .savebar [data-page-save],.savebar [data-page-discard]{height:40px;min-height:40px;padding:0 12px}
  .alert-box-row .box-settings [data-custom-size],.alert-box-row .box-settings .box-url{grid-column:1}
  .alert-box-row .box-settings [data-custom-size]{grid-template-columns:1fr 1fr}
  .editor-toolbar .preview-type{flex:1 1 160px;min-width:0}
  .editor-toolbar .segmented{flex:0 0 auto}
  .editor-toolbar .spacer{display:none}
  .alert-box-row .box-settings{grid-template-columns:minmax(0,1fr)}
  .alert-box-row .box-settings .box-url{grid-column:1}
  .alert-box-row .box-settings [data-custom-size]:not([hidden]){grid-template-columns:repeat(2,minmax(0,1fr))}
  .event-log-filters{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;padding:12px}
  .event-log-filters .event-log-toolbar{grid-column:1/-1}
  .event-log-layout{height:min(480px,calc(100dvh - 520px));min-height:300px}
  .event-log-column{padding:12px}
  .event-log-column .card-head{align-items:flex-start;flex-direction:column}
  .event-log-detail dl{grid-template-columns:minmax(88px,.75fr) minmax(0,1.25fr)}
}
@media(prefers-reduced-motion:reduce){
  *,*::before,*::after{scroll-behavior:auto!important;animation-duration:.01ms!important;transition-duration:.01ms!important}
}
@media(max-width:1399px) and (min-width:1280px){
  .editor-layout{grid-template-columns:208px minmax(0,1fr) 280px}
  .canvas-stage-area{padding:16px}
}
/* Round 3: the editor keeps all four working areas in one viewport. */
.editor-workspace{grid-template-rows:48px minmax(0,1fr) 176px}
.editor-toolbar .alert-name-field{display:block;flex:0 0 200px;width:200px;min-height:32px;color:var(--ui-muted);font-size:12px}
.editor-toolbar .alert-name-field input{width:100%;height:32px;min-height:32px;font-size:14px;font-weight:500}
.editor-toolbar .back-button{flex:none}
.editor-toolbar .icon-toggle{width:32px;height:32px;min-height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center}
.editor-toolbar .icon-toggle svg{width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.editor-toolbar .icon-toggle[aria-pressed=true]{color:var(--ui-accent);border-color:var(--ui-accent)}
.editor-toolbar .preview-type-select{width:150px}
.editor-layout{grid-template-columns:192px minmax(0,1fr) 264px;grid-template-rows:minmax(0,1fr);height:100%}
.editor-column{display:grid;grid-template-rows:auto minmax(0,1fr) auto;gap:0;min-height:0;overflow:hidden}
.editor-layout>.canvas-column{grid-template-rows:40px minmax(0,1fr) 24px}
.editor-column-scroll{min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-gutter:stable;scrollbar-width:thin}
.layer-row{grid-template-columns:18px 16px minmax(0,1fr) 24px 24px;min-width:0}
.layer-type-icon{display:flex;width:16px;height:16px;align-items:center;justify-content:center;color:var(--ui-muted);font:12px "Commit Mono",monospace}
.layer-row .layer-select{min-width:0;text-overflow:ellipsis;white-space:normal}
.layer-row .layer-select::after{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.layer-row>[data-layer-action=visibility],.layer-row>[data-layer-action=lock]{width:24px;height:24px;min-height:24px}
.layer-row>[data-layer-action] svg{width:16px;height:16px;stroke-width:1.5}
.layer-action-toolbar{background:#1f2125}
.layer-action-toolbar button svg{width:16px;height:16px;stroke-width:1.5}
.layer-action-toolbar button:not([data-layer-action=remove]){border-color:transparent;background:transparent;color:var(--ui-muted)}
.layer-action-toolbar [data-layer-action=remove]{border-color:transparent;background:transparent;color:var(--ui-danger)}
.editor-properties{grid-template-rows:auto minmax(0,1fr) auto;padding:0 12px;overflow:hidden}
.editor-properties-head{min-width:0;min-height:20px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.editor-properties .editor-column-scroll{grid-row:2;min-height:0;padding-right:4px}
.editor-properties .property-field{gap:3px;margin:0 0 3px}
.composition-warning{grid-row:3;position:relative;z-index:1;align-self:end;min-height:20px;padding-top:3px;border-top:1px solid var(--ui-line);line-height:14px;background:#1f2125}
.alert-settings-details{margin-top:4px;border-top:1px solid var(--ui-line)}
.alert-settings-details>summary{min-height:32px;display:flex;align-items:center;cursor:pointer;list-style:none;color:var(--ui-muted);font-size:12px}
.alert-settings-details>summary::-webkit-details-marker{display:none}
.alert-settings-details[open]>summary{margin-bottom:6px;color:var(--ui-fg)}
.property-group-title{margin:8px 0 4px;padding:0;border:0;font-size:12px;font-weight:400;letter-spacing:0;text-transform:none;color:var(--ui-muted)}
.property-value-grid{grid-template-columns:repeat(4,minmax(0,1fr))}
.property-secondary-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
.property-secondary-grid label:last-child:nth-child(3){grid-column:1/-1}
.property-animation-grid{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:6px}
.property-animation-group{display:grid;grid-template-columns:minmax(0,1fr);gap:2px 8px;min-width:0}
.property-animation-group h4{grid-column:1/-1;margin:0;color:var(--ui-muted);font-size:12px;font-weight:400}
.property-animation-group .property-field{gap:2px;margin:0;min-width:0}
.property-animation-group .property-field input,.property-animation-group .property-field select{padding-inline:8px;font-size:12px}
.property-field.has-unit{position:relative}
.property-field.has-unit::after{content:attr(data-unit);position:absolute;right:8px;bottom:9px;color:var(--ui-muted);font:10px "Commit Mono",monospace;pointer-events:none}
.property-field.has-unit input{padding-right:30px}
.property-animation-direction{grid-column:1/-1}
.timeline-panel{grid-template-rows:24px minmax(0,1fr);padding:8px 20px;gap:4px}
.timeline-list{position:relative;display:grid;grid-template-columns:160px minmax(0,1fr);grid-auto-rows:22px;align-content:start;gap:0;min-height:0;height:132px;overflow:auto;scrollbar-gutter:stable;overscroll-behavior:contain}
.timeline-label-column,.timeline-track-column{display:grid;grid-auto-rows:22px;align-content:start;gap:0;min-width:0}
.timeline-track-column{position:relative}
.timeline-markers{position:absolute;inset:0;height:auto;pointer-events:none;z-index:4}
.timeline-playhead{top:0;bottom:0;pointer-events:auto}
.timeline-row-label,.timeline-track{height:18px;align-self:center}
.timeline-row-label{min-width:0;padding-right:8px;overflow:hidden;text-overflow:ellipsis}
.timeline-track{width:100%;min-width:0}
.timeline-bar{min-width:8px}
.timeline-visible{position:absolute;inset:0 auto 0 0;width:100%;border-radius:3px;background:#3b3f46;pointer-events:none}
.timeline-enter{z-index:1;background:#6b5426}
.timeline-exit{z-index:2;background:#4a3d22}
.timeline-enter .timeline-end-handle,.timeline-exit .timeline-end-handle{width:6px}
.timeline-tts{position:absolute;top:0;height:100%;min-width:0;border:0;border-radius:3px;background:#2f5a42;pointer-events:none}
.timeline-track.is-selected{outline:1px solid var(--ui-accent)}
.timeline-row.is-selected>span{color:var(--ui-fg)}
.editor-workspace .timeline-head h3{font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:var(--ui-muted)}
.alert-preview-canvas .aw-speaking,.aside-preview-canvas .aw-speaking{display:flex;align-items:center;justify-content:space-between;gap:3px}
.alert-preview-canvas .aw-speaking i,.aside-preview-canvas .aw-speaking i{width:12%;height:55%;border-radius:2px}
.canvas-stage .aw-speaking{display:flex;align-items:center;justify-content:space-between;gap:6px}
.canvas-stage .aw-speaking i{width:12%;height:55%;border-radius:3px}
.canvas-stage .aw-speaking i:nth-child(2){height:100%}
.canvas-stage .aw-speaking i:nth-child(3){height:66%}
.canvas-stage .aw-speaking i:nth-child(4){height:85%}
@media(max-height:899px){
  .layer-row{height:36px;min-height:36px;padding:2px 4px}
  .layer-row .layer-select{display:block;min-height:0;height:auto;white-space:nowrap}
  .layer-row .layer-select::after{display:inline;color:var(--ui-muted);font-size:11px}
  .layer-row>[data-layer-action=visibility],.layer-row>[data-layer-action=lock]{min-height:22px}
}
@media(max-width:1279px){
  body[data-editor-open=true] .global-header{display:none}
  body[data-editor-open=true] .workspace{height:calc(100dvh - 52px - 68px);min-height:0;display:block}
  body[data-editor-open=true] .workspace-main{height:100%;padding:0;overflow:hidden}
  body[data-editor-open=true] .editor-workspace{height:100%;grid-template-rows:48px minmax(0,1fr) 132px;min-height:0}
  body[data-editor-open=true] .editor-layout{grid-template-columns:192px minmax(0,1fr) 264px;grid-template-rows:minmax(0,1fr);height:100%;min-height:0}
  body[data-editor-open=true] .editor-layout>.editor-column:first-child{grid-column:1;grid-row:1}
  body[data-editor-open=true] .editor-layout>.canvas-column{grid-column:2;grid-row:1}
  body[data-editor-open=true] .editor-properties{grid-column:3;grid-row:1;height:auto;min-height:0}
  body[data-editor-open=true] .canvas-hint{display:block;font-size:12px}
  body[data-editor-open=true] .canvas-column{grid-template-rows:40px minmax(0,1fr) 24px}
  body[data-editor-open=true] .timeline-panel{height:auto;max-height:none}
  body[data-editor-open=true] .timeline-list{height:88px}
  body[data-editor-open=true] .canvas-stage-area{padding:12px}
  body[data-editor-open=true] .editor-toolbar{flex-wrap:nowrap;overflow-x:auto;scrollbar-width:thin}
  body[data-editor-open=true] .editor-toolbar .spacer{display:block}
  body[data-editor-open=true] .editor-toolbar .preview-type{flex:0 0 auto}
  body[data-editor-open=true] .editor-toolbar .alert-name-field{flex-basis:160px;width:160px}
}
@media(max-width:899px){
  body[data-editor-open=true] .workspace{height:calc(100dvh - 52px - 68px);min-height:0}
  body[data-editor-open=true] .workspace-main{height:100%;overflow:hidden}
  body[data-editor-open=true] .editor-workspace{grid-template-rows:48px minmax(0,1fr) 132px;overflow:hidden}
  body[data-editor-open=true] .editor-toolbar{height:48px;min-height:48px;padding:6px 8px;flex-wrap:nowrap;overflow-x:auto;scrollbar-width:thin}
  body[data-editor-open=true] .editor-toolbar>button{flex:0 0 auto;white-space:nowrap}
  body[data-editor-open=true] .editor-toolbar .back-button{font-size:12px;padding-inline:8px}
  body[data-editor-open=true] .editor-toolbar .alert-name-field{flex-basis:120px;width:120px}
  body[data-editor-open=true] .editor-toolbar .preview-type,body[data-editor-open=true] .editor-toolbar .segmented{display:flex;flex:0 0 auto}
  body[data-editor-open=true] .editor-toolbar .spacer{display:none}
  body[data-editor-open=true] .editor-layout{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(216px,2fr) minmax(74px,.8fr) minmax(110px,1fr);height:100%}
  body[data-editor-open=true] .editor-column{padding:8px 6px}
  body[data-editor-open=true] .layer-row{grid-template-columns:16px 14px minmax(0,1fr) 20px 20px;gap:3px}
  body[data-editor-open=true] .layer-row>[data-layer-action=visibility],body[data-editor-open=true] .layer-row>[data-layer-action=lock]{width:20px;height:22px;min-height:22px}
  body[data-editor-open=true] .editor-layout>.canvas-column{grid-column:1;grid-row:1}
  body[data-editor-open=true] .editor-layout>.editor-column:first-child{grid-column:1;grid-row:2;padding:8px 4px}
  body[data-editor-open=true] .editor-layout>.editor-properties{grid-column:1;grid-row:3;height:auto;min-height:0}
  body[data-editor-open=true] .editor-layout>.editor-column:first-child .editor-column-scroll{max-height:none}
  body[data-editor-open=true] .canvas-column{grid-template-rows:40px minmax(0,1fr) 20px;overflow:visible}
  body[data-editor-open=true] .canvas-hint{display:block;padding-inline:8px;font-size:10px}
  body[data-editor-open=true] .canvas-tools{padding-inline:8px}
  body[data-editor-open=true] .canvas-stage-area{padding:8px}
  body[data-editor-open=true] .timeline-panel{padding:8px 10px;grid-template-rows:24px minmax(0,1fr)}
  body[data-editor-open=true] .timeline-list{grid-template-columns:104px minmax(0,1fr)}
  body[data-editor-open=true] .timeline-markers{left:104px}
  body[data-editor-open=true] .timeline-row-label{font-size:11px}
}
@media(max-width:480px){
  body[data-editor-open=true] .editor-workspace{grid-template-rows:80px minmax(0,1fr) 116px}
  body[data-editor-open=true] .editor-layout{grid-template-rows:minmax(216px,2fr) minmax(74px,.8fr) minmax(132px,1fr)}
  body[data-editor-open=true] .editor-toolbar{display:grid;grid-template-columns:repeat(12,minmax(0,1fr));grid-template-rows:32px 32px;gap:4px;height:80px;min-height:80px;padding:4px 8px;overflow:hidden}
  body[data-editor-open=true] .editor-toolbar .back-button{grid-row:1;grid-column:1/span 3}
  body[data-editor-open=true] .editor-toolbar .alert-name-field{grid-row:1;grid-column:4/span 5;flex:none;width:auto;min-width:0}
  body[data-editor-open=true] .editor-toolbar [data-editor-undo]{grid-row:1;grid-column:9/span 2}
  body[data-editor-open=true] .editor-toolbar [data-editor-redo]{grid-row:1;grid-column:11/span 2}
  body[data-editor-open=true] .editor-toolbar .preview-type{grid-row:2;grid-column:1/span 5;min-width:0}
  body[data-editor-open=true] .editor-toolbar .preview-type-select{width:84px}
  body[data-editor-open=true] .editor-toolbar .segmented{grid-row:2;grid-column:6/span 4;min-width:0}
  body[data-editor-open=true] .editor-toolbar .segmented button{padding-inline:5px;font-size:11px}
  body[data-editor-open=true] .editor-toolbar [data-editor-test-send]{grid-row:2;grid-column:10/span 3;padding-inline:4px;font-size:11px}
  body[data-editor-open=true] .timeline-list{height:72px}
}
@media(max-height:780px){
  .editor-properties .property-field{gap:1px;margin-bottom:1px}
  .editor-properties .property-group-title{margin:4px 0 2px}
  .property-animation-group{gap:1px}
  .property-animation-group .property-field{gap:1px}
}
@media(min-width:900px) and (max-width:1399px){
  .alert-tiles{grid-template-columns:repeat(3,minmax(0,1fr))}
}
@media(max-width:899px){
  .alert-tiles{grid-template-columns:repeat(3,minmax(0,1fr));max-height:none;overflow:visible}
  .alert-overview .box-settings{grid-template-columns:auto auto minmax(0,1fr);gap:8px}
  .alert-overview .box-settings [data-custom-size],.alert-overview .box-settings .box-url{grid-column:1/-1}
  .alert-overview .box-settings .box-copy-field{flex-wrap:nowrap}
  .alert-overview .box-settings .box-copy-field button{width:auto;flex:0 0 auto}
  .alert-overview .box-settings>[data-copy-size]{width:max-content}
}
@media(max-width:600px){
  .alert-tiles{grid-template-columns:minmax(0,1fr);max-height:none}
  .alert-overview .box-settings{grid-template-columns:minmax(0,1fr)}
  .alert-overview .box-settings [data-custom-size],.alert-overview .box-settings .box-url{grid-column:1}
  .alert-overview .box-settings>[data-copy-size]{width:max-content}
}
@media(max-width:600px) and (max-height:680px){
  body[data-editor-open=true] .editor-layout{overflow-x:hidden;overflow-y:auto;overscroll-behavior:contain;align-content:start}
}
/* Round 3 finish: match the canvas spacing, card treatment, and responsive shell. */
@media(min-width:1280px){
  .app-shell{display:grid;grid-template-columns:200px minmax(0,1fr);grid-template-rows:64px minmax(0,1fr)}
  .workspace{display:contents}
  .global-header{grid-column:1/-1;grid-row:1;z-index:4;background:var(--ui-bg)}
  .side-nav{grid-column:1;grid-row:2;height:calc(100dvh - 64px);top:64px;padding:20px 12px}
  .workspace-main{grid-column:2;grid-row:2}
  body[data-editor-open=true] .app-shell{height:calc(100dvh - 68px);min-height:0}
}
@media(max-width:1279px){
  .app-shell{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:64px 52px minmax(0,1fr)}
  .workspace{display:contents}
  .global-header{grid-column:1;grid-row:1}
  .side-nav{grid-column:1;grid-row:2;position:sticky;top:0}
  .workspace-main{grid-column:1;grid-row:3}
  body[data-editor-open=true] .app-shell{height:calc(100dvh - 68px);min-height:0;grid-template-rows:52px minmax(0,1fr)}
  body[data-editor-open=true] .global-header{display:none}
  body[data-editor-open=true] .side-nav{grid-row:1;position:static}
  body[data-editor-open=true] .workspace-main{grid-row:2}
}
.section-aside{align-self:start}
.section-aside .aside-content{display:grid;gap:16px}
.aside-card{display:grid;gap:12px;align-content:start}
.aside-card h2{margin:0 0 4px}
.aside-fields{gap:10px}
.rule-test-actions{display:flex;align-items:center;gap:8px;margin-top:4px}
.rule-check-hint{box-sizing:border-box;height:36px;min-height:36px;display:flex;align-items:center;overflow:hidden;color:var(--ui-muted);font-size:12px;line-height:16px}
.rule-test-actions>[data-rule-check]{height:44px;min-height:44px}
.rule-test-actions>[data-rule-test-send]{flex:1;height:44px;min-height:44px}
.aside-card[data-generic-test]{gap:12px}
.aside-card[data-generic-test]>[data-test-send]{height:44px;min-height:44px}
.status-chip[data-state=muted]{color:var(--ui-muted);border-color:var(--ui-line)}
.overview-head>.btn-primary{height:32px;min-height:32px;padding:0 12px;font-size:13px;font-weight:500}
.savebar [data-page-save],.savebar [data-page-discard]{font-weight:500}
.savebar [data-page-save],.savebar [data-page-discard]{height:44px;min-height:44px}
.canvas-hint{font-size:12px}
.canvas-tools [data-canvas-dimensions]{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.event-tabs{flex-wrap:wrap;overflow:visible}
.event-tabs button{flex:0 1 auto}
.rule-layout{gap:16px}
.rule-editor-head{margin-bottom:16px}
.rule-editor-head [data-rule-revision]{font-size:12px;color:var(--ui-muted)}
.fallback-row{grid-template-columns:32px 44px minmax(0,1fr)}
.fallback-row>.rule-edit:first-child,.fallback-row>.rule-toggle{display:none}
.fallback-row::before{content:"";grid-column:1}
.fallback-row .rule-info{grid-column:3}
.fallback-row .rule-tags{grid-column:2;justify-content:flex-start}
.fallback-lock{height:auto;min-height:0;padding:0;border:0;background:transparent;font-size:12px;color:var(--ui-muted)}
.rule-section>[data-add-always],.rule-section>[data-add-choice]{justify-self:start;align-self:start;padding-inline:0;text-align:left}
.action-list,.choice-list{display:grid;gap:8px}
.action-list .action-chip{justify-content:flex-start;padding:0;background:transparent}
.weight-status[data-empty=true]{color:var(--ui-muted);font:13px/1.4 "Schibsted Grotesk",Arial,sans-serif}
.weight-status[data-empty=true] [data-balance-weights]{display:none}
.member-toolbar{align-items:end}
.member-toolbar [data-member-page]{align-self:end;padding-bottom:8px}
.member-table-scroll{max-height:320px;overflow:auto;overscroll-behavior:contain}
.member-table{width:100%;border-collapse:collapse;text-align:left}
.member-table th{padding:0 8px 6px;border-bottom:1px solid var(--ui-line);color:var(--ui-muted);font-size:11px;font-weight:500;text-align:left}
.member-table th:last-child{text-align:right}
.member-table tr.member-row{display:table-row;min-height:0}
.member-table .member-row td{padding:6px 8px;border-top:1px solid var(--ui-line);vertical-align:middle}
.member-table .member-row td:last-child{text-align:right}
.member-empty{padding:8px!important;color:var(--ui-muted);font-size:13px;font-weight:400}
.member-table-scroll:has(.member-empty){border:0}
.member-row,.list-row{min-height:36px}
.list-layout>.card .section-state:empty,.manager-card .section-state:empty,.media-content .section-state:empty,.voice-content .section-state:empty{display:none}
.list-layout>.card:first-child [data-list-items]:empty{display:none}
.list-layout>.card:first-child [data-list-items]{max-height:none;overflow:visible}
.list-layout>.card:nth-child(2) [data-member-items]{max-height:none;overflow:visible}
.term-chips{display:flex;gap:6px;flex-wrap:wrap;min-height:28px;padding:4px 0}
.term-chip{display:inline-flex;align-items:center;gap:6px;min-height:24px;padding:0 4px 0 9px;border:1px solid var(--ui-line);border-radius:999px;background:var(--ui-surface-2);color:var(--ui-fg);font-size:12px}
.term-chip-remove{width:20px;height:20px;min-height:20px;padding:0;border:0;background:transparent;color:var(--ui-muted);line-height:1}
.term-chip-remove:hover{color:var(--ui-danger)!important}
.term-entry-row{display:flex;gap:8px;align-items:end}
.term-entry-row input{flex:1}
.media-content,.voice-content{display:grid;align-content:start;gap:12px}
.media-content .upload-drop{margin-bottom:0}
.upload-select-button{display:inline-flex;align-items:center;justify-content:center;padding:0 12px;border:1px solid var(--ui-line);border-radius:4px;background:var(--ui-surface-2);color:var(--ui-fg);font-size:13px;font-weight:400}
.upload-progress-slot{height:0;margin:0}
.upload-progress-slot:has(progress:not([hidden])){height:8px;margin:0}
.media-grid{align-content:start}
.media-grid:not(:empty){margin-top:0}
.media-empty{margin:0;color:var(--ui-muted);font-size:13px}
.media-preview{background-color:rgb(32 34 39);background-image:linear-gradient(45deg,rgb(41 44 49) 25%,transparent 25%,transparent 75%,rgb(41 44 49) 75%),linear-gradient(45deg,rgb(41 44 49) 25%,transparent 25%,transparent 75%,rgb(41 44 49) 75%);background-size:16px 16px;background-position:0 0,8px 8px}
.media-audio-preview{position:relative;display:flex;align-items:center;justify-content:center;overflow:hidden;color:#a6a39b}
.media-audio-wave{display:flex;align-items:center;justify-content:center;width:72px;height:72px;color:#c7c4bc;opacity:.9}
.media-audio-wave svg{width:64px;height:64px;fill:none;stroke:currentColor;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round}
.media-audio-play{position:absolute;z-index:1;left:50%;top:50%;transform:translate(-50%,-50%);display:flex;align-items:center;justify-content:center;width:32px;height:32px;min-height:32px;padding:0;border:1px solid #6c7078;border-radius:50%;background:#17181bee;color:var(--ui-fg)}
.media-audio-play svg{width:14px;height:14px;fill:currentColor}
.media-audio-play[aria-pressed=true]{color:var(--ui-accent)}
.media-card-name{width:calc(100% - 40px);padding-inline:0;border-color:transparent;background:transparent}
.media-card-name:focus{padding-inline:10px}
.voice-content>.toolbar{margin:4px 0 0}
.voice-content>.muted{margin:0;font-size:12px}
.topfi-switch{grid-template-columns:36px auto minmax(0,1fr)}
.topfi-switch small{grid-column:3;grid-row:1;margin-left:12px}
.topfi-switch+.grid{margin-top:12px}
.connection-links .status-line{min-height:32px;align-items:center}
.connection-links p{padding:0;border:0}
.manager-card [data-manager-list]{max-height:320px;overflow:auto}
.manager-card .member-row{min-height:32px;gap:8px;padding:0}
.manager-card .member-row+.member-row{border-top:1px solid var(--ui-line)}
@media(max-width:1279px){
  .section-aside details[open] .aside-content{height:216px;max-height:216px;grid-template-columns:repeat(3,minmax(0,1fr));overflow:hidden;gap:12px}
  .section-aside .aside-card{min-width:0;min-height:0;padding:10px;overflow:auto}
  .section-aside .aside-card h2{font-size:14px}
  .global-header{position:sticky;top:0;z-index:6}
  .side-nav{top:64px;z-index:5}
  .section-layout[data-active-panel=rules] .section-aside{position:fixed;top:auto;left:16px;right:16px;bottom:68px;height:234px;z-index:12;padding:8px;background:var(--ui-bg);border:1px solid var(--ui-line);border-radius:8px}
  .section-layout[data-active-panel=rules] .section-aside summary{display:none}
  .workspace-main:has(.section-layout[data-active-panel=rules]){padding-bottom:280px}
}
@media(max-width:899px){
  .section-aside details[open] .aside-content{height:216px;max-height:216px;grid-template-columns:repeat(3,minmax(0,1fr));overflow:hidden;gap:8px}
  .section-aside .aside-card{padding:8px;gap:8px}
  .section-aside .aside-preview{min-width:0}
  .section-aside .aside-caption{font-size:11px}
  body[data-editor-open=true] .canvas-stage-area{align-content:start;padding:8px}
  body[data-editor-open=true] .canvas-tools{gap:6px}
  body[data-editor-open=true] .canvas-tools label{flex:none}
  body[data-editor-open=true] .property-value-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 8px}
  body[data-editor-open=true] .side-nav{top:0}
  .topfi-switch{grid-template-columns:36px auto minmax(0,1fr)}
  .topfi-switch small{grid-column:3;grid-row:1;margin-left:8px}
  .topfi-fields{grid-template-columns:repeat(3,minmax(120px,180px));justify-content:start}
  .alert-overview .box-settings{grid-template-columns:auto auto minmax(0,1fr)}
  .alert-overview .box-settings>[data-copy-size]{width:max-content}
  .alert-overview .box-settings .box-copy-field button{width:max-content;flex:0 0 auto}
}
/* Round 4: repair the first-glance editor, rules, and Event-Log defects. */
@media(min-width:1280px){
  body[data-editor-open=true] .editor-layout{grid-template-columns:240px minmax(0,1fr) 296px}
}
@media(min-width:1280px) and (max-width:1399px){
  body[data-editor-open=true] .workspace-main{padding:0}
  body[data-editor-open=true] .editor-layout{grid-template-columns:240px minmax(0,1fr) 264px}
  body[data-editor-open=true] .canvas-stage-area{padding:12px}
  body[data-editor-open=true] .property-value-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
}
@media(min-width:900px) and (max-width:1279px){
  body[data-editor-open=true] .editor-layout{grid-template-columns:216px minmax(0,1fr) 264px}
}
body[data-editor-open=true] .layer-row{grid-template-columns:22px 16px minmax(0,1fr) 24px 24px;column-gap:6px;padding-inline:8px}
body[data-editor-open=true] .layer-row .layer-select{min-width:0;white-space:normal;overflow:hidden}
body[data-editor-open=true] .layer-row .layer-select::after{display:block;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
@media(max-height:899px){body[data-editor-open=true] .layer-row .layer-select::after{display:none}}
body[data-editor-open=true] .editor-properties{padding-top:12px}
body[data-editor-open=true] .editor-properties-head{grid-row:1;align-self:start}
body[data-editor-open=true] .editor-properties .editor-column-scroll{mask-image:linear-gradient(to bottom,#000 calc(100% - 16px),transparent)}
body[data-editor-open=true] .editor-properties input[type=number]{appearance:textfield;padding-inline:6px}
body[data-editor-open=true] .editor-properties input[type=number]::-webkit-inner-spin-button,
body[data-editor-open=true] .editor-properties input[type=number]::-webkit-outer-spin-button{-webkit-appearance:none;margin:0}
body[data-editor-open=true] .property-animation-grid{align-items:start;grid-template-columns:minmax(0,1fr) minmax(0,1fr);column-gap:12px;row-gap:8px}
body[data-editor-open=true] .property-animation-group{align-content:start;align-self:start;grid-auto-rows:max-content;gap:2px}
body[data-editor-open=true] .property-animation-group .property-field input,
body[data-editor-open=true] .property-animation-group .property-field select{height:32px;min-height:32px;padding-inline:6px}
@media(max-width:1279px){
  body[data-editor-open=true] .property-value-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:4px 8px}
  body[data-editor-open=true] .editor-properties .editor-column-scroll{padding-top:12px}
}
.timeline-head .icon-toggle{width:32px;height:32px;min-height:32px;padding:0;display:inline-flex;align-items:center;justify-content:center}
.timeline-head .icon-toggle svg{display:block;width:16px;height:16px;fill:none;stroke:currentColor;stroke-width:1.5;stroke-linecap:round;stroke-linejoin:round}
.fallback-row{grid-template-columns:24px 44px minmax(0,1fr) auto;column-gap:12px;align-items:center;min-height:56px;padding:10px 16px}
.fallback-row::before{grid-column:1;grid-row:1}
.fallback-row .rule-info{grid-column:3;grid-row:1;min-width:0}
.fallback-row .rule-tags{grid-column:2;grid-row:1;justify-content:center;align-self:center}
@media(max-width:1279px){
  .section-layout{grid-template-columns:minmax(0,1fr);gap:16px}
  .section-layout[data-active-panel=rules] .section-aside{position:static;inset:auto;z-index:auto;width:auto;height:auto;margin:0;padding:0;background:transparent;border:0;border-radius:0}
  .section-layout[data-active-panel=rules] .section-aside summary{display:flex;align-items:center;min-height:36px;padding:8px 12px;background:var(--ui-surface);border:1px solid var(--ui-line);border-radius:4px;cursor:pointer}
  .section-aside details[open] .aside-content{height:auto;max-height:none;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));overflow:visible;gap:12px;margin-top:8px}
  .section-aside .aside-card{min-width:0;min-height:0;overflow:visible}
  .workspace-main:has(.section-layout[data-active-panel=rules]){padding-bottom:96px}
}
.event-log-filters{position:relative;z-index:2;grid-template-columns:repeat(5,minmax(0,1fr)) auto;gap:10px;align-items:end;padding:12px}
.event-log-period{position:relative;min-width:0}
.event-log-period>label{display:grid}
.event-log-period select{width:100%}
.event-log-custom-range{position:absolute;top:100%;left:0;z-index:6;min-width:260px}
.event-log-custom-range summary{display:none}
.event-log-custom-range[open]{padding:10px;background:var(--ui-surface-2);border:1px solid var(--ui-line);border-radius:6px;box-shadow:0 8px 20px #0008}
.event-log-custom-fields{display:grid;grid-template-columns:1fr;gap:8px}
.event-log-filters .event-log-toolbar{grid-column:auto;align-self:end;margin:0}
.event-log-filters [data-log-reset]{height:32px;min-height:32px;padding:0 8px;font-size:12px}
.event-log-layout{grid-template-columns:minmax(0,1.2fr) minmax(320px,.8fr)}
.event-log-table{width:100%;min-width:0;table-layout:fixed}
.event-log-table th,.event-log-table td{overflow:hidden;text-overflow:ellipsis}
.event-log-table th{white-space:nowrap}
.event-log-table th:nth-child(1),.event-log-table td:nth-child(1){width:14%}
.event-log-table th:nth-child(2),.event-log-table td:nth-child(2){width:18%}
.event-log-table th:nth-child(4),.event-log-table td:nth-child(4){width:16%}
.event-log-table th:nth-child(5),.event-log-table td:nth-child(5){width:23%}
.event-log-table .status-chip{display:inline-block;box-sizing:border-box;max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;vertical-align:top}
.event-log-table .event-log-time{white-space:nowrap;overflow-wrap:normal}
.event-log-table .event-log-time .event-log-row{white-space:nowrap}
.event-log-table tr:has(.event-log-row[aria-pressed=true]) td{background:color-mix(in srgb,var(--ui-accent) 8%,transparent)}
.event-log-table tr:has(.event-log-row[aria-pressed=true]) td:first-child{box-shadow:inset 2px 0 var(--ui-accent)}
.event-log-row[aria-pressed=true]{background:transparent}
.event-log-column .card-head{flex-direction:row;align-items:center;flex-wrap:nowrap;gap:8px}
.event-log-column .card-head h2{min-width:0;white-space:nowrap}
.event-log-column .card-head .event-log-toolbar{flex-wrap:nowrap;white-space:nowrap}
.event-log-close{width:32px;min-width:32px;height:32px;min-height:32px;padding:0;font-size:22px;line-height:1}
@media(min-width:900px) and (max-width:1099px){
  .event-log-layout{grid-template-columns:minmax(0,1fr) 360px}
  .event-log-column{padding:12px}
}
@media(max-width:899px){
  .event-log-filters{grid-template-columns:repeat(5,minmax(0,1fr)) auto;gap:8px;padding:10px}
  .event-log-layout{display:block;position:relative;height:min(480px,calc(100dvh - 520px));min-height:300px}
  .event-log-layout>.event-log-column:first-child{position:relative;width:100%;height:100%;display:flex}
  .event-log-layout>.event-log-column:last-child{position:fixed;inset:116px 0 0;width:auto;height:auto;z-index:25;display:none;background:var(--ui-surface)}
  .event-log-layout>.event-log-column:last-child[data-open=true]{display:flex}
  .event-log-column .card-head{flex-direction:row;align-items:center;flex-wrap:nowrap}
  .event-log-column .card-head h2{white-space:normal}
}
@media(max-width:599px){
  .event-log-filters{grid-template-columns:repeat(2,minmax(0,1fr))}
  .event-log-period,.event-log-filters>label:nth-of-type(5){grid-column:span 1}
  .event-log-filters .event-log-toolbar{grid-column:1/-1}
}
.savebar[data-readonly=true] [data-page-discard],.savebar[data-readonly=true] [data-page-save]{display:none}
/* Round 4 finish: align the detail, overview, and settings refinements with the canvas. */
.event-log-scroll{scrollbar-gutter:auto}
.event-log-detail section article{display:grid;gap:6px}
.event-log-detail section article h4{margin:2px 0 0;color:var(--ui-fg);font-size:12px;font-weight:600}
.event-log-detail dl dt,.event-log-detail dl dd{min-width:0}
.event-log-detail .event-message-id{display:flex;align-items:center;gap:8px;white-space:nowrap}
.event-log-detail .event-message-id code{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:11px}
.event-copy-id{flex:0 0 auto;min-height:26px;height:26px;padding:0 7px;font-size:11px}
.event-json{min-width:0}
.event-json summary{min-height:28px;display:flex;align-items:center;cursor:pointer;color:var(--ui-muted);font-size:12px}
.event-json pre{max-height:160px;overflow:auto}
.event-log-detail .replay-note{margin:4px 0 0;font-size:12px}
.event-tabs{flex-wrap:nowrap;align-content:flex-start;row-gap:0;column-gap:4px;max-height:none;overflow-x:auto;overflow-y:hidden;scrollbar-width:thin;scrollbar-color:var(--ui-line) transparent}
.event-tabs button{flex:0 0 auto;height:32px;min-height:32px;padding:6px 10px;font-size:13px}
.rule-fields{grid-template-columns:minmax(0,2fr) minmax(0,1fr) minmax(0,1fr)}
.rule-section h3{margin:20px 0 8px}
.rule-section{gap:8px}
.fallback-row .rule-tags .chip{justify-self:center}
.box-settings{grid-template-columns:minmax(140px,1fr) minmax(170px,1.15fr) auto minmax(220px,1.65fr);align-items:end}
.box-settings .box-obs-size{align-content:end}
.box-settings .box-obs-size [data-obs-size]{white-space:nowrap}
.box-settings .box-url{grid-column:auto;display:grid;gap:6px;white-space:nowrap}
.box-settings .box-copy-field{min-width:0}
.box-settings .box-obs-size>span:first-child,.box-settings .box-url>span:first-child{color:var(--ui-muted);font-size:12px}
.alert-tile-heading{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:10px 12px 0}
.alert-tile-heading .alert-tile-name{min-width:0;margin:0;padding:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.alert-tile-heading .alert-tile-actions{flex:0 0 auto}
.alert-tile-body{padding:0 12px 12px}
.alert-used-by{min-height:20px;margin:4px 0 0}
.topfi-switch{grid-template-columns:36px minmax(0,1fr);gap:8px;margin-left:0}
.topfi-switch small{grid-column:2;grid-row:auto;margin:0;color:var(--ui-muted);font-size:12px}
.panel[data-panel=topfi] .card>p.muted{margin:12px 0 0;color:var(--ui-muted);font-size:13px}
.block-term-group{margin-top:16px;padding-top:16px;border-top:1px solid var(--ui-line)}
.block-term-group>label{gap:8px}
.term-chips:empty{min-height:0;padding:0}
.member-add-row{margin-bottom:0}
.member-empty{padding:8px!important;color:var(--ui-muted);font-size:13px;font-weight:400}
.selection-label{transform:translateY(calc(-100% - 2px))}
.section-aside{top:24px}
@media(min-width:1280px){
  body[data-editor-open=true] .layer-row{grid-template-columns:22px 16px minmax(100px,1fr) 22px 22px;column-gap:4px;padding-inline:4px}
  body[data-editor-open=true] .layer-row>[data-layer-action=visibility],
  body[data-editor-open=true] .layer-row>[data-layer-action=lock]{width:22px;height:22px;min-height:22px}
}
@media(min-width:900px) and (max-width:1279px){
  body[data-editor-open=true] .layer-row{grid-template-columns:22px 16px minmax(78px,1fr) 22px 22px;column-gap:4px;padding-inline:4px}
  body[data-editor-open=true] .layer-row>[data-layer-action=visibility],
  body[data-editor-open=true] .layer-row>[data-layer-action=lock]{width:22px;height:22px;min-height:22px}
}
@media(max-width:899px){
  body[data-editor-open=true] .canvas-stage-area{place-content:center;padding:8px}
  body[data-editor-open=true] .layer-row{grid-template-columns:14px 12px minmax(65px,1fr) 18px 18px;column-gap:3px;padding-inline:3px}
  body[data-editor-open=true] .layer-type-icon{width:12px;height:14px;font-size:10px}
  body[data-editor-open=true] .layer-row>[data-layer-action=visibility],
  body[data-editor-open=true] .layer-row>[data-layer-action=lock]{width:18px;height:20px;min-height:20px}
}
@media(max-width:599px){
  .event-tabs{max-height:none}
  .box-settings{grid-template-columns:repeat(2,minmax(0,1fr))}
  .box-settings .box-url{grid-column:1/-1}
}
}`;

const CHANNELS_CSS = `
.channel-picker-shell{min-height:100dvh;max-width:1120px;margin:0 auto}
.channel-picker-main{width:100%;max-width:920px;margin:0 auto;padding:32px 28px 72px}
.channel-picker-main>header{margin-bottom:24px}
.channel-picker-main .panel-intro{margin-top:8px;max-width:620px}
.channel-list{display:grid;gap:12px}
.channel-card{min-width:0;padding:16px}
.channel-card-row{min-width:0;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:16px;align-items:center}
.channel-info{min-width:0}
.channel-name{margin:0;overflow-wrap:anywhere}
.channel-login{margin:3px 0 12px;color:var(--ui-muted);font:12px "Commit Mono",ui-monospace,monospace;overflow-wrap:anywhere}
.channel-meta{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.channel-action{display:inline-flex;min-height:44px;align-items:center;justify-content:center;padding:0 16px;border:1px solid var(--ui-accent);border-radius:4px;background:var(--ui-accent);color:var(--ui-accent-ink);font-size:13px;font-weight:700;white-space:nowrap}
.channel-action:hover{filter:brightness(1.08)}
.channel-note{margin:12px 0 0;color:var(--ui-muted);font-size:13px}
.channel-empty{min-height:152px;display:grid;align-content:center;gap:8px;padding:20px}
.channel-empty h2{font-size:16px}
.channel-empty p{margin:0;color:var(--ui-muted);font-size:13px}
@media(max-width:520px){
  .channel-picker-main{padding:24px 16px 56px}
  .channel-card-row{grid-template-columns:minmax(0,1fr);gap:14px}
  .channel-actions{display:grid}
  .channel-action{width:100%}
}
`;

export function renderChannelsPage(channels: DirectoryChannelRow[], currentUserId: string,
  nonce = createSettingsNonce()): string {
  const roles: Record<DirectoryChannelRow["role"], string> = {
    owner: "Besitzer", manager: "Manager", admin: "Super-Admin"
  };
  const channelCards = channels.map((channel) => {
    const channelId = encodeURIComponent(channel.channelId);
    const displayName = escapeHtml(channel.displayName || channel.login);
    const login = escapeHtml(channel.login);
    const role = roles[channel.role];
    const statusLabel = channel.status === "active" ? "Aktiv" :
      channel.status === "invited" ? "Noch nicht autorisiert" : "Gesperrt";
    const state = channel.status === "active" ? "ok" : channel.status === "invited" ? "warning" : "error";
    const action = channel.status === "active"
      ? `<a class="channel-action" href="/settings/${channelId}">Einstellungen öffnen</a>`
      : channel.status === "invited" && currentUserId === channel.channelId
        ? `<a class="channel-action" href="/auth/authorize?c=${channelId}">Autorisieren</a>`
        : "";
    const note = channel.status === "invited" && currentUserId !== channel.channelId
      ? `<p class="channel-note">Der Besitzer muss diesen Kanal bei Twitch autorisieren.</p>`
      : channel.status === "suspended" ? `<p class="channel-note">Dieser Kanal ist gesperrt.</p>` : "";
    return `<article class="card channel-card"><div class="channel-card-row"><div class="channel-info"><h2 class="channel-name">${displayName}</h2><p class="channel-login">@${login}</p><div class="channel-meta"><span class="chip">${role}</span><span class="status-chip" data-state="${state}">${statusLabel}</span></div>${note}</div>${action ? `<div class="channel-actions">${action}</div>` : ""}</div></article>`;
  }).join("");
  const list = channels.length > 0
    ? `<div class="channel-list" aria-label="Deine Kanäle">${channelCards}</div>`
    : `<section class="card channel-empty"><h2>Noch keine Kanäle</h2><p>Für dein Twitch-Konto sind noch keine Kanäle eingerichtet.</p></section>`;
  const styles = SETTINGS_CSS.replace(/font-display:swap/gu, "font-display:optional");
  const markup = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Kanäle · Alertwerk</title><style>${styles}${CHANNELS_CSS}</style></head><body>
<div class="channel-picker-shell"><header class="global-header"><div class="global-brand"><strong>Alertwerk</strong><span>Kanalauswahl</span></div><div class="global-status"><button type="button" class="btn-small logout-link" data-logout>Abmelden</button></div></header>
<main class="channel-picker-main"><header><h1>Deine Kanäle</h1><p class="panel-intro">Wähle einen Kanal, um die Alertwerk-Einstellungen zu öffnen.</p></header>${list}</main></div>
<div class="toast-region" data-channel-toast role="status" aria-live="polite" hidden></div>
<script>(()=>{const button=document.querySelector('[data-logout]');const toast=document.querySelector('[data-channel-toast]');button?.addEventListener('click',async()=>{button.disabled=true;try{const response=await fetch('/auth/logout',{method:'POST',credentials:'same-origin',headers:{'content-type':'application/json'},body:JSON.stringify({})});if(!response.ok)throw new Error('logout_failed');location.assign('/channels')}catch{button.disabled=false;if(toast){toast.textContent='Abmelden fehlgeschlagen. Bitte erneut versuchen.';toast.dataset.kind='error';toast.setAttribute('role','alert');toast.setAttribute('aria-live','assertive');toast.hidden=false}}})})();</script>
</body></html>`;
  return markup.replace(/<(script|style)(?=[\s>])/gu, `<$1 nonce="${nonce}"`);
}

export function renderRulesPage(channelId: string, login: string, nonce = createSettingsNonce()): string {
  const eventTypes = EVENT_TYPES.filter((type) => type !== "stream.online" && type !== "stream.offline");
  const eventLabels: Record<string, string> = {
    "channel.raid": "Raid", "channel.follow": "Neuer Follower", "channel.subscribe": "Neuer Sub",
    "channel.subscription.gift": "Verschenkte Subs", "channel.subscription.message": "Resub",
    "channel.cheer": "Cheer", "channel.bits.use": "Bits", "channel.channel_points_custom_reward_redemption.add": "Kanalpunkte",
    "channel.shoutout.create": "Shoutout gestartet", "channel.shoutout.receive": "Shoutout erhalten",
    "channel.hype_train.begin": "Hype Train gestartet", "channel.hype_train.progress": "Hype Train läuft",
    "channel.hype_train.end": "Hype Train beendet", "channel.chat.message": "Chatnachricht",
    "stream.online": "Stream gestartet", "stream.offline": "Stream beendet",
    "alertwerk.test": "Test", "alertwerk.follow_wave": "Follow-Welle"
  };
  const actionLabels: Record<string, string> = {
    alert: "Alert abspielen", topfi: "Topfi-Delegation", chat_reply: "Chat-Antwort", ignore: "Ignorieren",
    webhook: "Webhook senden", obs_scene: "OBS-Szene wechseln", counter: "Zähler anpassen", tts: "Sprachausgabe"
  };
  const catalog = Object.fromEntries(eventTypes.map((type) => [type, fieldsForEvent(type).filter((field) =>
    field.source !== "remote")]));
  const data = JSON.stringify({ channelId, eventTypes, logTypes: EVENT_TYPES, eventLabels, actionLabels, catalog,
    alertBox: { preset: "16:9", w: 1920, h: 1080 } }).replace(/</gu, "\\u003c")
    .replace(/>/gu, "\\u003e").replace(/&/gu, "\\u0026");
  const markup = `<!doctype html>
<html lang="de"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Regeln · Alertwerk</title><style>${SETTINGS_CSS}</style></head><body>
<div class="toast-region" data-toast role="status" aria-live="polite" hidden></div>
<div class="app-shell"><nav class="side-nav" aria-label="Einstellungen"><div class="brand">Alertwerk</div><div role="tablist" aria-label="Einstellungsbereiche">
<button id="tab-rules" role="tab" aria-selected="true" aria-controls="panel-rules" data-section="rules">Regeln</button>
<button id="tab-alerts" role="tab" aria-selected="false" aria-controls="panel-alerts" data-section="alerts">Alerts</button>
<button id="tab-lists" role="tab" aria-selected="false" aria-controls="panel-lists" data-section="lists">Listen</button>
<button id="tab-media" role="tab" aria-selected="false" aria-controls="panel-media" data-section="media">Medien</button>
<button id="tab-voice" role="tab" aria-selected="false" aria-controls="panel-voice" data-section="voice">Stimme</button>
<button id="tab-topfi" role="tab" aria-selected="false" aria-controls="panel-topfi" data-section="topfi">Topfi</button>
<button id="tab-connection" role="tab" aria-selected="false" aria-controls="panel-connection" data-section="connection">Verbindung und Status</button>
<button id="tab-event-log" role="tab" aria-selected="false" aria-controls="panel-event-log" data-section="event-log">Event-Log</button></div></nav>
<div class="workspace"><header class="global-header"><div class="global-brand"><strong>Alertwerk</strong><span>Einstellungen für ${escapeHtml(login)}</span><span class="sr-only" data-current-section>Regeln</span></div><div class="global-status"><span class="status-chip" data-state="muted" data-shell-status>Verbindung wird geprüft</span><span class="status-chip" data-state="ok" data-live-status hidden></span><a class="btn-small" href="/channels">Kanäle</a><button type="button" class="btn-small logout-link" data-logout>Abmelden</button></div></header>
<main class="workspace-main"><div class="section-layout"><div class="sections">
<section class="panel" id="panel-rules" role="tabpanel" data-panel="rules" aria-labelledby="tab-rules"><div><h1 class="panel-title" data-panel-heading="rules">Regeln</h1><p class="panel-intro">Jede Regel prüft ihre Bedingungen von oben nach unten. Die erste passende spielt, sonst greift „Sonst“.</p></div>
<div class="rule-layout"><div class="event-tabs" role="tablist" aria-label="Ereignistypen" data-rule-tabs></div><select id="event-type" hidden aria-hidden="true"></select>
<section class="card rules-list"><div class="card-head"><h2 data-rule-event-label>Raid</h2><div class="action-row"><div class="rule-template-control"><button type="button" class="btn-small" data-rule-template>Aus Vorlage</button><div class="rule-template-menu" data-rule-template-menu hidden><button type="button" data-template-kind="Bot-Schutz">Bot-Schutz</button><button type="button" data-template-kind="Stammraider">Stammraider</button><button type="button" data-template-kind="Erster Sub">Erster Sub</button></div></div><button type="button" class="btn-small" data-new-rule>+ Regel hinzufügen</button></div></div><div id="rules" class="rules" aria-live="polite"></div></section>
<section class="card rule-editor"><form id="rule-form" novalidate><input id="rule-id" type="hidden"><input id="revision" type="hidden" value="0"><div class="rule-editor-head"><h2 data-rule-editor-title>Neue Regel</h2><span class="mono muted" data-rule-revision></span></div>
<div class="rule-fields"><label class="name-field">Name<input id="name" maxlength="80" required></label><div class="cooldown-pair"><label>Cooldown (s)<input id="cooldown" type="number" min="0" max="86400" value="0" class="mono"></label><label>Gilt je<select id="cooldown-scope"><option value="rule">Regel</option><option value="user">Nutzer</option></select></label></div>
<label>Priorität<select id="priority"><option value="0">Normal</option><option value="1">Hoch</option></select></label><label>Text vorlesen<select id="tts-user-text"><option value="">Wie im Alert</option><option value="true">Ja</option><option value="false">Nein</option></select></label><label>Eigener Text<input id="text-override" maxlength="500"></label></div>
<div class="rule-section"><h3>Bedingungen · alle müssen zutreffen</h3><div id="conditions" class="conditions"></div><button type="button" class="btn-quiet" id="add-condition">+ Bedingung</button></div>
<div class="rule-section"><h3>Immer ausführen</h3><div class="action-list" data-always-actions></div><button type="button" class="btn-quiet" data-add-always>+ Aktion</button></div>
<div class="rule-section"><h3>Varianten</h3><div class="choice-list" data-choices></div><div class="weight-status" data-weight-status aria-live="polite"><span data-weight-sum>100 = 100</span><button type="button" class="btn-quiet" data-balance-weights>Gewichte angleichen</button></div><button type="button" class="btn-quiet" data-add-choice>+ Variante</button></div><div class="editor-error" id="status" role="status" aria-live="polite"></div></form></section></div></section>
<section class="panel" id="panel-alerts" role="tabpanel" data-panel="alerts" aria-labelledby="tab-alerts" hidden><div id="composition-editor">
<div class="alert-overview" data-alert-overview><div class="overview-head"><div><h1 class="panel-title" data-panel-heading="alerts">Alerts</h1><p class="panel-intro">Alert-Kacheln zeigen die Komposition und wo sie verwendet wird.</p></div><button type="button" class="btn-primary" data-alert-create>+ Alert</button></div>
<div data-box-settings-home><div class="box-settings" data-box-settings><label>Format<select data-box-preset><option>16:9</option><option>4:1</option><option>3:1</option><option>1:1</option><option>9:16</option><option value="custom">Benutzerdefiniert</option></select></label><div data-custom-size hidden><label>Breite<input type="number" min="200" max="4096" data-box-width></label><label>Höhe<input type="number" min="200" max="4096" data-box-height></label></div><label class="box-obs-size"><span>OBS-Quellgröße</span><span data-obs-size>1920 × 1080 px</span></label><button type="button" class="btn-small" data-copy-size title="Browserquelle in OBS auf genau diese Größe stellen." aria-label="OBS-Quellgröße kopieren">Größe kopieren</button><label class="box-url"><span>Overlay-URL</span><div class="box-copy-field"><input type="text" data-overlay-url readonly placeholder="Wird geladen …" aria-label="Browserquellen-URL"><button type="button" class="btn-small" data-copy-overlay-url>URL kopieren</button></div></label><p class="box-instruction">Browserquelle in OBS auf genau diese Größe stellen.</p><div class="box-conflict-slot"><div class="box-config-conflict" data-box-conflict-overview role="status" aria-live="polite" hidden></div></div></div></div>
<div class="alert-tiles" data-alert-list aria-label="Alerts"></div></div>
<div class="editor-workspace" data-editor-workspace hidden>
<div class="editor-toolbar"><button type="button" class="back-button btn-small" data-alert-back>← Alerts</button><label class="alert-name-field"><span class="sr-only">Alert-Name</span><input data-alert-name maxlength="80" value="Neuer Alert"></label><button type="button" class="btn-small" data-editor-undo aria-label="Rückgängig"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="M6 4 2.5 7.5 6 11M3 7.5h6a4 4 0 1 1 0 8" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button><button type="button" class="btn-small" data-editor-redo aria-label="Wiederholen"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="m10 4 3.5 3.5L10 11M13 7.5H7a4 4 0 1 0 0 8" fill="none" stroke="currentColor" stroke-width="1.5"/></svg></button><label class="preview-type">Vorschau<select class="preview-type-select" data-preview-type></select></label><div class="segmented" aria-label="Zustand"><button type="button" data-preview-state="normal" aria-pressed="true">Normal</button><button type="button" data-preview-state="neutral" aria-pressed="false">Neutral</button></div><span class="spacer"></span><button type="button" class="btn-small" data-editor-test-send>Test senden</button></div>
<div class="editor-conflict" data-editor-conflict role="status" aria-live="polite" hidden></div>
<div class="editor-layout"><section class="editor-column layer-column"><div class="layer-head"><h3>Ebenen</h3><div class="layer-add-menu"><details><summary>+ Ebene</summary><div class="layer-menu-popover"><h4>Ebenen</h4><button type="button" data-add-layer="video">Video hinzufügen</button><button type="button" data-add-layer="image">Bild hinzufügen</button><button type="button" data-add-layer="text">Text hinzufügen</button><button type="button" data-add-layer="avatar">Avatar hinzufügen</button><button type="button" data-add-layer="speaking">Sprechanzeige hinzufügen</button><button type="button" data-add-layer="shape">Form hinzufügen</button><h4>Bausteine</h4><select data-editor-preset><option value="">Baustein wählen</option></select><div class="menu-row"><button type="button" data-preset-insert>Einfügen</button></div><h4>Beispiele</h4><select data-starter-composition><option value="">Beispiel wählen</option></select><div class="menu-row"><button type="button" data-starter-import>Importieren</button></div></div></details></div></div><div class="editor-column-scroll" data-layer-list aria-label="Ebenenliste"></div><div class="layer-action-toolbar" data-layer-actions></div></section>
<section class="editor-column canvas-column"><div class="canvas-tools"><span data-canvas-dimensions>Alert-Box 16:9 · OBS-Quelle 1920 × 1080</span><label>Zoom<select data-canvas-zoom><option value="25">25 %</option><option value="50">50 %</option><option value="75">75 %</option><option selected value="100">100 %</option></select></label><details class="box-settings-editor"><summary>Alert-Box</summary><div data-box-settings-slot></div></details></div><div class="canvas-stage-area"><div class="canvas-frame"><div class="canvas-stage" data-canvas-stage><div data-canvas aria-label="Kompositionsvorschau"></div><div data-guides aria-hidden="true"></div></div></div></div><p class="canvas-hint">Ziehen zum Verschieben · Umschalt hält das Verhältnis · Alt deaktiviert Einrasten · Pfeiltasten verschieben.</p></section>
<section class="editor-column editor-properties"><h3 class="editor-properties-head" data-property-heading>Eigenschaften</h3><div class="editor-column-scroll" data-properties aria-label="Ebeneneigenschaften"></div><div class="composition-warning" data-composition-warning-inline role="alert">Keine Fehler in der Komposition.</div></section></div>
<section class="editor-column timeline-panel"><div class="timeline-head"><h3>Zeitleiste</h3><button type="button" class="btn-small" data-editor-play>Abspielen</button><button type="button" class="icon-toggle" data-preview-sound aria-label="Ton einschalten" title="Ton einschalten" aria-pressed="false"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 10v4h4l5 4V6l-5 4H4Z"/><path d="M16 9a5 5 0 0 1 0 6M18.5 6.5a8.5 8.5 0 0 1 0 11"/></svg></button><label><input type="checkbox" data-preview-loop>Schleife</label><span class="timeline-readout" data-timeline-readout></span></div><div class="editor-column-scroll timeline-list" data-timeline aria-label="Animations-Zeitleiste"></div></section></div></div></section>
<section class="panel" id="panel-lists" role="tabpanel" data-panel="lists" aria-labelledby="tab-lists" hidden><div><h1 class="panel-title" data-panel-heading="lists">Listen</h1><p class="panel-intro">Listen speichern Twitch-Nutzer anhand ihrer stabilen Nutzer-ID.</p></div><div class="list-layout"><section class="card"><div class="card-head"><h2>Eigene Listen</h2><div class="toolbar"><label class="list-name-field">Neue Liste<input data-list-name maxlength="64"></label><button type="button" data-list-create>Anlegen</button></div></div><div data-list-items></div><div class="section-state" data-list-state aria-live="polite"></div></section><section class="card"><div class="card-head"><h2 data-members-title>Mitglieder</h2><div class="member-toolbar"><label>Suche<input data-member-search placeholder="Login oder Anzeigename"></label><span data-member-page>Seite 1 · 0</span><button type="button" aria-label="Vorherige Seite" data-member-previous disabled>‹</button><button type="button" aria-label="Nächste Seite" data-member-next disabled>›</button></div></div><div class="member-table-scroll"><table class="member-table" aria-label="Listenmitglieder"><thead><tr><th>Mitglied</th><th>Aktion</th></tr></thead><tbody data-member-items></tbody></table></div><div class="toolbar member-add-row"><label>Logins hinzufügen<input data-member-logins autocomplete="off" placeholder="Login oder Anzeigename"></label><button type="button" data-member-add>Hinzufügen</button></div><div class="block-term-group" data-block-terms-wrap hidden><label>Sperrbegriffe<div class="term-chips" data-block-term-chips aria-label="Aktuelle Sperrbegriffe"></div><div class="term-entry-row"><input data-block-term-input placeholder="Begriff eingeben"><button type="button" class="btn-small" data-block-term-add>Hinzufügen</button></div><textarea class="sr-only" data-block-terms aria-hidden="true" tabindex="-1"></textarea></label></div><div class="section-state" data-member-state aria-live="polite"></div></section></div></section>
<section class="panel" id="panel-media" role="tabpanel" data-panel="media" aria-labelledby="tab-media" hidden><div><h1 class="panel-title" data-panel-heading="media">Medien</h1><p class="panel-intro">Bilder, Videos und Audio für deine Alerts.</p></div><div class="card media-content"><label class="upload-drop" data-media-drop><input type="file" data-media-upload accept="image/png,image/jpeg,image/webp,image/gif,video/webm,video/mp4,audio/mpeg,audio/ogg,audio/wav,audio/x-wav" multiple><span>Dateien hierher ziehen oder auswählen</span><span class="btn-small upload-select-button">Dateien auswählen</span><small>Bis zu 50 MB je Datei · 100 Medien · 500 MB je Kanal</small></label><div class="upload-progress-slot"><progress data-upload-progress max="100" value="0" hidden></progress></div><div class="section-state" data-media-status role="status" aria-live="polite"></div><div class="media-grid" data-media-list></div></div></section>
<section class="panel" id="panel-voice" role="tabpanel" data-panel="voice" aria-labelledby="tab-voice" hidden><div><h1 class="panel-title" data-panel-heading="voice">Stimme</h1><p class="panel-intro">Die Standardstimme für deine Alerts festlegen und anhören.</p></div><div class="card voice-content"><div class="grid"><label>Anbieter<span class="provider-value">Google Cloud TTS</span></label><label>Standardstimme<select data-default-voice>${GOOGLE_TTS_VOICES.map((voice) => `<option value="${voice}">${voice.replace("de-DE-Neural2-", "Deutsch · Neural2 ")}</option>`).join("")}</select></label></div><div class="toolbar voice-test-row"><label>Testsatz<input data-voice-text maxlength="200" value="Hallo, das ist eine Stimmprobe."></label><button type="button" class="btn-small" data-voice-preview aria-pressed="false">Vorhören</button></div><audio data-voice-audio hidden></audio><div class="section-state" data-voice-status role="status" aria-live="polite"></div><p class="muted">Die Ausgabe folgt der Text- und Sperrbegriff-Richtlinie.</p></div></section>
<section class="panel" id="panel-topfi" role="tabpanel" data-panel="topfi" aria-labelledby="tab-topfi" hidden><div><h1 class="panel-title" data-panel-heading="topfi">Topfi</h1><p class="panel-intro">Position und Darstellung des Topfi-Widgets festlegen.</p></div><div class="card"><div class="card-head"><h2>Topfi</h2><div class="topfi-head-actions"><span class="status-chip" data-state="warning" data-topfi-status>Wird geprüft</span><button type="button" data-topfi-check>Verbindung prüfen</button></div></div><label class="property-check topfi-switch"><input type="checkbox" data-topfi-enabled disabled><span>Delegation aktiv</span><small>Verfügbar, sobald Topfi verbunden ist.</small></label><div class="grid topfi-fields"><label>Widget-X<input type="number" min="0" max="1920" data-topfi-x></label><label>Widget-Fuß<input type="number" min="0" max="1080" data-topfi-foot></label><label>Widget-Größe<input type="number" min="100" max="1920" data-topfi-size></label></div><label class="property-check topfi-switch"><input type="checkbox" data-topfi-subtitles><span>Untertitel</span></label><p class="muted">Die Topfi-Zugangsdaten richtet der Betreiber ein.</p></div></section>
<section class="panel" id="panel-connection" role="tabpanel" data-panel="connection" aria-labelledby="tab-connection" hidden><div><h1 class="panel-title" data-panel-heading="connection">Verbindung und Status</h1><p class="panel-intro">Twitch-Verbindung, EventSub-Abos und Manager.</p></div><section class="card"><div class="card-head"><h2>Twitch</h2><div class="toolbar"><a class="btn-small" href="/auth/authorize?c=${encodeURIComponent(channelId)}">Neu autorisieren</a><button type="button" data-refresh-connection>Aktualisieren</button></div></div><div class="connection-links" data-connection-details></div></section><section class="card manager-card"><div class="card-head"><h2>Manager</h2><div class="toolbar"><label>Login einladen<input data-manager-login autocomplete="off"></label><button type="button" data-manager-add>Einladen</button></div></div><div class="section-state" data-manager-state role="status" aria-live="polite"></div><div data-manager-list></div></section></section>

<section class="panel event-log-panel" id="panel-event-log" role="tabpanel" data-panel="event-log" aria-labelledby="tab-event-log" hidden>
<div><h1 class="panel-title" data-panel-heading="event-log">Event-Log</h1><p class="panel-intro">Gespeicherte Ereignisse mit Routing-Spur, Abspielverlauf und erneuter Wiedergabe.</p></div>
<form class="event-log-filters" data-event-log-filters><label>Ereignistyp<select data-log-type><option value="">Alle Ereignistypen</option></select></label>
<label>Status<select data-log-status><option value="">Alle Status</option><option value="queued">In Warteschlange</option><option value="playing">Wird abgespielt</option><option value="pending_eval">Wird geprüft</option><option value="done">Abgeschlossen</option><option value="expired">Abgelaufen</option><option value="failed">Fehlgeschlagen</option><option value="ignored">Ignoriert</option><option value="cooldown">Cooldown aktiv</option><option value="delegating">Wird übergeben</option><option value="delegated">Übergeben</option></select></label>
<label>Quelle<select data-log-origin><option value="all">Echt und Test</option><option value="real">Echt</option><option value="test">Test</option></select></label>
<div class="event-log-period" data-log-period-wrap><label>Zeitraum<select data-log-period><option value="today">Heute</option><option value="24h">24 Stunden</option><option value="7d">7 Tage</option><option value="custom">Eigener Zeitraum</option></select></label>
<details class="event-log-custom-range" data-log-custom-range><summary>Eigener Zeitraum</summary><div class="event-log-custom-fields"><label>Von<input type="datetime-local" data-log-from></label><label>Bis<input type="datetime-local" data-log-to></label></div></details></div>
<label>Nutzer<input data-log-user maxlength="80" autocomplete="off"></label>
<div class="event-log-toolbar"><button type="button" class="btn-small btn-quiet" data-log-reset>Zurücksetzen</button></div></form>
<div class="event-log-layout"><section class="card event-log-column"><div class="card-head"><h2 id="event-log-list-heading">Neueste Ereignisse</h2><span class="chip" data-log-count>0 Ereignisse</span></div>
<div class="event-log-scroll" data-event-log-list role="region" aria-labelledby="event-log-list-heading" tabindex="0"></div><div class="event-log-toolbar"><button type="button" class="btn-small" data-log-more hidden>Ältere laden</button></div></section>
<aside class="card event-log-column" data-open="false" aria-labelledby="event-log-detail-heading"><div class="card-head"><h2 id="event-log-detail-heading" data-event-log-detail-heading tabindex="-1">Ereignisdetails</h2><div class="event-log-toolbar"><button type="button" class="btn-small event-log-close" data-log-close aria-label="Schließen" title="Schließen" hidden>×</button><button type="button" class="btn-small" data-log-replay disabled hidden>Erneut abspielen</button></div></div>
<div class="event-log-detail" data-event-log-detail role="region" aria-live="polite" aria-busy="false" aria-atomic="true"><p class="event-log-empty">Wähle ein Ereignis aus der Liste.</p></div></aside></div></section>
</div><aside class="section-aside" data-settings-aside><details open><summary>Vorschau, Test und Status</summary><div class="aside-content"><section class="card aside-card"><h2>Vorschau</h2><div class="aside-preview" data-sidebar-preview aria-label="Alert-Vorschau"><div class="aside-preview-canvas" data-sidebar-preview-canvas></div></div><p class="aside-caption" data-sidebar-caption>Standard · Vorschau wird geladen</p></section><section class="card aside-card" data-rule-test><h2>Testen</h2><div class="aside-fields" data-rule-results></div><label>Variante erzwingen<select data-force-choice><option value="">Zufällig wählen</option></select></label><label class="property-check"><input type="checkbox" data-run-actions>Aktionen wirklich ausführen</label><div class="rule-check-hint" data-rule-check-hint role="status" aria-live="polite"></div><div class="rule-test-actions"><button type="button" class="btn-small" data-rule-check>Regel prüfen</button><button type="button" class="btn-primary" data-rule-test-send disabled>Test senden</button></div></section><section class="card aside-card" data-generic-test hidden><h2>Testen</h2><label>Ereignis<select data-test-type></select></label><button type="button" class="btn-primary" data-test-send>Test senden</button></section><section class="card aside-card"><h2>Status</h2><div class="status-list"><div class="status-line"><span>EventSub-Abos</span><span class="mono" data-aside-eventsub>—</span></div><div class="status-line"><span>Warteschlange</span><span class="mono" data-aside-queue>—</span></div><div class="status-line"><span>Letzter Alert</span><span class="mono" data-aside-last-alert>—</span></div></div></section></div></details></aside></div></main></div></div>
<footer class="savebar"><span data-page-save-state>Alle Änderungen gespeichert</span><button type="button" data-page-discard disabled>Verwerfen</button><button type="button" data-page-save disabled>Speichern</button></footer>
<script type="application/json" id="settings-data">${data}</script><script>function __name(target){return target}</script><script>
(()=>{'use strict';
const cfg=JSON.parse(document.getElementById('settings-data').textContent),api='/api/c/'+encodeURIComponent(cfg.channelId);
const $=selector=>document.querySelector(selector),doc=document,type=$('#event-type'),form=$('#rule-form'),conditions=$('#conditions');
const labels={eq:'ist',neq:'ist nicht',gte:'mindestens',lte:'höchstens',between:'zwischen',in:'ist einer von',nin:'ist keiner von',contains:'enthält',in_list:'ist in Liste',not_in_list:'ist nicht in Liste'};
const actionNames=cfg.actionLabels;
let selectedType=cfg.eventTypes[0],rules=[],selectedRule=null,draftBase=null,alerts=[],loadToken=0,dirty=false,previewData=null,draftGeneration=0,previewGeneration=0,countsGeneration=0,alertsGeneration=0,rulePreviewCaption=null;const ruleSaveInFlight=new Set(),ruleTestInFlight=new Set(),ruleMutationInFlight=new Set();
async function request(path,method='GET',body){const response=await fetch(api+path,{method,credentials:'same-origin',headers:body?{'content-type':'application/json'}:{},body:body?JSON.stringify(body):undefined});const data=response.status===204?null:await response.json();if(!response.ok){const error=new Error(data&&data.error||'request_failed');error.data=data;throw error}return data}
function option(parent,value,label){const node=document.createElement('option');node.value=String(value);node.textContent=label;parent.append(node);return node}
function userMessage(error){const code=error&&error.message||'';const map={not_authorized:'Für diese Aktion fehlt die Twitch-Autorisierung.',forbidden:'Du darfst diese Regel nicht ändern.',fallback_protected:'Die Sonst-Regel kann nicht gelöscht werden.',fallback_always_on:'Die Sonst-Regel bleibt immer aktiv.',weights_sum:'Die Varianten müssen zusammen 100 % ergeben.',actions_required:'Füge mindestens eine Aktion hinzu.',multiple_alert_actions:'Pro Variante ist nur eine Alert- oder Topfi-Aktion möglich.',invalid_event_type:'Dieser Ereignistyp ist nicht verfügbar.',revision_conflict:'Die Regel wurde zwischenzeitlich geändert. Lade sie neu.',record_identity_conflict:'Die Regel wurde zwischenzeitlich ersetzt. Lade sie neu.',request_failed:'Die Anfrage konnte nicht abgeschlossen werden.'};
if(map[code])return map[code];const fields=error&&error.data&&error.data.fields;if(Array.isArray(fields)){const first=fields[0]||{};const codes={text:'Bitte prüfe den Namen oder Text.',range:'Ein Zahlenwert liegt außerhalb des erlaubten Bereichs.',value:'Ein Bedingungswert ist ungültig.',reference:'Wähle eine verfügbare Alert-Aktion.',weights_sum:map.weights_sum,actions_required:map.actions_required,chat_minimum:'Chat-Regeln benötigen mindestens fünf Sekunden Cooldown.'};return codes[first.code]||'Bitte prüfe die Regelwerte.'}return 'Die Regel konnte nicht gespeichert werden.'}
function eventLabel(event){return cfg.eventLabels[event]||'Ereignis'}
function setDirty(value){dirty=value;if(value)clearRulePreview();form.dataset.dirty=String(value);doc.dispatchEvent(new CustomEvent('alertwerk:rules-dirty',{detail:{dirty:value,valid:validDraft()}}));updateWeights();updateRuleTestAvailability()}
function clearRulePreview(){previewGeneration++;previewData=null;const results=$('[data-rule-results]');if(results)results.replaceChildren();if(rulePreviewCaption!==null){const caption=$('[data-sidebar-caption]');if(caption)caption.textContent=rulePreviewCaption;rulePreviewCaption=null}}
function validDraft(){return choiceRows().length===0||choiceRows().reduce((sum,row)=>sum+Number(row.querySelector('[data-choice-weight]').value||0),0)===100}
function renderTabs(counts){const tabs=$('[data-rule-tabs]');tabs.replaceChildren();for(const event of cfg.eventTypes){const button=document.createElement('button');button.type='button';button.setAttribute('role','tab');button.dataset.event=event;button.setAttribute('aria-selected',String(event===selectedType));button.tabIndex=event===selectedType?0:-1;button.textContent=eventLabel(event);const count=document.createElement('span');count.className='mono';count.textContent=String(counts&&counts[event]||0);button.append(count);button.addEventListener('click',()=>setType(event));button.addEventListener('keydown',event=>{if(!['ArrowLeft','ArrowRight'].includes(event.key))return;const buttons=[...tabs.querySelectorAll('button')];const at=buttons.indexOf(button),next=buttons[(at+(event.key==='ArrowRight'?1:buttons.length-1))%buttons.length];next.focus();next.click();event.preventDefault()});tabs.append(button)}for(const button of doc.querySelectorAll('[data-template-kind]')){const kind=button.dataset.templateKind;button.disabled=kind==='Stammraider'&&selectedType!=='channel.raid'||kind==='Erster Sub'&&selectedType!=='channel.subscribe'}$('#event-type').value=selectedType;$('#rule-event-label')&&($('#rule-event-label').textContent=eventLabel(selectedType));const heading=$('[data-rule-event-label]');if(heading)heading.textContent=eventLabel(selectedType)}
function setType(event){
if(event===selectedType)return;
if(dirty&&!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;
draftGeneration++;dirty=false;selectedType=event;type.value=event;selectedRule=null;draftBase=null;rules=[];clearRulePreview();resetForm();renderRules();$('#rules').setAttribute('aria-busy','true');renderTabs();void loadRules()}
function fieldChoices(){return cfg.catalog[selectedType]||[]}
function addCondition(saved){const row=document.createElement('div');row.className='condition';row.dataset.dirty=saved?'false':'true';row.savedCondition=saved?structuredClone(saved):null;
const field=document.createElement('select');field.setAttribute('aria-label','Feld');const all=fieldChoices();for(const group of ['Häufig','Alle Felder','Kontext']){const items=all.filter(item=>item.group===group);if(!items.length)continue;const groups=[...new Set(items.map(item=>item.section).filter(Boolean))];for(const section of groups){const groupNode=document.createElement('optgroup');groupNode.label=section;for(const item of items.filter(entry=>entry.section===section))option(groupNode,item.field,item.label);field.append(groupNode)}const plain=items.filter(item=>!item.section);if(plain.length){const groupNode=document.createElement('optgroup');groupNode.label=group;for(const item of plain)option(groupNode,item.field,item.label);field.append(groupNode)}}
const operator=document.createElement('select');operator.setAttribute('aria-label','Operator');let control=document.createElement('input');control.setAttribute('aria-label','Wert');if(saved)field.value=saved.field;
function update(){const old=operator.value,descriptor=all.find(item=>item.field===field.value);operator.replaceChildren();for(const op of descriptor&&descriptor.operators||[])option(operator,op,labels[op]||'ist');if(saved&&field.value===saved.field)operator.value=saved.op;else if([...operator.options].some(item=>item.value===old))operator.value=old;
const useSelect=descriptor&&(descriptor.type==='bool'||descriptor.type==='enum'&&!['in','nin'].includes(operator.value));let next=control;if(useSelect){next=document.createElement('select');next.setAttribute('aria-label','Wert');if(descriptor.type==='bool'){option(next,'true','Ja');option(next,'false','Nein')}else for(const value of descriptor.enumValues||[])option(next,value,value)}else{next=document.createElement('input');next.setAttribute('aria-label','Wert');next.type=descriptor&&descriptor.type==='int'&&field.value!=='ctx.combo'&&!['in','nin','between'].includes(operator.value)?'number':'text';next.step='1'}if(control!==next){control.replaceWith(next);control=next;row.valueControl=control}
if(field.value==='ctx.local_time')control.placeholder='Zeitfenster und Wochentage';else if(field.value==='ctx.combo')control.placeholder='Ereignisanzahl, Minuten und Bereich';else if(['in_list','not_in_list'].includes(operator.value))control.placeholder='Listen-ID';else if(['in','nin','between'].includes(operator.value))control.placeholder='Werte getrennt durch Komma';else control.placeholder=descriptor&&descriptor.type==='time'?'ISO-Zeitstempel':'Wert';
if(saved&&field.value===saved.field){const value=saved.value;control.value=Array.isArray(value)?value.join(', '):value&&typeof value==='object'?JSON.stringify(value):String(value==null?'':value)}}
field.addEventListener('change',()=>{row.dataset.dirty='true';saved=null;update();setDirty(true)});operator.addEventListener('change',()=>{row.dataset.dirty='true';saved=null;update();setDirty(true)});row.addEventListener('input',event=>{if(event.target!==field&&event.target!==operator){row.dataset.dirty='true';setDirty(true)}});row.addEventListener('change',event=>{if(event.target!==field&&event.target!==operator){row.dataset.dirty='true';setDirty(true)}});
row.append(field,operator,control);row.valueControl=control;const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Bedingung entfernen');remove.addEventListener('click',()=>{row.remove();setDirty(true)});row.append(remove);conditions.append(row);update()}
function readConditions(){return [...conditions.querySelectorAll('.condition')].map(row=>{if(row.dataset.dirty!=='true'&&row.savedCondition)return structuredClone(row.savedCondition);const field=row.querySelector('select[aria-label="Feld"]'),operator=row.querySelector('select[aria-label="Operator"]'),input=row.valueControl||row.querySelector('[aria-label="Wert"]'),descriptor=fieldChoices().find(item=>item.field===field.value);let value=input.value;if(field.value==='ctx.combo'||field.value==='ctx.local_time'||['in_list','not_in_list'].includes(operator.value)){try{value=JSON.parse(value)}catch{}}else if(descriptor&&descriptor.type==='bool')value=value==='true';else if(['in','nin','between'].includes(operator.value)){if(value.trim().charAt(0)==='['){try{const array=JSON.parse(value);if(Array.isArray(array))value=array}catch{}}if(typeof value==='string')value=value.split(',').map(item=>descriptor&&descriptor.type==='int'?(item.trim()===''?Number.NaN:Number(item.trim())):item.trim())}else if(descriptor&&descriptor.type==='int')value=value.trim()===''?Number.NaN:Number(value);return{field:field.value,op:operator.value,value}})}
function actionOptions(){const choices=[['alert','Alert abspielen'],['ignore','Ignorieren']];if(selectedType==='channel.chat.message')choices.push(['chat_reply','Chat-Antwort']);return choices}
function actionSummary(action){if(!action)return'Keine Aktion';if(action.type==='alert'){const alert=alerts.find(item=>item.id===action.alert_id);return'Alert „'+(alert&&alert.name||'Alert')+'“'}return actionNames[action.type]||'Aktion'}
function renderActionEditor(holder,action){const row=document.createElement('div');row.className='action-chip';row.dataset.actionRow='true';row.savedAction=action?structuredClone(action):null;row.dataset.unchanged=action?'true':'false';const select=document.createElement('select');select.setAttribute('aria-label','Aktion');for(const [value,label]of actionOptions())option(select,value,label);if(action&&!actionOptions().some(item=>item[0]===action.type)){const legacy=option(select,action.type,actionNames[action.type]||'Aktion');legacy.disabled=action.type==='topfi';select.value=action.type}else select.value=action&&action.type||'alert';const config=document.createElement('span');config.className='action-config';function draw(){config.replaceChildren();const current=select.value;if(current==='alert'||current==='topfi'){const target=document.createElement('select');target.setAttribute('aria-label','Alert');target.dataset.actionAlert='true';option(target,'','Alert wählen');for(const item of alerts)option(target,item.id,item.name);if(action)target.value=String(current==='topfi'?action.fallback_alert_id:action.alert_id);config.append(target)}else if(current==='chat_reply'){const input=document.createElement('input');input.placeholder=action&&action.mode==='claude'?'KI-Antwort-Prompt':'Chat-Antwort';input.value=action&&(action.mode==='claude'?action.prompt:action.text)||'';input.dataset.actionText='true';config.append(input)}else if(current==='obs_scene'){const input=document.createElement('input');input.placeholder='Szenenname';input.value=action&&action.scene||'';input.dataset.actionScene='true';config.append(input)}else if(current==='counter'){const name=document.createElement('input');name.placeholder='Zählername';name.value=action&&action.counter||'';name.dataset.actionCounter='true';const delta=document.createElement('input');delta.type='text';delta.placeholder='Änderung oder {amount}';delta.setAttribute('aria-label','Änderung oder {amount}');delta.value=String(action&&action.delta!=null?action.delta:1);delta.dataset.actionDelta='true';config.append(name,delta)}else if(current==='webhook'){const note=document.createElement('span');note.className='muted';note.textContent='Webhook-Ziel bleibt gespeichert';config.append(note)}else if(current==='ignore'){const note=document.createElement('span');note.className='muted';note.textContent='Keine weitere Aktion';config.append(note)}}
select.addEventListener('change',()=>{row.dataset.unchanged='false';row.savedAction=null;action=null;draw();setDirty(true)});const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Aktion entfernen');remove.addEventListener('click',()=>{row.remove();updateWeights();setDirty(true)});row.append(select,config,remove);holder.append(row);draw();const edited=()=>{row.dataset.unchanged='false';setDirty(true)};config.addEventListener('input',edited);config.addEventListener('change',edited);return row}
function readAction(row){if(row.dataset.unchanged==='true'&&row.savedAction)return structuredClone(row.savedAction);const type=row.querySelector('[aria-label="Aktion"]').value,saved=row.savedAction&&row.savedAction.type===type?structuredClone(row.savedAction):{type};if(type==='alert'){saved.alert_id=Number(row.querySelector('[data-action-alert]').value);return saved}if(type==='topfi'){saved.fallback_alert_id=Number(row.querySelector('[data-action-alert]').value);return saved}if(type==='ignore'){saved.count_as=saved.count_as??null;return saved}if(type==='chat_reply'){if(!saved.mode)saved.mode='fixed';if(saved.mode==='claude')saved.prompt=row.querySelector('[data-action-text]').value;else saved.text=row.querySelector('[data-action-text]').value;return saved}if(type==='obs_scene'){saved.scene=row.querySelector('[data-action-scene]').value;return saved}if(type==='counter'){saved.counter=row.querySelector('[data-action-counter]').value;const delta=row.querySelector('[data-action-delta]').value.trim();saved.delta=delta==='{amount}'?delta:delta===''?0:Number(delta);return saved}return row.savedAction||{type:'ignore',count_as:null}}
function actionRows(holder){return [...holder.querySelectorAll('[data-action-row]')]}
function renderActionList(holder,actions){holder.replaceChildren();for(const action of actions||[])renderActionEditor(holder,action)}
function choiceRows(){return [...$('[data-choices]').querySelectorAll('[data-choice-row]')]}
function addChoice(choice){
const row=document.createElement('div');row.className='choice-row';row.dataset.choiceRow='true';
const weight=document.createElement('input');weight.type='number';weight.min='0';weight.max='100';weight.value=String(choice&&choice.weight_pct!=null?choice.weight_pct:100);weight.className='mono';weight.setAttribute('aria-label','Varianten-Gewicht in Prozent');weight.dataset.choiceWeight='true';weight.addEventListener('input',()=>{updateWeights();setDirty(true)});
const actions=document.createElement('div');actions.className='action-row-editor';actions.dataset.choiceActions='true';renderActionList(actions,choice&&choice.actions||[]);
if(!choice)renderActionEditor(actions,{type:'alert',alert_id:alerts[0]&&alerts[0].id||0});
const addAction=document.createElement('button');addAction.type='button';addAction.className='btn-quiet';addAction.dataset.addAction='true';addAction.textContent='+ Aktion';addAction.addEventListener('click',()=>{renderActionEditor(actions,{type:'alert',alert_id:alerts[0]&&alerts[0].id||0});setDirty(true)});
const remove=document.createElement('button');remove.type='button';remove.textContent='×';remove.setAttribute('aria-label','Variante entfernen');remove.addEventListener('click',()=>{row.remove();updateWeights();setDirty(true)});
row.append(weight,actions,addAction,remove);$('[data-choices]').append(row)}
function readActions(holder){return actionRows(holder).map(readAction)}
function readChoices(){return choiceRows().map(row=>({weight_pct:Number(row.querySelector('[data-choice-weight]').value),actions:readActions(row.querySelector('[data-choice-actions]'))}))}
function updateWeights(){const rows=choiceRows(),sum=rows.reduce((total,row)=>total+Number(row.querySelector('[data-choice-weight]').value||0),0),formula=rows.map(row=>String(Number(row.querySelector('[data-choice-weight]').value||0))).join(' + ');const status=$('[data-weight-status]');status.dataset.empty=String(rows.length===0);status.dataset.valid=String(rows.length===0||sum===100);$('[data-weight-sum]').textContent=rows.length?(formula+' = '+String(sum)):'Keine Varianten';doc.dispatchEvent(new CustomEvent('alertwerk:rules-dirty',{detail:{dirty:dirty,valid:validDraft()}}))}
function resetForm(){form.reset();$('#rule-id').value='';$('#revision').value='0';$('#name').value='';$('#cooldown').value='0';$('#priority').value='0';$('#cooldown-scope').value='rule';$('#tts-user-text').value='';$('#text-override').value='';conditions.replaceChildren();$('[data-always-actions]').replaceChildren();$('[data-choices]').replaceChildren();$('#conditions').closest('.rule-section').removeAttribute('hidden');$('#add-condition').hidden=false;$('#name').disabled=false;$('#rule-editor-title')&&($('#rule-editor-title').textContent='Neue Regel');const heading=$('[data-rule-editor-title]');if(heading)heading.textContent='Neue Regel';const revision=$('[data-rule-revision]');if(revision)revision.textContent='';$('#status').textContent='';renderActionEditor($('[data-always-actions]'),{type:'ignore',count_as:null});setDirty(false);updateChoiceSelect()}
function updateChoiceSelect(){const select=$('[data-force-choice]');select.replaceChildren();option(select,'','Zufällig wählen');for(let index=0;index<choiceRows().length;index++)option(select,index,'Variante '+String(index+1)+' ('+String(Number(choiceRows()[index].querySelector('[data-choice-weight]').value||0))+' %)');updateRuleTestAvailability()}
function ruleTestReady(){return !dirty&&Boolean(selectedRule&&selectedRule.id)&&JSON.stringify(readChoices())===JSON.stringify(selectedRule.choices||[])}
function updateRuleTestAvailability(){const listBusy=ruleListBusy(selectedType),check=$('[data-rule-check]'),hint=$('[data-rule-check-hint]');if(check)check.disabled=dirty||listBusy;if(hint)hint.textContent=dirty?'Speichere die Regel zuerst, um sie zu prüfen.':listBusy?'Regeln werden gerade aktualisiert.':'';const button=$('[data-rule-test-send]');if(button)button.disabled=!ruleTestReady()||ruleTestInFlight.has(String(selectedRule&&selectedRule.id||''))}
function ruleListBusy(eventType){return ruleMutationInFlight.has(eventType)||ruleMutationInFlight.has('save:'+eventType)}
function discardRuleDraft(){if(draftBase){const saved=structuredClone(draftBase);dirty=false;clearRulePreview();editRule(saved)}else resetNew()}
function editRule(rule){if(dirty&&selectedRule&&selectedRule.id===rule.id)return;if(dirty&&selectedRule&&selectedRule.id!==rule.id&&!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;draftGeneration++;clearRulePreview();selectedRule=rule;draftBase=structuredClone(rule);resetForm();$('#rule-id').value=String(rule.id);$('#revision').value=String(rule.revision);$('#name').value=rule.name;$('#priority').value=String(rule.priority);$('#cooldown').value=String(rule.cooldown_s);$('#cooldown-scope').value=rule.cooldown_scope;$('#tts-user-text').value=rule.tts_user_text==null?'':String(rule.tts_user_text);$('#text-override').value=rule.text_override||'';const heading=$('[data-rule-editor-title]');if(heading)heading.textContent='Regel „'+rule.name+'“';const revision=$('[data-rule-revision]');if(revision)revision.textContent='Revision '+String(rule.revision);conditions.replaceChildren();(rule.conditions&&rule.conditions.all||[]).forEach(addCondition);if(rule.is_fallback){$('#add-condition').hidden=true;$('#conditions').closest('.rule-section').setAttribute('hidden','')}else $('#conditions').closest('.rule-section').removeAttribute('hidden');renderActionList($('[data-always-actions]'),rule.always_actions||[]);for(const choice of rule.choices||[])addChoice(choice);updateChoiceSelect();setDirty(false);renderRules()}
function resetNew(){draftGeneration++;clearRulePreview();selectedRule=null;draftBase=null;resetForm();if(choiceRows().length===0)addChoice({weight_pct:100,actions:[{type:'alert',alert_id:alerts[0]&&alerts[0].id||0}]});updateChoiceSelect();renderRules()}
function actionText(rule){const names=(rule.always_actions||[]).map(actionSummary);const variant=(rule.choices||[]).map(choice=>String(choice.weight_pct)+' % '+(choice.actions||[]).map(actionSummary).join(' + '));return [...names,...variant].join(' · ')||'Keine Aktionen'}
function conditionText(rule){const items=(rule.conditions&&rule.conditions.all||[]).map(condition=>{const descriptor=(cfg.catalog[rule.event_type]||[]).find(item=>item.field===condition.field);const field=descriptor&&descriptor.label||'Bedingung';const value=descriptor&&descriptor.type==='id'?'Nutzer ausgewählt':Array.isArray(condition.value)?condition.value.length+' Werte':condition.value&&typeof condition.value==='object'?'Auswahl':String(condition.value);return field+' '+(labels[condition.op]||'ist')+' '+value});return items.length?items.join(' und '):'ohne zusätzliche Bedingungen'}
function renderRules(){const list=$('#rules');list.replaceChildren();const movable=rules.filter(rule=>!rule.is_fallback),listBusy=ruleListBusy(selectedType);for(const rule of rules){const row=document.createElement('article');row.className='rule-row'+(selectedRule&&selectedRule.id===rule.id?' is-selected':'')+(rule.is_fallback?' fallback-row':'');row.dataset.ruleId=String(rule.id);const drag=document.createElement('button');drag.type='button';drag.className='rule-edit';drag.textContent=rule.is_fallback?'':'⠿';drag.setAttribute('aria-label','Verschieben');drag.disabled=Boolean(rule.is_fallback)||listBusy;drag.addEventListener('keydown',event=>{if(!['ArrowUp','ArrowDown'].includes(event.key))return;void moveRule(rule,event.key==='ArrowUp'?-1:1);event.preventDefault()});row.append(drag);const switcher=document.createElement('button');switcher.type='button';switcher.className='rule-toggle';switcher.setAttribute('role','switch');switcher.setAttribute('aria-checked',String(Boolean(rule.enabled)));switcher.setAttribute('aria-label','Regel '+rule.name+' aktivieren');switcher.disabled=Boolean(rule.is_fallback)||listBusy;switcher.addEventListener('click',()=>void toggleRule(rule));row.append(switcher);const info=document.createElement('button');info.type='button';info.className='rule-info rule-edit';info.setAttribute('aria-label','Regel bearbeiten: '+rule.name);const title=document.createElement('strong');title.textContent=rule.is_fallback?'Sonst':rule.name;const sentence=document.createElement('span');sentence.className='rule-sentence';sentence.textContent=rule.is_fallback?'In allen anderen Fällen: '+actionText(rule)+'.':'Wenn '+conditionText(rule)+': '+actionText(rule)+'.';info.append(title,sentence);info.addEventListener('click',()=>editRule(rule));row.append(info);const tags=document.createElement('div');tags.className='rule-tags';if(rule.is_fallback){const chip=document.createElement('span');chip.className='chip fallback-lock';chip.textContent='fest';tags.append(chip)}else{if(rule.priority===1)addChip(tags,'Priorität hoch');if(rule.cooldown_s>0)addChip(tags,'Cooldown '+String(rule.cooldown_s)+' s');if((rule.always_actions||[]).some(action=>action.type==='topfi')||(rule.choices||[]).some(choice=>choice.actions.some(action=>action.type==='topfi')))addChip(tags,'Topfi');const edit=document.createElement('button');edit.type='button';edit.className='rule-edit';edit.textContent='Bearbeiten';edit.addEventListener('click',()=>editRule(rule));tags.append(edit);const up=document.createElement('button');up.type='button';up.className='rule-edit';up.textContent='↑';up.setAttribute('aria-label','Nach oben verschieben');up.disabled=movable.indexOf(rule)===0||listBusy;up.addEventListener('click',()=>void moveRule(rule,-1));tags.append(up);const down=document.createElement('button');down.type='button';down.className='rule-edit';down.textContent='↓';down.setAttribute('aria-label','Nach unten verschieben');down.disabled=movable.indexOf(rule)===movable.length-1||listBusy;down.addEventListener('click',()=>void moveRule(rule,1));tags.append(down);const remove=document.createElement('button');remove.type='button';remove.className='rule-edit';remove.textContent='Löschen';remove.setAttribute('aria-label','Regel löschen');remove.disabled=listBusy;remove.addEventListener('click',()=>void deleteRule(rule));tags.append(remove)}row.append(tags);list.append(row)}if(!rules.length){const empty=document.createElement('p');empty.className='muted';empty.textContent='Noch keine Regeln für diesen Ereignistyp.';list.append(empty)}}
function addChip(holder,text){const chip=document.createElement('span');chip.className='chip';chip.textContent=text;holder.append(chip)}
async function loadRules(preserveSelection=false){
const token=++loadToken,eventType=selectedType,selectedId=selectedRule&&selectedRule.id,draftAtStart=dirty?JSON.stringify(ruleBody()):null,generationAtStart=draftGeneration;
try{
const data=await request('/rules?event_type='+encodeURIComponent(eventType));
if(token!==loadToken||eventType!==selectedType)return;
rules=data.rules||[];$('#rules').removeAttribute('aria-busy');doc.dispatchEvent(new CustomEvent('alertwerk:rules-changed'));renderRules();
const currentRule=selectedId===null?null:rules.find(rule=>rule.id===selectedId);
const draftChanged=draftGeneration!==generationAtStart||(dirty&&JSON.stringify(ruleBody())!==draftAtStart);
if(preserveSelection&&currentRule&&!draftChanged){editRule(currentRule)}
else if(preserveSelection&&dirty&&!draftChanged){}
else if(!draftChanged){const active=rules.find(rule=>!rule.is_fallback)||rules.find(rule=>rule.is_fallback);if(active)editRule(active);else resetNew()}
void updateCounts()
}catch(error){if(token===loadToken&&eventType===selectedType){$('#rules').removeAttribute('aria-busy');$('#status').textContent=userMessage(error)}}
}
async function updateCounts(){
const token=++countsGeneration;
const results=await Promise.all(cfg.eventTypes.map(async event=>{try{const data=await request('/rules?event_type='+encodeURIComponent(event));return[event,(data.rules||[]).filter(rule=>rule.enabled).length]}catch{return[event,0]}}));
if(token!==countsGeneration)return;
const counts=Object.fromEntries(results);renderTabs(counts)}
async function loadAlerts(){
const token=++alertsGeneration;
try{
const data=await request('/alerts');
if(token!==alertsGeneration)return;
alerts=data.alerts||[];
for(const select of doc.querySelectorAll('[data-action-alert]')){const current=select.value;select.replaceChildren();option(select,'','Alert wählen');for(const alert of alerts)option(select,alert.id,alert.name);select.value=current}
for(const select of doc.querySelectorAll('[data-action="alert-id"]')){const current=select.value;select.replaceChildren();for(const alert of alerts)option(select,alert.id,alert.name);select.value=current}
renderRules()
}catch{if(token===alertsGeneration){} }
}
function updateChoicesAndActions(){updateChoiceSelect();renderRules();updateWeights()}
function ruleBody(){const tts=$('#tts-user-text').value;return{event_type:selectedType,name:$('#name').value.trim(),enabled:selectedRule?Boolean(selectedRule.enabled):true,priority:Number($('#priority').value),conditions:{v:1,all:readConditions()},text_override:$('#text-override').value||null,cooldown_s:Number($('#cooldown').value),cooldown_scope:$('#cooldown-scope').value,tts_user_text:tts===''?null:tts==='true',always_actions:readActions($('[data-always-actions]')),choices:readChoices(),expected_revision:Number($('#revision').value),...(draftBase?{expected_record_id:draftBase.record_id}:{})}}
async function saveRule(){
if(!dirty)return;
if(!validDraft()){const status=$('[data-weight-status]');status.focus&&status.focus();return}
if(!$('#name').value.trim()){const field=$('#name');field.focus();field.setAttribute('aria-invalid','true');return}
const body=ruleBody(),submitted=JSON.stringify(body),id=$('#rule-id').value,generation=draftGeneration,eventType=selectedType;
const saveKey=id?'saved:'+id:'draft:'+generation;
if(ruleSaveInFlight.has(saveKey)||ruleListBusy(eventType))return;
ruleSaveInFlight.add(saveKey);ruleMutationInFlight.add('save:'+eventType);renderRules();
try{
const saved=await request(id?'/rules/'+id:'/rules',id?'PUT':'POST',body);
let refreshedRules=null;
try{const data=await request('/rules?event_type='+encodeURIComponent(eventType));refreshedRules=data.rules||[]}catch{}
if(!refreshedRules){refreshedRules=eventType===selectedType?rules.slice():[];const index=refreshedRules.findIndex(rule=>rule.id===saved.id);if(index>=0)refreshedRules[index]=saved;else{const fallbackIndex=refreshedRules.findIndex(rule=>rule.is_fallback);const position=Number.isSafeInteger(saved.position)?Math.max(0,Math.min(saved.position,refreshedRules.length)):fallbackIndex<0?refreshedRules.length:fallbackIndex;refreshedRules.splice(position,0,saved)}}
else{const index=refreshedRules.findIndex(rule=>rule.id===saved.id);if(index>=0){if((refreshedRules[index].revision||0)<=(saved.revision||0))refreshedRules[index]=saved}else{const fallbackIndex=refreshedRules.findIndex(rule=>rule.is_fallback);const position=Number.isSafeInteger(saved.position)?Math.max(0,Math.min(saved.position,refreshedRules.length)):fallbackIndex<0?refreshedRules.length:fallbackIndex;refreshedRules.splice(position,0,saved)}}
if(selectedType===eventType){rules=refreshedRules;renderRules()}
doc.dispatchEvent(new CustomEvent('alertwerk:rules-changed'));void updateCounts();
if(generation===draftGeneration&&selectedType===eventType){const changed=JSON.stringify(ruleBody())!==submitted;selectedRule=saved;draftBase=structuredClone(saved);$('#rule-id').value=String(saved.id);$('#revision').value=String(saved.revision);const revision=$('[data-rule-revision]');if(revision)revision.textContent='Revision '+String(saved.revision);$('#status').textContent='';if(changed){setDirty(true);renderRules()}else{setDirty(false);editRule(saved)}}
const toast=$('[data-toast]');if(toast){toast.textContent='Regel gespeichert.';toast.dataset.kind='status';toast.hidden=false;setTimeout(()=>toast.hidden=true,3500)}
}catch(error){if(generation===draftGeneration&&selectedType===eventType)$('#status').textContent=userMessage(error)}
finally{ruleSaveInFlight.delete(saveKey);ruleMutationInFlight.delete('save:'+eventType);if(selectedType===eventType)renderRules();updateRuleTestAvailability()}
}
function makeRuleTemplate(kind){if(kind==='Stammraider'&&selectedType!=='channel.raid'||kind==='Erster Sub'&&selectedType!=='channel.subscribe')return;resetNew();const name=$('#name');if(kind==='Bot-Schutz'){name.value='Bot-Schutz';addCondition({field:'ctx.blocked',op:'eq',value:true});renderActionList($('[data-always-actions]'),[{type:'ignore',count_as:null}]);$('[data-choices]').replaceChildren()}else if(kind==='Erster Sub'){name.value='Erster Sub';addCondition({field:'ctx.first_sub',op:'eq',value:true})}else{name.value='Stammraider';addCondition({field:'twitch.viewers',op:'gte',value:10})}setDirty(true);const menu=$('[data-rule-template-menu]');if(menu)menu.hidden=true}
async function moveRule(rule,offset){
const eventType=selectedType;if(ruleListBusy(eventType))return;
const movable=rules.filter(item=>!item.is_fallback),index=movable.findIndex(item=>item.id===rule.id),target=index+offset;if(target<0||target>=movable.length)return;
const reordered=movable.slice();[reordered[index],reordered[target]]=[reordered[target],reordered[index]];
const expected_revisions={},expected_record_ids={};for(const item of rules){expected_revisions[String(item.id)]=item.revision;expected_record_ids[String(item.id)]=item.record_id}
const selectedId=selectedRule&&selectedRule.id,generation=draftGeneration;
ruleMutationInFlight.add(eventType);renderRules();
try{const data=await request('/rules/reorder','POST',{event_type:eventType,ids:reordered.map(item=>item.id),expected_revisions,expected_record_ids});if(selectedType!==eventType)return;rules=data.rules||reordered;renderRules();
if(selectedRule&&selectedRule.id===selectedId&&draftGeneration===generation){const updated=rules.find(item=>item.id===selectedId);if(updated){selectedRule=updated;draftBase=structuredClone(updated);$('#revision').value=String(updated.revision);const revision=$('[data-rule-revision]');if(revision)revision.textContent='Revision '+String(updated.revision);updateRuleTestAvailability()}}
}catch(error){if(selectedType===eventType)$('#status').textContent=userMessage(error)}
finally{ruleMutationInFlight.delete(eventType);if(selectedType===eventType)renderRules()}
}
async function toggleRule(rule){
const eventType=selectedType;if(ruleListBusy(eventType))return;
if(dirty){if(!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;discardRuleDraft()}
const body={...rule,event_type:eventType,enabled:!rule.enabled,expected_revision:rule.revision,expected_record_id:rule.record_id};delete body.id;delete body.record_id;delete body.position;delete body.is_fallback;delete body.needs_remote;delete body.updated_at;delete body.revision;
ruleMutationInFlight.add(eventType);renderRules();
try{await request('/rules/'+rule.id,'PUT',body);if(selectedType===eventType)await loadRules(true)}catch(error){if(selectedType===eventType)$('#status').textContent=userMessage(error)}
finally{ruleMutationInFlight.delete(eventType);if(selectedType===eventType)renderRules()}
}
async function deleteRule(rule){
const eventType=selectedType;if(rule.is_fallback||ruleListBusy(eventType))return;
if(!confirm('Regel „'+rule.name+'“ löschen?'))return;
if(dirty){if(!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;discardRuleDraft()}
ruleMutationInFlight.add(eventType);renderRules();
try{await request('/rules/'+rule.id,'DELETE',{expected_revision:rule.revision,expected_record_id:rule.record_id});if(selectedType===eventType)await loadRules(true)}catch(error){if(selectedType===eventType)$('#status').textContent=userMessage(error)}
finally{ruleMutationInFlight.delete(eventType);if(selectedType===eventType)renderRules()}
}
async function checkRule(){
if(!selectedRule||!selectedRule.id){$('#status').textContent='Speichere die Regel zuerst, um sie zu prüfen.';return}
clearRulePreview();
const ruleId=selectedRule.id,eventType=selectedType,generation=draftGeneration,token=previewGeneration,rule=selectedRule;
try{
const choice=$('[data-force-choice]').value,body=choice===''?{}:{force_choice:Number(choice)};
const result=await request('/rules/'+ruleId+'/preview','POST',body);
if(token!==previewGeneration||selectedType!==eventType||draftGeneration!==generation||selectedRule&&selectedRule.id!==ruleId||dirty)return;
previewData=result;
const results=$('[data-rule-results]');results.replaceChildren();
result.conditions.forEach((item,index)=>{const line=document.createElement('div');line.className='condition-result';const descriptor=(cfg.catalog[eventType]||[]).find(entry=>entry.field===item.field);const text=document.createElement('span');text.textContent=descriptor&&descriptor.label||'Bedingung '+String(index+1);const value=document.createElement('strong');value.textContent=item.matched?'wahr':'falsch';value.dataset.match=String(item.matched);line.append(text,value);results.append(line)});
const caption=$('[data-sidebar-caption]');if(caption){rulePreviewCaption=caption.textContent||'';caption.textContent=result.text||'Keine passende Variante'}
$('#status').textContent=result.matched?'Regel passt auf das Testereignis.':'Mindestens eine Bedingung trifft nicht zu.'
}catch(error){if(token===previewGeneration&&selectedType===eventType&&draftGeneration===generation)$('#status').textContent=userMessage(error)}
}
function ruleTestFields(){
const fields={};
for(const condition of selectedRule&&selectedRule.conditions&&selectedRule.conditions.all||[]){
if(!condition.field.startsWith('twitch.'))continue;
const descriptor=(cfg.catalog[selectedType]||[]).find(item=>item.field===condition.field);
let value=condition.value;
if(Array.isArray(value))value=value[0]??'';
if(condition.op==='neq')value=typeof value==='number'?value+1:String(value)==='Preview'?'Preview 2':'Preview';
else if(condition.op==='gte'&&Number.isFinite(Number(value)))value=Number(value);
else if(condition.op==='lte'&&Number.isFinite(Number(value)))value=Number(value);
else if(condition.op==='between'&&Array.isArray(condition.value)){const low=Number(condition.value[0]),high=Number(condition.value[1]);value=Math.min(Math.floor(high),Math.max(Math.ceil(low),Math.ceil(low)))}
else if(condition.op==='in'&&Array.isArray(condition.value))value=condition.value[0]??'';
else if(condition.op==='nin')value=descriptor&&descriptor.type==='int'?999:'Preview';
else if(condition.op==='contains')value=String(value||'Preview');
fields[condition.field.slice(7)]=value
}
return fields
}
async function sendRuleTest(){
if(!ruleTestReady()){updateRuleTestAvailability();$('#status').textContent='Speichere die Regel und ihre Varianten zuerst, um diesen Test zu senden.';return}
const ruleId=selectedRule.id,key=String(ruleId);if(ruleTestInFlight.has(key))return;
const selected=$('[data-force-choice]').value,body={type:selectedType,fields:ruleTestFields(),run_fx:$('[data-run-actions]').checked};body.force_rule_id=ruleId;if(selected!=='')body.force_choice=Number(selected);
if(body.run_fx&&!confirm('Die Aktionen können echte Nebenwirkungen auslösen. Test senden?'))return;
ruleTestInFlight.add(key);updateRuleTestAvailability();
try{await request('/test','POST',body);const toast=$('[data-toast]');if(toast){toast.textContent='Test gesendet.';toast.dataset.kind='status';toast.hidden=false;setTimeout(()=>toast.hidden=true,3500)}}
catch(error){if(selectedRule&&selectedRule.id===ruleId)$('#status').textContent=userMessage(error)}
finally{ruleTestInFlight.delete(key);updateRuleTestAvailability()}
}
for(const event of cfg.eventTypes)option(type,event,eventLabel(event));type.value=selectedType;renderTabs({});
$('#add-condition').addEventListener('click',()=>{addCondition();setDirty(true)});$('[data-new-rule]').addEventListener('click',()=>{if(dirty&&!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;resetNew()});$('[data-rule-template]').addEventListener('click',()=>{if(dirty&&!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;const menu=$('[data-rule-template-menu]');if(menu)menu.hidden=!menu.hidden;else makeRuleTemplate('Stammraider')});
for(const button of doc.querySelectorAll('[data-template-kind]'))button.addEventListener('click',()=>{if(dirty&&!confirm('Ungespeicherte Regeländerungen verwerfen?'))return;makeRuleTemplate(button.dataset.templateKind)});
$('[data-add-always]').addEventListener('click',()=>{renderActionEditor($('[data-always-actions]'),{type:'alert',alert_id:alerts[0]&&alerts[0].id||0});setDirty(true)});$('[data-add-choice]').addEventListener('click',()=>{addChoice({weight_pct:0,actions:[{type:'alert',alert_id:alerts[0]&&alerts[0].id||0}]});updateChoicesAndActions();setDirty(true)});$('[data-balance-weights]').addEventListener('click',()=>{const rows=choiceRows();if(!rows.length)return;const before=rows.slice(0,-1).reduce((sum,row)=>sum+Number(row.querySelector('[data-choice-weight]').value||0),0);rows[rows.length-1].querySelector('[data-choice-weight]').value=String(Math.max(0,100-before));updateWeights();updateChoiceSelect();setDirty(true)});
form.addEventListener('input',event=>{if(event.target.matches('input,select,textarea'))setDirty(true)});form.addEventListener('change',event=>{if(event.target.matches('input,select,textarea')){setDirty(true);updateWeights();updateChoiceSelect()}});form.addEventListener('submit',event=>{event.preventDefault()});$('[data-rule-check]').addEventListener('click',()=>void checkRule());$('[data-rule-test-send]').addEventListener('click',()=>void sendRuleTest());doc.addEventListener('alertwerk:alerts-changed',()=>void loadAlerts());doc.addEventListener('alertwerk:save-rules',()=>void saveRule());doc.addEventListener('alertwerk:discard-rules',discardRuleDraft);
request('/alerts').then(data=>{alerts=data.alerts||[];resetNew();return loadRules()}).catch(()=>{resetNew();void loadRules()});
})();
</script><script>${settingsPageClientScript()}</script><script>${compositionEditorClientScript()}</script></body></html>`;
  return markup.replace(/<(script|style)(?=[\s>])/gu, `<$1 nonce="${nonce}"`);
}

export function renderRulesLoginPage(): string {
  return `<!doctype html><html lang="de"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Alertwerk Regeln</title><body><main><h1>Regeln bearbeiten</h1><p>Melde dich an, um die Regeln dieses Kanals zu verwalten.</p><a href="/auth/login">Mit Twitch anmelden</a></main></body></html>`;
}

export function validSettingsChannelId(value: string): value is string { return /^[0-9]{1,25}$/u.test(value); }
export function isRulesEventType(value: string): value is EventType { return EVENT_TYPES.includes(value as EventType); }

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/gu, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" })[character]!);
}
