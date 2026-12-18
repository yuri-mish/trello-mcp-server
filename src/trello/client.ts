import type { Config } from '../config.js';
import { getLogger, withOperation } from '../logging/logger.js';

const log = getLogger('trello.http');

const BASE = 'https://api.trello.com/1';

/** Помилка Trello API: HTTP-статус і короткий текст відповіді (Trello віддає його без секретів). */
export class TrelloError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string,
    readonly path: string
  ) {
    super(describe(status, detail));
    this.name = 'TrelloError';
  }
}

function describe(status: number, detail: string): string {
  switch (status) {
    case 401:
      return `Trello відхилив ключ або токен (401): ${detail}. Перевірте TRELLO_API_KEY і TRELLO_TOKEN.`;
    case 403:
      return `Немає доступу до цього обʼєкта Trello (403): ${detail}.`;
    case 404:
      return `Обʼєкт Trello не знайдено (404): ${detail}.`;
    case 429:
      return 'Trello обмежив частоту запитів (429). Спробуйте за кілька секунд.';
    default:
      return `Trello повернув ${status}: ${detail}`;
  }
}

type Query = Record<string, string | number | boolean | undefined | null>;

export interface RequestOptions {
  query?: Query;
  /** Тіло для POST/PUT; надсилається JSON. */
  body?: Record<string, unknown>;
}

/** Шаблон шляху для логів: id і shortLink замінено на :id, щоб лічити операції. */
function pathTemplate(path: string): string {
  return path
    .split('/')
    // shortLink — 8 символів; слова шляху на кшталт "comments" відсікаються тим, що вони з малих літер.
    .map((part) => (/^[0-9a-f]{24}$/i.test(part) || (/^[A-Za-z0-9]{8}$/.test(part) && !/^[a-z]+$/.test(part)) ? ':id' : part))
    .join('/');
}

/**
 * Тонкий клієнт Trello REST API.
 * Ключ і токен ідуть у заголовку Authorization, а не в URL: так вони не
 * потрапляють ні в логи проксі, ні в тексти помилок.
 */
export class TrelloClient {
  private readonly authHeader: string;

  constructor(private readonly config: Config) {
    if (!config.TRELLO_API_KEY || !config.TRELLO_TOKEN) {
      throw new Error('Ключ або токен Trello не задано на сервері (TRELLO_API_KEY, TRELLO_TOKEN).');
    }
    this.authHeader = `OAuth oauth_consumer_key="${config.TRELLO_API_KEY}", oauth_token="${config.TRELLO_TOKEN}"`;
  }

  get<T>(path: string, query?: Query): Promise<T> {
    return this.request<T>('GET', path, query ? { query } : {});
  }

  post<T>(path: string, body?: Record<string, unknown>, query?: Query): Promise<T> {
    return this.request<T>('POST', path, { body: body ?? {}, ...(query ? { query } : {}) });
  }

  put<T>(path: string, body?: Record<string, unknown>, query?: Query): Promise<T> {
    return this.request<T>('PUT', path, { body: body ?? {}, ...(query ? { query } : {}) });
  }

  delete<T>(path: string): Promise<T> {
    return this.request<T>('DELETE', path, {});
  }

  async request<T>(method: string, path: string, options: RequestOptions): Promise<T> {
    const url = new URL(BASE + path);
    for (const [key, value] of Object.entries(options.query ?? {})) {
      if (value !== undefined && value !== null) url.searchParams.set(key, String(value));
    }
    const route = pathTemplate(path);

    return withOperation(log, 'trello.request', { method, route }, async (scoped) => {
      for (let attempt = 1; ; attempt++) {
        const headers: Record<string, string> = { Authorization: this.authHeader, Accept: 'application/json' };
        const init: RequestInit = { method, headers, signal: AbortSignal.timeout(this.config.TRELLO_TIMEOUT_MS) };
        if (options.body !== undefined) {
          headers['Content-Type'] = 'application/json';
          init.body = JSON.stringify(options.body);
        }

        let res: Response;
        try {
          res = await fetch(url, init);
        } catch (err) {
          const name = (err as Error).name;
          if (name === 'TimeoutError' || name === 'AbortError') {
            throw new Error(`Trello не відповів за ${this.config.TRELLO_TIMEOUT_MS} мс.`);
          }
          throw err;
        }

        // Ліміт Trello — 100 запитів за 10 с на токен. Одна повторна спроба після паузи.
        if (res.status === 429 && attempt === 1) {
          const retryAfter = Number(res.headers.get('retry-after')) || 2;
          scoped.warn({ method, route, status: 429, retryAfterSec: retryAfter }, 'trello rate limited, retrying');
          await new Promise((r) => setTimeout(r, Math.min(retryAfter, 10) * 1000));
          continue;
        }

        const raw = await res.text();
        if (!res.ok) {
          let detail = raw.trim();
          try {
            const parsed = JSON.parse(raw) as { message?: string; error?: string };
            detail = parsed.message ?? parsed.error ?? detail;
          } catch {
            // Trello часто відповідає простим текстом, напр. "invalid id".
          }
          detail = detail.slice(0, 200) || res.statusText;
          scoped.warn({ method, route, status: res.status, detail }, 'trello request rejected');
          throw new TrelloError(res.status, detail, route);
        }

        scoped.debug({ method, route, status: res.status, bytes: raw.length }, 'trello response');
        return (raw ? JSON.parse(raw) : null) as T;
      }
    });
  }
}

let shared: TrelloClient | undefined;

/** Один клієнт на процес; створюється при першому зверненні. */
export function getTrello(config: Config): TrelloClient {
  shared ??= new TrelloClient(config);
  return shared;
}
