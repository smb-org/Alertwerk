import { Logo } from "./Logo";

export function LoginScreen() {
  return <main className="ch-gate login-screen">
    <div className="ch-gate-box">
      <div className="global-brand"><Logo size={24} /><strong>Alertwerk</strong></div>
      <h1>Anmelden</h1>
      <p>Melde dich mit Twitch an, um Alerts, Regeln und Overlay deines Kanals zu verwalten.</p>
      <a className="ch-primary" href="/auth/login">Mit Twitch anmelden</a>
    </div>
  </main>;
}
