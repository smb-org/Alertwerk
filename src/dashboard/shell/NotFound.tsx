export function NotFound() {
  return <main className="channel-picker-main">
    <h1>Kanal nicht gefunden</h1>
    <p className="panel-intro">Dieser Kanal ist für dein Konto nicht verfügbar.</p>
    <a className="channel-action" href="/channels">Kanäle</a>
  </main>;
}
