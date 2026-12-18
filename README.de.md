[Українська](README.md) · [English](README.en.md) · **Deutsch**

# trello-mcp

Ein entfernter MCP-Server für Trello, der sich als eigener Connector mit claude.ai verbindet
(Adresse: `https://<Ihre Domain>/mcp`). Er arbeitet über die Trello-REST-API mit einem Benutzer-Token
und sieht daher **alle Boards, zu denen das Konto eingeladen ist, auch Gast-Boards**. Der offizielle
Trello-Connector verlangt eine workspaceId und funktioniert mit Gast-Boards nicht.

**Für den eigenen Betrieb genügen der einfachste VPS (ab 512 MB RAM) und eine Domain oder Subdomain, die darauf zeigt.**
Die Installation ist ein einziger Befehl — siehe [Installation auf einem neuen Server](#installation-auf-einem-neuen-server).

## Verbinden (einmalig)

Die Befehle `npm run server:*` unten sind auf den Server des Autors eingestellt; für den eigenen siehe „Installation auf einem neuen Server“.

1. **API Key.** Mit dem (Gast-)Trello-Konto <https://trello.com/power-ups/admin> öffnen,
   ein Power-Up anlegen (dafür genügt ein beliebiger eigener Workspace, auch ein kostenloser)
   und auf dem Tab *API key* den Schlüssel kopieren (32 Zeichen).
2. **Schlüssel und Token auf den Server:**
   ```bash
   npm run server:set-trello
   ```
   Das Skript fragt nach dem Schlüssel und gibt einen Link `trello.com/1/authorize?...` aus — öffnen,
   *Allow* klicken und den Token einfügen (die Eingabe ist unsichtbar). Das Paar wird bei Trello geprüft,
   in `.env` auf dem Server geschrieben, und der Container startet neu.
3. **Anmeldepasswort des Connectors:**
   ```bash
   npm run server:password
   ```
4. **claude.ai → Settings → Connectors → Add custom connector**, URL `https://trello.example.com/mcp`.
   Auf der Anmeldeseite — das Passwort aus Schritt 3. Das Häkchen für Änderungen an Boards schaltet
   die Schreibwerkzeuge frei; ohne es liest der Connector nur.

## Werkzeuge

| Lesen | Schreiben (Scope `trello:write`) |
| --- | --- |
| `whoami` — Konto und Zugriffsstatus | `create_card` — Karte in einer Liste |
| `list_boards` — Boards, auch Gast-Boards | `update_card` — Felder, Labels, Mitglieder, Verschieben, Archiv |
| `get_board` — Listen, Labels, Mitglieder | `add_comment` — Kommentar |
| `list_cards` — Karten mit Filtern | `add_checklist_items` — Punkte (die Checkliste wird bei Bedarf angelegt) |
| `get_my_cards` — meine Karten | `update_checklist_item` — erledigt / Text |
| `get_card` — vollständige Karte mit Kommentaren | `create_list` — neue Spalte |
| `search` — Suche (Trello-Operatoren) | |
| `get_board_activity` — letzte Ereignisse | |

Ein Board lässt sich per id, shortLink, Link oder Name angeben; eine Karte per id, shortLink oder Link.
Listen, Labels und Mitglieder — mit den Namen aus `get_board`. Löschen gibt es absichtlich nicht: Archivieren über `update_card`.

## Einstellungen (`.env`)

Die vollständige Liste steht in `.env.example`. Das Wichtigste:

| Variable | Wirkung |
| --- | --- |
| `TRELLO_API_KEY`, `TRELLO_TOKEN` | Zugriff auf Trello; ohne sie läuft der Server, die Werkzeuge melden aber einen Fehler |
| `TRELLO_ALLOWED_BOARDS` | Server auf eine Liste von Boards beschränken (id / shortLink / URL, durch Komma getrennt) |
| `TRELLO_WRITE_ENABLED` | Schreibwerkzeuge erlauben (plus Häkchen bei der Anmeldung) |
| `TRELLO_WRITE_MAX_PER_HOUR` | Schutz vor Massenänderungen, Standard 100 |
| `OAUTH_PASSWORD` | Passwort zur Bestätigung der Connector-Anmeldung |
| `LOG_LEVEL` | `debug` / `info` / `warn` / `error`, ohne Codeänderung |

## Logs

JSON-Zeilen (pino) in `logs/out.jsonl` auf dem Server und in `docker logs trello-mcp`. Jede Zeile hat
`time`, `level`, `module`, `msg` und innerhalb einer Anfrage `traceId` / `requestId` / `spanId`.
`traceId` stammt aus `traceparent` oder `X-Request-Id` und wird in der Antwort zurückgegeben (`x-trace-id`).
Anfragen an Trello erscheinen als `trello.request` mit Route, Status und Dauer.
Board-Inhalte, Schlüssel, Token und Passwörter gelangen nicht ins Log.

```bash
npm run server:logs     # live
npm run state           # Überblick: Version, healthz, Fehler der letzten Stunde
```

## Entwicklung

- VSCode: **F5** — „lokaler Server (.env.local)“ oder „Trello-Schlüssel und -Token prüfen“;
  **Strg+Umschalt+B** — Typprüfung; *Tasks: Run Task → auf den VPS ausrollen*.
- `.env.local` (nicht eingecheckt) — lokale Einstellungen, `PUBLIC_URL=http://localhost:6040`.
- `npm run deploy` — typecheck, `git push deploy main`; auf dem Server baut der Hook das Image,
  ersetzt den Container und prüft `/healthz`, bei einem Fehler kehrt er zum vorherigen Commit zurück.

## Server

Docker-Container `trello-mcp` (Port 127.0.0.1:6040, schreibgeschütztes Dateisystem, ohne Privilegien),
nginx-vhost `trello.example.com` in einer eigenen Datei, Let's-Encrypt-Zertifikat (webroot).
Verzeichnis `~/trello-mcp`: `.env` (0600), `data/` (OAuth-Clients und Token-Hashes), `logs/`.

## Installation auf einem neuen Server

Was Sie brauchen:

- den einfachsten VPS mit Ubuntu 22.04 / 24.04, ab 512 MB RAM;
- eine Domain oder Subdomain, die auf die IP des Servers zeigt;
- Trello-Schlüssel und -Token — das Skript zeigt, wo es sie gibt, und prüft sie selbst.

> **Wichtig.** Ein Trello-Token gewährt Zugriff auf alle Boards des Kontos, auch auf Gast-Boards. Wer Zugang zum Server
> hat oder das Anmeldepasswort des Connectors kennt, sieht diese Boards (und ändert sie bei eingeschaltetem Schreiben).
> Installieren Sie den Server nur dort, wo Sie selbst die Kontrolle haben.

Melden Sie sich auf dem Server als normaler Benutzer an (nicht root — gibt es nur root, sagt das Skript, was zu tun ist)
und führen Sie aus:

```bash
bash <(curl -fsSL https://github.com/yuri-mish/trello-mcp-server/raw/main/install.sh)
```

Das Skript fragt nach Domain sowie Trello-Schlüssel und -Token und erledigt den Rest selbst. Am Ende zeigt es
Connector-Adresse und Passwort — diese in claude.ai eintragen: **Settings → Connectors → Add custom connector**.

Derselbe Befehl erneut ausgeführt aktualisiert den Server auf die neueste Version; die Einstellungen bleiben erhalten.

## Automatischer Deploy per `git push` (optional)

So wird der Server des Autors aktualisiert (`npm run deploy`). Auf dem eigenen Server einrichten:

```bash
# auf dem Server
git init --bare ~/repos/trello-mcp.git
cp ~/trello-mcp/deploy/post-receive ~/repos/trello-mcp.git/hooks/
chmod +x ~/repos/trello-mcp.git/hooks/post-receive
nano ~/repos/trello-mcp.git/hooks/post-receive     # eigene GIT_REPO, WORK und HEALTH_URL
# auf dem Arbeitsrechner
git remote add deploy <benutzer>@<server>:repos/trello-mcp.git
```

Der Hook baut das Image, ersetzt den Container, prüft `/healthz` und kehrt bei einem Fehler
selbst zur vorherigen Version zurück.
