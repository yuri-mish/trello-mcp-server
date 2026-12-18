# trello-mcp

Віддалений MCP-сервер для Trello, який підключається до claude.ai як власний конектор
(адреса — `https://<ваш домен>/mcp`). Працює через Trello REST API з токеном користувача,
тому бачить **усі дошки, куди запрошено акаунт, включно з гостьовими**. Офіційний
конектор Trello вимагає workspaceId і з гостьовими дошками не працює.

**Щоб поставити собі, потрібні лише найпростіший VPS (від 512 МБ пам'яті) і домен або піддомен, що на нього вказує.**
Решту — Docker, HTTPS, підключення до claude.ai — покроково описано в розділі [«Встановлення на новий сервер»](#встановлення-на-новий-сервер).

## Підключення (один раз)

Команди `npm run server:*` нижче налаштовані на сервер автора; на власному сервері — див. «Встановлення на новий сервер».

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
Каталог `~/trello-mcp`: `.env` (0600), `data/` (OAuth-клієнти й хеші токенів), `logs/`.

## Встановлення на новий сервер

Покроково, від чистого сервера до підключеного конектора. Приклади — для Ubuntu 22.04 / 24.04,
усі команди виконуються на сервері.

**У налаштуваннях домен вписується лише один раз — у `.env`, рядок `PUBLIC_URL`.** Але він має
збігатися всюди, де потрібен. Приклад: ви вибрали домен `trello.example.org`, а IP вашого сервера — `203.0.113.10`:

| Де | Що там має бути | Хто це робить |
| --- | --- | --- |
| DNS (там, де куплено домен) | A-запис: `trello.example.org` → `203.0.113.10` | ви, до встановлення |
| `.env` на сервері | `PUBLIC_URL=https://trello.example.org` | ви (або `install.sh` спитає) |
| сертифікат HTTPS і nginx | на `trello.example.org` | команди беруть домен із `.env` самі |
| claude.ai → Add custom connector | `https://trello.example.org/mcp` | ви, після встановлення |

Якщо десь стоїть інший домен — не видасться сертифікат або claude.ai не зможе увійти.

> **Важливо.** Токен Trello дає доступ до всіх дошок акаунта, включно з гостьовими.
> Хто має доступ до `.env` або знає пароль входу конектора, той бачить ці дошки
> (а з увімкненим записом — може їх змінювати). Ставте сервер лише туди, яким керуєте самі.

### Одною командою

Перед запуском потрібні лише дві речі: A-запис домену вказує на IP сервера і ви увійшли
на сервер під звичайним користувачем, не root (див. крок 1 нижче). Далі:

```bash
bash <(curl -fsSL https://raw.githubusercontent.com/yuri-mish/trello-mcp-server/main/install.sh)
```

Скрипт спитає домен, ключ і токен Trello, а решту зробить сам: Docker, nginx, сертифікат HTTPS, збірка,
запуск, ротація логів. Наприкінці покаже адресу конектора і пароль для входу.
Повторний запуск тієї ж команди оновлює сервер до свіжої версії; налаштування не губляться.

Нижче — те саме вручну, крок за кроком.

### Що знадобиться

- сервер із публічною IP-адресою, від 512 МБ пам'яті;
- домен або піддомен (як він пов'язаний із сервером — нижче);
- акаунт Trello, від імені якого працюватиме сервер.

### 1. Звичайний користувач (не root)

Усе робіть під звичайним користувачем, а не під root, інакше контейнер не зможе читати
налаштування і писати логи. Перевірка — команда `id -u` має показати `1000`.

Якщо показує `0` (ви під root — так буває на новому VPS), створіть користувача й перейдіть під нього:

```bash
adduser mcp              # придумати пароль, решту питань можна пропустити Enter
usermod -aG sudo mcp
su - mcp
```

### 2. Docker, nginx, certbot

```bash
curl -fsSL https://get.docker.com | sudo sh
sudo usermod -aG docker "$USER"            # далі вийти з сервера й увійти знову
sudo apt install -y git nginx certbot python3-certbot-nginx
sudo ufw allow 'Nginx Full'                # лише якщо ufw увімкнено
```

### 3. Ключ і токен Trello

1. **API Key.** Під потрібним акаунтом Trello відкрийте <https://trello.com/power-ups/admin>,
   створіть Power-Up (потрібен будь-який власний workspace — безкоштовний підійде)
   і на вкладці *API key* скопіюйте ключ — 32 символи.
2. **Токен.** Під тим самим акаунтом відкрийте посилання, підставивши свій ключ:
   ```
   https://trello.com/1/authorize?expiration=never&scope=read,write&response_type=token&name=trello-mcp&key=ВАШ_КЛЮЧ
   ```
   Натисніть *Allow* і скопіюйте токен. Якщо запис на дошки не потрібен, у посиланні можна
   лишити `scope=read`.

Ключ і токен зберігайте як пароль.

### 4. Код і `.env`

```bash
git clone https://github.com/yuri-mish/trello-mcp-server.git ~/trello-mcp
cd ~/trello-mcp
mkdir -p data logs
cp .env.example .env
chmod 600 .env
nano .env
```

У `.env` заповнити:

| Змінна | Що вписати |
| --- | --- |
| `PUBLIC_URL` | `https://` і ваш домен, напр. `https://trello.example.org`, без `/` у кінці |
| `OAUTH_PASSWORD` | пароль для підключення конектора, від 12 символів. Згенерувати: `openssl rand -base64 18` |
| `TRELLO_API_KEY`, `TRELLO_TOKEN` | ключ і токен з кроку 3 |
| `TRELLO_WRITE_ENABLED` | `true`, якщо Claude має змінювати дошки; `false` — лише читання |
| `TRELLO_ALLOWED_BOARDS` | необов'язково: обмежити сервер переліком дошок (id, shortLink або URL через кому) |

`HOST`, `PORT`, `OAUTH_DATA_DIR` і `LOG_FILE` не чіпати: у контейнері їх задає `docker-compose.yml`.

### 5. Збірка і запуск

```bash
docker compose --env-file /dev/null up -d --build
curl -s http://127.0.0.1:6040/healthz      # має містити "trello":"configured"
docker logs trello-mcp --tail 20
```

Ключ `--env-file /dev/null` потрібен у **кожній** команді `docker compose`: без нього compose
сам читає `.env`, підставляє значення зі знаком `$` і друкує їхні уривки.
Контейнер сам піднімається після збою і після перезавантаження сервера.

Якщо в `healthz` не `configured` — ключа або токена немає в `.env` чи вони записані з помилкою;
після виправлення `.env` досить `docker restart trello-mcp`.

### 6. HTTPS

```bash
cd ~/trello-mcp
DOMAIN=$(sed -n 's#^PUBLIC_URL=https://##p' .env)    # домен із .env
echo "$DOMAIN"                                    # перевірка: має бути ваш домен
sudo certbot certonly --nginx -d "$DOMAIN"
sed "s/trello.example.com/$DOMAIN/g" deploy/nginx-trello.example.com.conf \
  | sudo tee "/etc/nginx/sites-available/$DOMAIN" >/dev/null
sudo ln -s "/etc/nginx/sites-available/$DOMAIN" /etc/nginx/sites-enabled/
sudo nginx -t && sudo systemctl reload nginx
curl -s "https://$DOMAIN/healthz"
```

Сертифікат certbot продовжує сам. Порт 6040 назовні не відкритий — лише через nginx.

### 7. Підключення в claude.ai

1. **Settings → Connectors → Add custom connector**, URL — ваш `PUBLIC_URL` з `/mcp` у кінці, напр. `https://trello.example.org/mcp`.
2. Відкриється сторінка входу: пароль з `OAUTH_PASSWORD`.
3. Галочка «Дозволити також змінювати дошки» видно лише при `TRELLO_WRITE_ENABLED=true`.
   Без неї конектор тільки читає.
4. Перевірка: попросіть Claude викликати `whoami` — він покаже акаунт Trello.

### 8. Ротація логів (необов'язково)

Журнал `docker logs` обмежений сам, а `logs/out.jsonl` росте. Щоб він не займав диск:

```bash
sed -e "s#/home/deploy/trello-mcp#$HOME/trello-mcp#g" -e "s/su deploy deploy/su $USER $USER/" \
  deploy/logrotate-trello-mcp | sudo tee /etc/logrotate.d/trello-mcp >/dev/null
sudo logrotate -d /etc/logrotate.d/trello-mcp      # перевірка без змін
```

### Оновлення

```bash
cd ~/trello-mcp
git pull
docker compose --env-file /dev/null up -d --build
```

`.env`, `data/` (входи конектора) і `logs/` при оновленні не змінюються — перепідключати нічого не треба.

### Автоматичний деплой через `git push` (необов'язково)

Так оновлюється сервер автора (`npm run deploy`). Налаштувати таке на своєму сервері:

```bash
# на сервері
git init --bare ~/repos/trello-mcp.git
cp ~/trello-mcp/deploy/post-receive ~/repos/trello-mcp.git/hooks/
chmod +x ~/repos/trello-mcp.git/hooks/post-receive
nano ~/repos/trello-mcp.git/hooks/post-receive     # GIT_REPO, WORK і HEALTH_URL — свої
# на робочій машині
git remote add deploy <користувач>@<сервер>:repos/trello-mcp.git
```

Хук збирає образ, замінює контейнер, перевіряє `/healthz` і при невдачі сам повертається
на попередню версію.
