/**
 * Маскування секретів і персональних даних.
 * Правило: у логи не потрапляють ключ і токен Trello, OAuth-токени, паролі,
 * а також вміст дошок — назви й описи карток, коментарі, пункти чеклістів.
 * Логуються лише id, кількості, HTTP-статуси й тривалості.
 */

/** Шляхи, які pino вирізає повністю. */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["proxy-authorization"]',
  'res.headers["set-cookie"]',
  'headers.authorization',
  'headers.Authorization',
  'headers.cookie',
  'password',
  '*.password',
  'client_secret',
  '*.client_secret',
  'access_token',
  '*.access_token',
  'refresh_token',
  '*.refresh_token',
  'code_verifier',
  '*.code_verifier',
  'authorization_code',
  '*.authorization_code',
  'key',
  '*.key',
  'token',
  '*.token',
  'apiKey',
  '*.apiKey',
  'text',
  '*.text',
  'desc',
  '*.desc',
  'name',
  '*.name',
  'query',
  '*.query'
];

export const REDACT_CENSOR = '[redacted]';

/** Короткий необоротний відбиток секрету — щоб розрізняти значення, не розкриваючи їх. */
export function fingerprint(value: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < value.length; i++) {
    h1 = Math.imul(h1 ^ value.charCodeAt(i), 0x01000193);
    h2 = Math.imul(h2 ^ value.charCodeAt(value.length - 1 - i), 0x85ebca6b);
  }
  return ((h1 >>> 0).toString(16) + (h2 >>> 0).toString(16)).slice(0, 12);
}

/** Замість тексту — лише його довжина. */
export function textMeta(text: string | undefined | null): { length: number } {
  return { length: text ? text.length : 0 };
}
