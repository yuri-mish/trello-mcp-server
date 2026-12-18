/**
 * Перевірка ключа й токена Trello без запуску сервера:
 *
 *   npm run check:trello
 *
 * Бере TRELLO_API_KEY і TRELLO_TOKEN із .env.local, показує акаунт і дошки.
 * Самі ключ і токен не друкуються.
 */
// Змінні задаються до імпорту: модулі створюють логер уже під час завантаження.
process.env.LOG_LEVEL = 'silent'; // скрипт сам друкує результат
process.env.PUBLIC_URL ??= 'http://localhost:6040';
process.env.OAUTH_PASSWORD ??= 'not-used-by-this-script';

const { loadConfig } = await import('../src/config.js');
const { getService } = await import('../src/trello/service.js');

const config = loadConfig();
if (!config.trelloConfigured) {
  console.error('У .env.local не задано TRELLO_API_KEY і TRELLO_TOKEN (див. .env.example).');
  process.exit(1);
}

try {
  const svc = getService(config);
  const me = await svc.whoami();
  console.log(`Акаунт: ${me.fullName} (@${me.username}), відкритих дошок: ${me.openBoards}`);
  const { boards } = await svc.listBoards({ includeClosed: false });
  for (const b of boards) console.log(`  ${b.id}  ${b.name}${b.workspace ? `  [${b.workspace}]` : '  [гостьова / без workspace]'}`);
} catch (err) {
  console.error((err as Error).message);
  process.exit(1);
}
