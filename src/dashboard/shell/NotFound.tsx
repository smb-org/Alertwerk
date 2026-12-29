import { Logo } from "./Logo";

export function NotFound() {
  return <main className="ch-gate">
    <div className="ch-gate-box">
      <div className="global-brand"><Logo size={24} /><strong>Alertwerk</strong></div>
      <h1>Kanal nicht gefunden</h1>
      <p>Dieser Kanal ist für dein Konto nicht verfügbar.</p>
      <a className="ch-primary" href="/channels">Kanäle</a>
    </div>
  </main>;
}
