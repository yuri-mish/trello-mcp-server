[Українська](README.md) · **English** · [Deutsch](README.de.md)

# trello-mcp

A remote MCP server for Trello that connects to claude.ai as a custom connector
(URL: `https://<your domain>/mcp`). It works through the Trello REST API with a user token,
so it sees **every board the account is invited to, guest boards included**. The official
Trello connector requires a workspaceId and does not work with guest boards.

**To run your own, all you need is the cheapest VPS (512 MB of RAM or more) and a domain or subdomain pointing to it.**
It installs with one command — see [Installing on a new server](#installing-on-a-new-server).

## Connecting (one time)

The `npm run server:*` commands below are set up for the author's server; for your own, see "Installing on a new server".

1. **API Key.** Logged in as the (guest) Trello account, open <https://trello.com/power-ups/admin>,
   create a Power-Up (any workspace of your own will do — a free one is fine)
   and copy the key from the *API key* tab (32 characters).
2. **Key and token to the server:**
   ```bash
   npm run server:set-trello
   ```
   The script asks for the key and prints a `trello.com/1/authorize?...` link — open it,
   press *Allow* and paste the token (input is hidden). The pair is checked against Trello,
   written to `.env` on the server, and the container restarts.
3. **Connector login password:**
   ```bash
   npm run server:password
   ```
4. **claude.ai → Settings → Connectors → Add custom connector**, URL `https://trello.example.com/mcp`.
   On the login page — the password from step 3. The "also allow changing boards" checkbox enables
   the write tools; without it the connector is read-only.

## Tools

| Read | Write (scope `trello:write`) |
| --- | --- |
| `whoami` — account and access state | `create_card` — card in a list |
| `list_boards` — boards, guest ones included | `update_card` — fields, labels, members, move, archive |
| `get_board` — lists, labels, members | `add_comment` — comment |
| `list_cards` — cards with filters | `add_checklist_items` — items (the checklist is created if needed) |
| `get_my_cards` — my cards | `update_checklist_item` — done / text |
| `get_card` — full card with comments | `create_list` — new column |
| `search` — search (Trello operators) | |
| `get_board_activity` — recent events | |

A board can be given by id, shortLink, URL or name; a card by id, shortLink or URL.
Lists, labels and members — by the names from `get_board`. There is deliberately no delete: archive via `update_card`.

## Configuration (`.env`)

The full list is in `.env.example`. The main ones:

| Variable | What it does |
| --- | --- |
| `TRELLO_API_KEY`, `TRELLO_TOKEN` | Trello access; without them the server runs but the tools return an error |
| `TRELLO_ALLOWED_BOARDS` | limit the server to a list of boards (id / shortLink / URL, comma-separated) |
| `TRELLO_WRITE_ENABLED` | allow the write tools (plus the checkbox at login) |
| `TRELLO_WRITE_MAX_PER_HOUR` | safeguard against mass changes, 100 by default |
| `OAUTH_PASSWORD` | password that confirms the connector login |
| `LOG_LEVEL` | `debug` / `info` / `warn` / `error`, no code changes |

## Logs

JSON lines (pino) in `logs/out.jsonl` on the server and in `docker logs trello-mcp`. Every line has
`time`, `level`, `module`, `msg`, and within a request — `traceId` / `requestId` / `spanId`.
`traceId` comes from `traceparent` or `X-Request-Id` and is returned in the response (`x-trace-id`).
Trello requests are logged as `trello.request` with route, status and duration.
Board contents, key, token and passwords never reach the logs.

```bash
npm run server:logs     # live
npm run state           # summary: version, healthz, errors in the last hour
```

## Development

- VSCode: **F5** — "local server (.env.local)" or "check Trello key and token";
  **Ctrl+Shift+B** — type check; *Tasks: Run Task → deploy to VPS*.
- `.env.local` (not committed) — local settings, `PUBLIC_URL=http://localhost:6040`.
- `npm run deploy` — typecheck, `git push deploy main`; on the server the hook builds the image,
  replaces the container and checks `/healthz`, rolling back to the previous commit on failure.

## Server

Docker container `trello-mcp` (port 127.0.0.1:6040, read-only file system, no privileges),
nginx vhost `trello.example.com` in its own file, Let's Encrypt certificate (webroot).
Directory `~/trello-mcp`: `.env` (0600), `data/` (OAuth clients and token hashes), `logs/`.

## Installing on a new server

What you need:

- the cheapest VPS with Ubuntu 22.04 / 24.04, 512 MB of RAM or more;
- a domain or subdomain pointing to the server's IP;
- a Trello key and token — the script shows where to get them and checks them itself.

> **Important.** A Trello token gives access to every board of the account, guest boards included. Anyone with access
> to the server or the connector's login password sees those boards (and, with writing enabled, changes them).
> Install the server only where you are in control.

Log in to the server as a regular user (not root — if there is only root, the script tells you what to do)
and run:

```bash
bash <(curl -fsSL https://github.com/yuri-mish/trello-mcp-server/raw/main/install.sh)
```

The script asks for the domain and the Trello key and token, and does the rest itself. At the end it shows the connector URL
and password — enter them in claude.ai: **Settings → Connectors → Add custom connector**.

Running the same command again updates the server to the latest version; settings are kept.

## Automatic deploy with `git push` (optional)

This is how the author's server is updated (`npm run deploy`). To set it up on your server:

```bash
# on the server
git init --bare ~/repos/trello-mcp.git
cp ~/trello-mcp/deploy/post-receive ~/repos/trello-mcp.git/hooks/
chmod +x ~/repos/trello-mcp.git/hooks/post-receive
nano ~/repos/trello-mcp.git/hooks/post-receive     # set your own GIT_REPO, WORK and HEALTH_URL
# on your workstation
git remote add deploy <user>@<server>:repos/trello-mcp.git
```

The hook builds the image, replaces the container, checks `/healthz` and rolls back
to the previous version by itself on failure.
