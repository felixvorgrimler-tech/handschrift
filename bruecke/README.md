# Handschrift-Brücke (Heimserver)

Damit Claude-Fenster und KI-Lasso der App über dein **Claude-Abo** laufen statt über einen API-Schlüssel.
Die App schickt den Ausschnitt an diesen kleinen Dienst auf deinem Heimserver, der gibt ihn an
**Claude Code** weiter (angemeldet mit deinem Claude-Konto) und schickt die Antwort zurück.

## Einmal einrichten (Linux)

1. **Claude Code** installieren und anmelden:
   `curl -fsSL https://claude.ai/install.sh | bash`, dann einmal `claude` starten und mit deinem Claude-Konto anmelden.
2. **Tailscale** auf Server und Tablet (gleiches Konto). In der Tailscale-Verwaltung unter *DNS* „HTTPS Certificates“ einschalten.
3. Diesen Ordner auf den Server kopieren und darin `bash installieren.sh` ausführen.
   Das richtet den Dienst ein (startet automatisch mit dem Server) und zeigt **Adresse** und **Schlüssel**.
4. `sudo tailscale serve --bg 8787` (macht den Dienst unter `https://<server>.<tailnet>.ts.net` erreichbar, nur für deine Geräte).
5. In der App: Einstellungen → „Claude fragen“ → Heimserver-Adresse und Schlüssel eintragen → „Verbindung prüfen“.

## Sicherheit

- Der Dienst hört nur auf `127.0.0.1`; von außen nur über Tailscale.
- Jede Anfrage braucht den Schlüssel aus `~/.config/handschrift-bruecke/schluessel` (neuer Schlüssel: Datei löschen, Dienst neu starten).
- Claude Code läuft eingeschränkt: nur das Lese-Werkzeug für das Bild, keine Befehle, keine MCP-Server. Internet (WebSearch/WebFetch) nur im Modus „foto“ (echtes Foto suchen).

## Nützlich

- Status / Protokoll: `systemctl --user status handschrift-bruecke`, `journalctl --user -u handschrift-bruecke -f`
- Anderes Modell: in der Dienst-Datei `Environment=CLAUDE_MODEL=opus` ergänzen, dann `systemctl --user daemon-reload && systemctl --user restart handschrift-bruecke`

## YouTube-Zusammenfassungen

Die App schickt einen YouTube-Link an `/youtube`; der Server holt die Untertitel mit `yt-dlp` (keine Videodatei).

```
pipx install yt-dlp        # oder: sudo apt install yt-dlp
pipx upgrade yt-dlp        # ab und zu aktualisieren, YouTube ändert sich oft
```

## Google dauerhaft angemeldet

Damit die App (Sicherung, Kalender) nie mehr nach der Google-Anmeldung fragt, bewahrt der Server einen Google-Zugang auf
(`~/.config/handschrift-bruecke/google.json`, nur für dich lesbar).

1. Google Cloud Console → das Projekt der Handschrift-App → APIs & Dienste → Anmeldedaten → den **Web-Client** öffnen.
2. Unter „Autorisierte Weiterleitungs-URIs“ eintragen: `https://<dein-server>.<tailnet>.ts.net/google/callback`
3. In der Android-App: Einstellungen → „Google dauerhaft angemeldet“ → Client-ID und Client-Geheimnis eingeben → „Mit Google verbinden“ → im Browser anmelden → „Prüfen“.

Abmelden: Datei `google.json` löschen und unter myaccount.google.com → Sicherheit → Drittanbieter-Zugriff den Zugang entfernen.
