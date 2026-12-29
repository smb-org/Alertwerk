/** Error pages of the sign-in routes the browser opens itself. Only fixed texts: nothing from the request is shown. */

const TEXTS = new Map<string, readonly [title: string, text: string]>([
  ["oauth_denied", ["Anmeldung abgebrochen", "Du hast den Zugriff bei Twitch nicht bestätigt."]],
  ["invalid_oauth_state", ["Anmeldung abgelaufen",
    "Dieser Anmeldevorgang ist abgelaufen oder wurde schon verwendet. Starte ihn neu."]],
  ["invalid_oauth_callback", ["Anmeldung unvollständig", "Die Rückmeldung von Twitch war unvollständig."]],
  ["invalid_twitch_identity", ["Konto nicht bestätigt", "Twitch hat dein Konto nicht bestätigt."]],
  ["twitch_auth_failed", ["Twitch antwortet nicht",
    "Die Anmeldung bei Twitch ist fehlgeschlagen. Versuche es in ein paar Minuten noch einmal."]],
  ["unauthorized", ["Bitte zuerst anmelden", "Deine Sitzung fehlt oder ist abgelaufen."]],
  ["forbidden", ["Keine Berechtigung", "Nur das Konto des Kanals selbst kann Alertwerk dafür autorisieren."]],
  ["oauth_account_mismatch", ["Falsches Twitch-Konto",
    "Melde dich bei Twitch mit dem Konto des Kanals an, den du autorisieren willst."]],
  ["oauth_session_changed", ["Sitzung geändert",
    "Deine Sitzung hat sich während der Autorisierung geändert. Melde dich neu an."]],
  ["missing_oauth_scopes", ["Berechtigungen fehlen",
    "Alertwerk braucht alle angefragten Berechtigungen. Autorisiere den Kanal noch einmal."]],
  ["active_channel_limit", ["Kein Platz frei", "Es sind schon so viele Kanäle aktiv, wie möglich sind."]],
  ["eventsub_reconcile_superseded", ["Gleichzeitige Anmeldung",
    "Eine zweite Anmeldung lief zur selben Zeit. Starte die Anmeldung noch einmal."]]
]);

export function authErrorPage(error: string, status: number, clearCookie?: string): Response {
  const [title, text] = TEXTS.get(error) ?? (status >= 500
    ? ["Anmeldung gerade nicht möglich", "Versuche es später noch einmal."]
    : ["Anmeldung fehlgeschlagen", "Starte die Anmeldung noch einmal."]);
  const body = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} · Alertwerk</title>
<link rel="icon" type="image/svg+xml" href="/favicon.svg">
<style>
:root{color-scheme:dark}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;box-sizing:border-box;background:#10201f;color:#f1f5ee;font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:28rem;box-sizing:border-box;padding:24px;background:#182c2b;border:1px solid #35514e;border-radius:8px}
h1{margin:0 0 8px;font-size:1.375rem;line-height:1.3}
p{margin:0 0 24px;color:#a3b8b2}
nav{display:flex;flex-wrap:wrap;gap:12px}
a{display:inline-flex;align-items:center;min-height:44px;padding:0 16px;border:1px solid #6b918b;border-radius:6px;color:#f1f5ee;text-decoration:none;font-weight:600}
a:first-child{background:#ffc93c;border-color:#ffc93c;color:#10201f}
a:focus-visible{outline:2px solid #ffc93c;outline-offset:2px}
</style>
</head>
<body>
<main>
<h1>${title}</h1>
<p>${text}</p>
<nav><a href="/auth/login">Mit Twitch anmelden</a><a href="/channels">Zur Kanalübersicht</a></nav>
</main>
</body>
</html>`;
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Content-Type": "text/html; charset=utf-8",
    "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; " +
      "frame-ancestors 'none'",
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff"
  });
  if (clearCookie) headers.set("Set-Cookie", clearCookie);
  return new Response(body, { status, headers });
}
