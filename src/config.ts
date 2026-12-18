import { z } from 'zod';

const bool = z
  .string()
  .transform((v) => ['1', 'true', 'yes', 'on'].includes(v.trim().toLowerCase()));

/** Порожній рядок у .env означає «не задано». */
const optionalSecret = (inner: z.ZodString) =>
  z.preprocess((v) => (typeof v === 'string' && v.trim() === '' ? undefined : v), inner.optional());

const schema = z.object({
  // --- HTTP ---
  HOST: z.string().default('127.0.0.1'),
  PORT: z.coerce.number().int().min(1).max(65535).default(6040),
  /** Зовнішня адреса сервера (issuer для OAuth). Без слеша в кінці. */
  PUBLIC_URL: z.url(),
  /** Скільки проксі перед застосунком (nginx = 1) — для правильного client IP. */
  TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(1),

  // --- Логування ---
  LOG_LEVEL: z.enum(['trace', 'debug', 'info', 'warn', 'error', 'fatal', 'silent']).default('info'),
  LOG_PRETTY: bool.default(false),
  /** Файл, куди дублюються логи зі stdout. Порожньо — лише stdout. Читає його logging/logger.ts. */
  LOG_FILE: z.string().optional(),
  NODE_ENV: z.string().default('production'),

  // --- Trello (REST API від імені користувача) ---
  /** API Key із https://trello.com/power-ups/admin. Без нього сервер стартує, але інструменти відповідають помилкою. */
  TRELLO_API_KEY: optionalSecret(z.string().trim().regex(/^[0-9a-f]{32}$/i, 'очікується 32 шістнадцяткові символи')),
  /** Токен користувача. Бачить усі дошки, куди користувача запросили, гостьові теж. */
  TRELLO_TOKEN: optionalSecret(z.string().trim().min(32, 'токен Trello коротший за 32 символи')),
  /** Таймаут одного запиту до Trello, мс. */
  TRELLO_TIMEOUT_MS: z.coerce.number().int().positive().default(20_000),
  /** Кома-розділений список дошок (id, shortLink або URL), з якими дозволено працювати. Порожньо — усі. */
  TRELLO_ALLOWED_BOARDS: z.string().default(''),
  /** Дозволити інструменти запису (картки, коментарі, чеклісти, списки). */
  TRELLO_WRITE_ENABLED: bool.default(false),
  /** Запобіжник: скільки змін на годину можна зробити. */
  TRELLO_WRITE_MAX_PER_HOUR: z.coerce.number().int().positive().default(100),

  // --- OAuth ---
  /** Пароль, яким ви підтверджуєте вхід на сторінці авторизації конектора. */
  OAUTH_PASSWORD: z.string().min(12),
  /** Де зберігати зареєстрованих клієнтів і видані токени. */
  OAUTH_DATA_DIR: z.string().default('./data'),
  OAUTH_ACCESS_TTL_SEC: z.coerce.number().int().positive().default(3600),
  OAUTH_REFRESH_TTL_SEC: z.coerce.number().int().positive().default(60 * 60 * 24 * 30),
  /** Вимкнути динамічну реєстрацію клієнтів (тоді потрібні STATIC_CLIENT_*). */
  OAUTH_ALLOW_DCR: bool.default(true),
  /** Власний client_id/secret, якщо реєструвати клієнта вручну. */
  OAUTH_STATIC_CLIENT_ID: z.string().optional(),
  OAUTH_STATIC_CLIENT_SECRET: z.string().optional(),
  /** Кома-розділений список дозволених redirect_uri для статичного клієнта. */
  OAUTH_STATIC_REDIRECT_URIS: z.string().optional()
});

export type Config = z.infer<typeof schema> & {
  publicUrl: URL;
  mcpResourceUrl: URL;
  staticRedirectUris: string[];
  /** Обмеження дошок у тому вигляді, як їх задано (id, shortLink або URL). Порожньо — без обмежень. */
  allowedBoards: string[];
  /** Чи задано і ключ, і токен Trello. */
  trelloConfigured: boolean;
};

function splitList(value: string | undefined): string[] {
  return (value ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const parsed = schema.safeParse(env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `  ${i.path.join('.') || '(root)'}: ${i.message}`).join('\n');
    throw new Error(`Некоректна конфігурація середовища:\n${issues}`);
  }
  const value = parsed.data;
  const publicUrl = new URL(value.PUBLIC_URL.replace(/\/+$/, ''));
  if (publicUrl.protocol !== 'https:' && publicUrl.hostname !== 'localhost' && publicUrl.hostname !== '127.0.0.1') {
    throw new Error('PUBLIC_URL має бути https (крім localhost).');
  }
  if (!value.OAUTH_ALLOW_DCR && !value.OAUTH_STATIC_CLIENT_ID) {
    throw new Error('OAUTH_ALLOW_DCR=false потребує OAUTH_STATIC_CLIENT_ID.');
  }
  return {
    ...value,
    publicUrl,
    mcpResourceUrl: new URL('/mcp', publicUrl),
    staticRedirectUris: splitList(value.OAUTH_STATIC_REDIRECT_URIS),
    allowedBoards: splitList(value.TRELLO_ALLOWED_BOARDS),
    trelloConfigured: Boolean(value.TRELLO_API_KEY && value.TRELLO_TOKEN)
  };
}
