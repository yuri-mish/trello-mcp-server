import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { getLogger, withOperation } from '../logging/logger.js';
import { getService, type TrelloService } from '../trello/service.js';

const log = getLogger('mcp.tools');

const READ_ONLY = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true } as const;
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true } as const;

type ToolResult = { content: Array<{ type: 'text'; text: string }>; isError?: boolean };

function ok(payload: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }] };
}

function fail(err: unknown): ToolResult {
  const message = err instanceof Error ? err.message : String(err);
  return { content: [{ type: 'text', text: `Помилка: ${message}` }], isError: true };
}

/** Обгортає обробник інструмента: span, лог тривалості, акуратна помилка замість винятку. */
function handler<A>(config: Config, name: string, fn: (svc: TrelloService, args: A) => Promise<unknown>) {
  return async (args: A): Promise<ToolResult> => {
    try {
      const payload = await withOperation(log, `tool.${name}`, { tool: name }, async () => fn(getService(config), args));
      return ok(payload);
    } catch (err) {
      return fail(err);
    }
  };
}

const boardArg = z
  .string()
  .min(1)
  .describe('Дошка: id, shortLink, посилання trello.com/b/... або назва (точна чи унікальна частина).');
const cardArg = z.string().min(1).describe('Картка: id, shortLink або посилання trello.com/c/...');
const dateArg = (what: string) =>
  z
    .string()
    .describe(`${what}: ISO 8601 з часом і поясом, напр. 2026-12-20T18:00:00+02:00. Лише дата (2026-12-20) — полудень UTC.`);
const position = z.enum(['top', 'bottom']);

export function registerTools(server: McpServer, config: Config, canWrite: boolean): void {
  // ------------------------------------------------------------------ читання

  server.registerTool(
    'whoami',
    {
      title: 'Хто я в Trello',
      description:
        'Акаунт, під яким працює сервер, кількість відкритих дошок і чи дозволено запис. Перевіряє, що ключ і токен дійсні.',
      inputSchema: {},
      annotations: { ...READ_ONLY, title: 'Хто я в Trello' }
    },
    handler(config, 'whoami', (svc) => svc.whoami())
  );

  server.registerTool(
    'list_boards',
    {
      title: 'Дошки',
      description:
        'Дошки, до яких має доступ акаунт, включно з гостьовими (куди запросили без членства у workspace). Від найактивніших.',
      inputSchema: {
        include_closed: z.boolean().default(false).describe('Показати також закриті дошки.')
      },
      annotations: { ...READ_ONLY, title: 'Дошки' }
    },
    handler(config, 'list_boards', (svc, a: { include_closed: boolean }) => svc.listBoards({ includeClosed: a.include_closed }))
  );

  server.registerTool(
    'get_board',
    {
      title: 'Структура дошки',
      description:
        'Списки дошки (з кількістю відкритих карток), мітки й учасники. Викликайте першим, щоб знати назви списків і міток для інших інструментів.',
      inputSchema: {
        board: boardArg,
        include_archived_lists: z.boolean().default(false).describe('Показати також архівні списки.')
      },
      annotations: { ...READ_ONLY, title: 'Структура дошки' }
    },
    handler(config, 'get_board', (svc, a: { board: string; include_archived_lists: boolean }) =>
      svc.getBoard(a.board, a.include_archived_lists)
    )
  );

  server.registerTool(
    'list_cards',
    {
      title: 'Картки дошки',
      description:
        'Картки дошки в порядку списків. Фільтри: список, мітка, учасник ("me" — я), строк. Опис скорочено до 200 символів; повну картку дає get_card.',
      inputSchema: {
        board: boardArg,
        list: z.string().optional().describe('Список: id або назва.'),
        label: z.string().optional().describe('Мітка: назва, колір або id.'),
        member: z.string().optional().describe('Учасник: username, імʼя, id або "me".'),
        due: z
          .enum(['overdue', 'next_7_days', 'has_due', 'no_due'])
          .optional()
          .describe('overdue — прострочені незавершені, next_7_days — строк у найближчий тиждень, has_due / no_due.'),
        include_archived: z.boolean().default(false).describe('Включити архівні картки.'),
        limit: z.number().int().min(1).max(500).default(100).describe('Скільки карток повернути (1-500).')
      },
      annotations: { ...READ_ONLY, title: 'Картки дошки' }
    },
    handler(
      config,
      'list_cards',
      (
        svc,
        a: {
          board: string;
          list?: string;
          label?: string;
          member?: string;
          due?: 'overdue' | 'next_7_days' | 'has_due' | 'no_due';
          include_archived: boolean;
          limit: number;
        }
      ) =>
        svc.listCards({
          board: a.board,
          list: a.list,
          label: a.label,
          member: a.member,
          due: a.due,
          includeArchived: a.include_archived,
          limit: a.limit
        })
    )
  );

  server.registerTool(
    'get_my_cards',
    {
      title: 'Мої картки',
      description: 'Відкриті картки на всіх дошках, де акаунт призначений учасником.',
      inputSchema: {
        limit: z.number().int().min(1).max(200).default(50).describe('Скільки карток повернути (1-200).')
      },
      annotations: { ...READ_ONLY, title: 'Мої картки' }
    },
    handler(config, 'get_my_cards', (svc, a: { limit: number }) => svc.myCards(a.limit))
  );

  server.registerTool(
    'get_card',
    {
      title: 'Картка повністю',
      description:
        'Повна картка: опис, мітки, учасники, строки, чеклісти з пунктами, вкладення, власні поля й останні коментарі.',
      inputSchema: {
        card: cardArg,
        comments_limit: z.number().int().min(0).max(100).default(20).describe('Скільки останніх коментарів показати (0-100).')
      },
      annotations: { ...READ_ONLY, title: 'Картка повністю' }
    },
    handler(config, 'get_card', (svc, a: { card: string; comments_limit: number }) => svc.getCard(a.card, a.comments_limit))
  );

  server.registerTool(
    'search',
    {
      title: 'Пошук карток',
      description:
        'Пошук карток за текстом (назва, опис, коментарі; часткові слова). Підтримує оператори Trello, напр. list:"В роботі", label:red, @me, due:week.',
      inputSchema: {
        query: z.string().min(1).describe('Пошуковий запит.'),
        board: boardArg.optional(),
        limit: z.number().int().min(1).max(100).default(30).describe('Скільки карток повернути (1-100).')
      },
      annotations: { ...READ_ONLY, title: 'Пошук карток' }
    },
    handler(config, 'search', (svc, a: { query: string; board?: string; limit: number }) =>
      svc.search({ query: a.query, board: a.board, limit: a.limit })
    )
  );

  server.registerTool(
    'get_board_activity',
    {
      title: 'Активність на дошці',
      description:
        'Останні події дошки: створення й переміщення карток, коментарі, зміни чеклістів і учасників. Від найновіших.',
      inputSchema: {
        board: boardArg,
        limit: z.number().int().min(1).max(200).default(50).describe('Скільки подій повернути (1-200).'),
        since: z.string().optional().describe('Лише події після цього моменту (ISO 8601).')
      },
      annotations: { ...READ_ONLY, title: 'Активність на дошці' }
    },
    handler(config, 'get_board_activity', (svc, a: { board: string; limit: number; since?: string }) =>
      svc.boardActivity({ board: a.board, limit: a.limit, since: a.since })
    )
  );

  if (!canWrite) return;

  // ------------------------------------------------------------------ запис

  server.registerTool(
    'create_card',
    {
      title: 'Створити картку',
      description:
        'Створює картку в списку. Список задається id або назвою (тоді потрібна й дошка). Мітки й учасники — назвами з get_board.',
      inputSchema: {
        list: z.string().min(1).describe('Список: id або назва.'),
        board: boardArg.optional(),
        name: z.string().min(1).max(16384).describe('Назва картки.'),
        desc: z.string().max(16384).optional().describe('Опис (Markdown).'),
        due: dateArg('Строк').optional(),
        start: dateArg('Дата початку').optional(),
        labels: z.array(z.string()).optional().describe('Мітки: назви, кольори або id.'),
        members: z.array(z.string()).optional().describe('Учасники: username, імʼя, id або "me".'),
        position: position.default('bottom').describe('Куди поставити у списку.')
      },
      annotations: { ...WRITE, title: 'Створити картку' }
    },
    handler(
      config,
      'create_card',
      (
        svc,
        a: {
          list: string;
          board?: string;
          name: string;
          desc?: string;
          due?: string;
          start?: string;
          labels?: string[];
          members?: string[];
          position: 'top' | 'bottom';
        }
      ) => svc.createCard(a)
    )
  );

  server.registerTool(
    'update_card',
    {
      title: 'Змінити картку',
      description:
        'Змінює картку: назву, опис, строки, позначку виконання, мітки, учасників; переносить в інший список (і на іншу дошку); ' +
        'архівує або повертає з архіву. Передавайте лише поля, які треба змінити. Щоб прибрати строк, передайте due: "".',
      inputSchema: {
        card: cardArg,
        name: z.string().min(1).max(16384).optional().describe('Нова назва.'),
        desc: z.string().max(16384).optional().describe('Новий опис повністю (Markdown); порожній рядок очищає.'),
        due: dateArg('Новий строк; "" — прибрати').optional(),
        start: dateArg('Нова дата початку; "" — прибрати').optional(),
        due_complete: z.boolean().optional().describe('Позначити строк виконаним / невиконаним.'),
        list: z.string().optional().describe('Перенести в цей список (id або назва).'),
        board: boardArg.optional().describe('Перенести на іншу дошку (разом із list).'),
        position: position.optional().describe('Позиція у списку.'),
        add_labels: z.array(z.string()).optional().describe('Додати мітки.'),
        remove_labels: z.array(z.string()).optional().describe('Зняти мітки.'),
        add_members: z.array(z.string()).optional().describe('Додати учасників ("me" — себе).'),
        remove_members: z.array(z.string()).optional().describe('Прибрати учасників.'),
        archived: z.boolean().optional().describe('true — в архів, false — повернути з архіву.')
      },
      annotations: { ...WRITE, title: 'Змінити картку' }
    },
    handler(
      config,
      'update_card',
      (
        svc,
        a: {
          card: string;
          name?: string;
          desc?: string;
          due?: string;
          start?: string;
          due_complete?: boolean;
          list?: string;
          board?: string;
          position?: 'top' | 'bottom';
          add_labels?: string[];
          remove_labels?: string[];
          add_members?: string[];
          remove_members?: string[];
          archived?: boolean;
        }
      ) =>
        svc.updateCard({
          card: a.card,
          name: a.name,
          desc: a.desc,
          due: a.due === undefined ? undefined : a.due.trim() || null,
          start: a.start === undefined ? undefined : a.start.trim() || null,
          dueComplete: a.due_complete,
          list: a.list,
          board: a.board,
          position: a.position,
          addLabels: a.add_labels,
          removeLabels: a.remove_labels,
          addMembers: a.add_members,
          removeMembers: a.remove_members,
          archived: a.archived
        })
    )
  );

  server.registerTool(
    'add_comment',
    {
      title: 'Коментар до картки',
      description: 'Додає коментар до картки від імені акаунта. Текст публікується дослівно (Markdown Trello).',
      inputSchema: {
        card: cardArg,
        text: z
          .string()
          .max(16384)
          .refine((v) => v.trim().length > 0, 'Текст порожній.')
          .describe('Текст коментаря.')
      },
      annotations: { ...WRITE, title: 'Коментар до картки' }
    },
    handler(config, 'add_comment', (svc, a: { card: string; text: string }) => svc.addComment(a))
  );

  server.registerTool(
    'add_checklist_items',
    {
      title: 'Додати пункти чекліста',
      description: 'Додає пункти в чекліст картки. Якщо чекліста з такою назвою немає — створює його.',
      inputSchema: {
        card: cardArg,
        checklist: z.string().min(1).describe('Назва (або id) чекліста.'),
        items: z.array(z.string().min(1).max(16384)).min(1).max(50).describe('Тексти пунктів, по порядку.')
      },
      annotations: { ...WRITE, title: 'Додати пункти чекліста' }
    },
    handler(config, 'add_checklist_items', (svc, a: { card: string; checklist: string; items: string[] }) =>
      svc.addChecklistItems(a)
    )
  );

  server.registerTool(
    'update_checklist_item',
    {
      title: 'Змінити пункт чекліста',
      description:
        'Позначає пункт чекліста виконаним / невиконаним або змінює його текст. Пункт — id або текст (точний чи унікальна частина).',
      inputSchema: {
        card: cardArg,
        item: z.string().min(1).describe('Пункт: id або текст.'),
        done: z.boolean().optional().describe('true — виконано, false — ні.'),
        text: z.string().min(1).max(16384).optional().describe('Новий текст пункту.')
      },
      annotations: { ...WRITE, idempotentHint: true, title: 'Змінити пункт чекліста' }
    },
    handler(config, 'update_checklist_item', (svc, a: { card: string; item: string; done?: boolean; text?: string }) =>
      svc.setChecklistItem(a)
    )
  );

  server.registerTool(
    'create_list',
    {
      title: 'Створити список',
      description: 'Додає новий список (колонку) на дошку.',
      inputSchema: {
        board: boardArg,
        name: z.string().min(1).max(16384).describe('Назва списку.'),
        position: position.default('bottom').describe('top — першим зліва, bottom — останнім справа.')
      },
      annotations: { ...WRITE, title: 'Створити список' }
    },
    handler(config, 'create_list', (svc, a: { board: string; name: string; position: 'top' | 'bottom' }) => svc.createList(a))
  );
}
