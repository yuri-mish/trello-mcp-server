# trello-mcp

Віддалений MCP-сервер для Trello, який підключається до claude.ai як власний конектор
(`https://trello.example.com/mcp`). Працює через Trello REST API з токеном користувача,
тому бачить **усі дошки, куди запрошено акаунт, включно з гостьовими**. Офіційний
конектор Trello вимагає workspaceId і з гостьовими дошками не працює.

## Підключення (один раз)

1. **API Key.** Під гостьовим акаунтом Trello відкрийте <https://trello.com/power-ups/admin>,
   створіть Power-Up (знадобиться будь-який власний workspace — безкоштовний підійде)
   і на вкладці *API key* скопіюйте ключ (32 символи).
2. **Ключ і токен на сервер:**
   ```bash
   npm run server:set-trello
   ```
   Скрипт попросить ключ, надрукує посилання `trello.com/1/authorize?...` — відкрийте його,
   натисніть *Allow* і вставте токен (ввід не показується). Пара перевіряється в Trello,
   записується в `.env` на сервері, контейнер перезапускається.
3. **Пароль входу конектора:**
   ```bash
   npm run server:password
   ```
4. **claude.ai → Settings → Connectors → Add custom connector**, URL `https://trello.example.com/mcp`.
   На сторінці входу — пароль із кроку 3. Галочка «Дозволити також змінювати дошки» вмикає
   інструменти запису; без неї конектор лише читає.

## Інструменти

| Читання | Запис (область `trello:write`) |
| --- | --- |
| `whoami` — акаунт і стан доступу | `create_card` — картка в списку |
| `list_boards` — дошки, включно з гостьовими | `update_card` — поля, мітки, учасники, перенесення, архів |
| `get_board` — списки, мітки, учасники | `add_comment` — коментар |
| `list_cards` — картки з фільтрами | `add_checklist_items` — пункти (чекліст створюється за потреби) |
| `get_my_cards` — мої картки | `update_checklist_item` — виконано / текст |
| `get_card` — картка повністю з коментарями | `create_list` — нова колонка |
| `search` — пошук (оператори Trello) | |
| `get_board_activity` — останні події | |

Дошку можна задати id, shortLink, посиланням або назвою; картку — id, shortLink або посиланням.
Списки, мітки й учасників — назвами з `get_board`. Видалення навмисно немає: архів через `update_card`.

## Налаштування (`.env`)

Повний перелік — у `.env.example`. Головне:

| Змінна | Що робить |
| --- | --- |
| `TRELLO_API_KEY`, `TRELLO_TOKEN` | доступ до Trello; без них сервер працює, але інструменти повертають помилку |
| `TRELLO_ALLOWED_BOARDS` | обмежити сервер переліком дошок (id / shortLink / URL через кому) |
| `TRELLO_WRITE_ENABLED` | дозволити інструменти запису (плюс галочка при вході) |
| `TRELLO_WRITE_MAX_PER_HOUR` | запобіжник від масових змін, типово 100 |
| `OAUTH_PASSWORD` | пароль підтвердження входу конектора |
| `LOG_LEVEL` | `debug` / `info` / `warn` / `error` без зміни коду |

## Логи

JSON-рядки (pino) у `logs/out.jsonl` на сервері і в `docker logs trello-mcp`. Кожен рядок має
`time`, `level`, `module`, `msg`, а в межах запиту — `traceId` / `requestId` / `spanId`.
`traceId` береться з `traceparent` або `X-Request-Id` і повертається у відповіді (`x-trace-id`).
Запити до Trello логуються як `trello.request` з маршрутом, статусом і тривалістю.
Вміст дошок, ключ, токен і паролі в логи не потрапляють.

```bash
npm run server:logs     # наживо
npm run state           # зведення: версія, healthz, помилки за годину
```

## Розробка

- VSCode: **F5** — «Сервер локально (.env.local)» або «Перевірити ключ і токен Trello»;
  **Ctrl+Shift+B** — перевірка типів; *Tasks: Run Task → Розгорнути на VPS*.
- `.env.local` (не комітиться) — локальні налаштування, `PUBLIC_URL=http://localhost:6040`.
- `npm run deploy` — typecheck, `git push deploy main`; на сервері хук збирає образ,
  замінює контейнер і перевіряє `/healthz`, а при невдачі відкочується на попередній комміт.

## Сервер

Docker-контейнер `trello-mcp` (порт 127.0.0.1:6040, лише читання ФС, без привілеїв),
nginx-vhost `trello.example.com` окремим файлом, сертифікат Let's Encrypt (webroot).
Каталог `/home/deploy/trello-mcp`: `.env` (0600), `data/` (OAuth-клієнти й хеші токенів), `logs/`.
