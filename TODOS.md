# TODO

## P1: Topfi-Liveprobe vor dem Streambetrieb

- **What:** Gegen den echten Topfi-Dienst und in OBS die vier angebotenen Event-Typen, Cheer-Ablehnung, `after_busy`-Verhalten, `accepted`-Meldung, Einbettungsfreigabe, Autoplay/Ton, WAF-Antworten und reale Latenzen prüfen.
- **Why:** Worker- und Browsertests verwenden ausschließlich Fetch-Fixtures und Playwright-Routen. Maßgeblich ist Topfi-Vertrag 1.0.0-entwurf.3; die echte Implementierung und OBS-Wiedergabe sind damit nicht belegt.
- **Gate:** Zulässige Origins und Einbettungsfreigabe sind gesetzt; Cheer liefert die erwartete eindeutige Ablehnung; unklare Antworten oder lange Latenzen verursachen keinen gleichzeitigen lokalen Alert; OBS spielt den Widget-Ton.
- **Depends on:** Die übrigen Alertwerk-Scheiben laufen; echte Probe getrennt von automatisierten Tests.

## P2: Weitere TTS-Anbieter hinter `speak()`

- **What:** Azure, ElevenLabs und Workers AI als Anbieter hinter derselben `speak()`-Schnittstelle ergänzen.
- **Why:** Google TTS bleibt bis zum Demo der einzige Anbieter; weitere Stimmen und Ausweichmöglichkeiten kommen danach.
- **Pros:** Einheitlicher Aufrufpfad, mehrere Stimmen und Anbieteroptionen.
- **Cons:** Mehr Provider-Konfiguration, Secrets, Kosten- und Audioqualitätstests.
- **Context:** Entscheidung D7; der L0- und Demo-Schnitt verwendet Google TTS.
- **Depends on:** `speak()`-Schnittstelle und bestehender Google-TTS-Pfad.
