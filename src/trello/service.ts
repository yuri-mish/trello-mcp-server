import type { Config } from '../config.js';
import { getLogger } from '../logging/logger.js';
import { getTrello, TrelloError, type TrelloClient } from './client.js';
import type { TAction, TBoard, TCard, TCheckItem, TChecklist, TCustomField, TLabel, TList, TMember } from './types.js';

const log = getLogger('trello.service');

// ---------------------------------------------------------------------------
// Посилання на обʼєкти: id, shortLink або URL trello.com
// ---------------------------------------------------------------------------

const ID_RE = /^[0-9a-f]{24}$/i;
const SHORT_RE = /^[A-Za-z0-9]{8}$/;

/** Витягує id або shortLink із посилання https://trello.com/b/<short>/... чи /c/<short>/... */
function parseRef(ref: string, kind: 'b' | 'c'): string {
  const trimmed = ref.trim();
  const match = trimmed.match(/trello\.com\/([bc])\/([A-Za-z0-9]+)/i);
  if (match) {
    if (match[1]!.toLowerCase() !== kind) {
      throw new Error(kind === 'b' ? 'Це посилання на картку, а очікується дошка.' : 'Це посилання на дошку, а очікується картка.');
    }
    return match[2]!;
  }
  return trimmed;
}

const isDirectRef = (ref: string): boolean => ID_RE.test(ref) || SHORT_RE.test(ref);

const norm = (s: string): string => s.trim().toLocaleLowerCase('uk');

/** Знаходить елемент за id або назвою: спершу точний збіг, потім єдиний частковий. */
function pick<T extends { id: string }>(items: T[], ref: string, label: (x: T) => string[], what: string): T {
  const wanted = norm(ref.replace(/^@/, ''));
  const byId = items.find((x) => x.id === ref.trim());
  if (byId) return byId;
  const exact = items.filter((x) => label(x).some((l) => norm(l) === wanted));
  if (exact.length === 1) return exact[0]!;
  const partial = exact.length ? exact : items.filter((x) => label(x).some((l) => norm(l).includes(wanted)));
  if (partial.length === 1) return partial[0]!;
  const names = (partial.length ? partial : items).slice(0, 15).map((x) => label(x).filter(Boolean)[0] ?? x.id);
  if (partial.length > 1) throw new Error(`${what} «${ref}» неоднозначно, збігаються: ${names.join('; ')}. Уточніть.`);
  throw new Error(`${what} «${ref}» не знайдено. Є: ${names.join('; ') || 'нічого'}.`);
}

// ---------------------------------------------------------------------------
// Сервіс
// ---------------------------------------------------------------------------

const BOARD_FIELDS = 'name,desc,url,shortLink,closed,idOrganization,dateLastActivity';
const CARD_LIST_FIELDS =
  'name,desc,shortUrl,shortLink,idBoard,idList,idLabels,idMembers,due,dueComplete,start,closed,dateLastActivity,pos,badges';

/** Довідник дошки: списки, мітки, учасники — щоб показувати назви замість id. */
interface BoardContext {
  board: TBoard;
  lists: TList[];
  labels: TLabel[];
  members: TMember[];
}

export class TrelloService {
  private readonly api: TrelloClient;
  private me?: Promise<TMember>;
  private allowed?: Promise<Set<string> | null>;
  private writes: number[] = [];

  constructor(private readonly config: Config) {
    this.api = getTrello(config);
  }

  // --- службове ---------------------------------------------------------

  whoamiRaw(): Promise<TMember> {
    this.me ??= this.api.get<TMember>('/members/me', { fields: 'fullName,username,url,idOrganizations' }).catch((err) => {
      this.me = undefined;
      throw err;
    });
    return this.me;
  }

  /** Множина id дозволених дошок або null, якщо обмежень немає. */
  private allowedBoards(): Promise<Set<string> | null> {
    if (!this.config.allowedBoards.length) return Promise.resolve(null);
    this.allowed ??= (async () => {
      const ids = new Set<string>();
      for (const ref of this.config.allowedBoards) {
        const board = await this.api.get<TBoard>(`/boards/${encodeURIComponent(parseRef(ref, 'b'))}`, { fields: 'name' });
        ids.add(board.id);
      }
      log.info({ op: 'trello.allowed.resolve', count: ids.size }, 'allowed boards resolved');
      return ids;
    })().catch((err) => {
      this.allowed = undefined;
      throw err;
    });
    return this.allowed;
  }

  private async assertBoard(idBoard: string): Promise<void> {
    const allowed = await this.allowedBoards();
    if (allowed && !allowed.has(idBoard)) {
      throw new Error('Ця дошка не входить до дозволених на сервері (TRELLO_ALLOWED_BOARDS).');
    }
  }

  private countWrite(): void {
    const hourAgo = Date.now() - 3600_000;
    this.writes = this.writes.filter((t) => t > hourAgo);
    if (this.writes.length >= this.config.TRELLO_WRITE_MAX_PER_HOUR) {
      throw new Error(
        `Досягнуто ліміт змін (${this.config.TRELLO_WRITE_MAX_PER_HOUR} на годину, TRELLO_WRITE_MAX_PER_HOUR). Спробуйте пізніше.`
      );
    }
    this.writes.push(Date.now());
  }

  async resolveBoard(ref: string, includeClosed = true): Promise<TBoard> {
    const parsed = parseRef(ref, 'b');
    let board: TBoard;
    if (isDirectRef(parsed)) {
      board = await this.api.get<TBoard>(`/boards/${encodeURIComponent(parsed)}`, { fields: BOARD_FIELDS });
    } else {
      const boards = await this.memberBoards(includeClosed);
      board = pick(boards, parsed, (b) => [b.name], 'Дошку');
    }
    await this.assertBoard(board.id);
    return board;
  }

  private async memberBoards(includeClosed: boolean): Promise<TBoard[]> {
    const boards = await this.api.get<TBoard[]>('/members/me/boards', {
      filter: includeClosed ? 'all' : 'open',
      fields: BOARD_FIELDS,
      organization: true,
      organization_fields: 'displayName'
    });
    const allowed = await this.allowedBoards();
    return allowed ? boards.filter((b) => allowed.has(b.id)) : boards;
  }

  private async boardContext(idBoard: string): Promise<BoardContext> {
    const board = await this.api.get<TBoard & { lists: TList[]; labels: TLabel[]; members: TMember[] }>(
      `/boards/${idBoard}`,
      {
        fields: BOARD_FIELDS,
        lists: 'all',
        list_fields: 'name,closed,pos',
        labels: 'all',
        label_fields: 'name,color',
        labels_limit: 1000,
        members: 'all',
        member_fields: 'fullName,username'
      }
    );
    const { lists, labels, members, ...rest } = board;
    return { board: rest, lists: lists.sort((a, b) => a.pos - b.pos), labels, members };
  }

  private async resolveCard(ref: string): Promise<TCard> {
    const parsed = parseRef(ref, 'c');
    if (!isDirectRef(parsed)) {
      throw new Error('Картку задають id, shortLink або посиланням trello.com/c/... Знайдіть її через list_cards або search.');
    }
    const card = await this.api.get<TCard>(`/cards/${encodeURIComponent(parsed)}`, { fields: CARD_LIST_FIELDS });
    await this.assertBoard(card.idBoard);
    return card;
  }

  private labelIds(ctx: BoardContext, refs: string[]): string[] {
    return refs.map((ref) => pick(ctx.labels, ref, (l) => [l.name, l.color ?? ''].filter(Boolean), 'Мітку').id);
  }

  private async memberIds(ctx: BoardContext, refs: string[]): Promise<string[]> {
    const out: string[] = [];
    for (const ref of refs) {
      if (norm(ref) === 'me' || norm(ref) === 'я') {
        out.push((await this.whoamiRaw()).id);
        continue;
      }
      out.push(pick(ctx.members, ref, (m) => [m.username, m.fullName], 'Учасника').id);
    }
    return out;
  }

  private cardView(card: TCard, ctx: BoardContext, descLimit: number) {
    const list = ctx.lists.find((l) => l.id === card.idList);
    const view: Record<string, unknown> = {
      id: card.id,
      name: card.name,
      url: card.shortUrl,
      list: list?.name ?? card.idList,
      listId: card.idList
    };
    const labels = card.idLabels
      .map((id) => ctx.labels.find((l) => l.id === id))
      .filter(Boolean)
      .map((l) => l!.name || l!.color);
    if (labels.length) view.labels = labels;
    const members = card.idMembers.map((id) => ctx.members.find((m) => m.id === id)?.fullName ?? id);
    if (members.length) view.members = members;
    if (card.start) view.start = card.start;
    if (card.due) view.due = card.due;
    if (card.due) view.dueComplete = card.dueComplete;
    if (card.closed) view.archived = true;
    view.lastActivity = card.dateLastActivity;
    if (card.desc && descLimit > 0) view.desc = card.desc.length > descLimit ? `${card.desc.slice(0, descLimit)}…` : card.desc;
    const b = card.badges;
    if (b) {
      const badges: Record<string, unknown> = {};
      if (b.comments) badges.comments = b.comments;
      if (b.checkItems) badges.checklist = `${b.checkItemsChecked}/${b.checkItems}`;
      if (b.attachments) badges.attachments = b.attachments;
      if (Object.keys(badges).length) view.badges = badges;
    }
    return view;
  }

  // --- читання -----------------------------------------------------------

  async whoami() {
    const me = await this.whoamiRaw();
    const boards = await this.memberBoards(false);
    return {
      id: me.id,
      username: me.username,
      fullName: me.fullName,
      url: me.url,
      openBoards: boards.length,
      boardRestriction: this.config.allowedBoards.length ? 'обмежено списком TRELLO_ALLOWED_BOARDS' : 'немає',
      writeEnabled: this.config.TRELLO_WRITE_ENABLED
    };
  }

  async listBoards(opts: { includeClosed: boolean }) {
    const boards = await this.memberBoards(opts.includeClosed);
    return {
      boards: boards
        .sort((a, b) => (b.dateLastActivity ?? '').localeCompare(a.dateLastActivity ?? ''))
        .map((b) => ({
          id: b.id,
          name: b.name,
          url: b.url,
          workspace: b.organization?.displayName ?? null,
          closed: b.closed || undefined,
          lastActivity: b.dateLastActivity
        }))
    };
  }

  async getBoard(ref: string, includeClosedLists: boolean) {
    const board = await this.resolveBoard(ref);
    const ctx = await this.boardContext(board.id);
    const cards = await this.api.get<Array<{ idList: string }>>(`/boards/${board.id}/cards/open`, { fields: 'idList' });
    const counts = new Map<string, number>();
    for (const c of cards) counts.set(c.idList, (counts.get(c.idList) ?? 0) + 1);
    return {
      id: board.id,
      name: board.name,
      url: board.url,
      closed: board.closed || undefined,
      desc: board.desc || undefined,
      lists: ctx.lists
        .filter((l) => includeClosedLists || !l.closed)
        .map((l) => ({ id: l.id, name: l.name, openCards: counts.get(l.id) ?? 0, archived: l.closed || undefined })),
      labels: ctx.labels.map((l) => ({ id: l.id, name: l.name, color: l.color })),
      members: ctx.members.map((m) => ({ id: m.id, fullName: m.fullName, username: m.username }))
    };
  }

  async listCards(opts: {
    board: string;
    list?: string;
    label?: string;
    member?: string;
    due?: 'overdue' | 'next_7_days' | 'has_due' | 'no_due';
    includeArchived: boolean;
    limit: number;
  }) {
    const board = await this.resolveBoard(opts.board);
    const ctx = await this.boardContext(board.id);
    let path = `/boards/${board.id}/cards/${opts.includeArchived ? 'all' : 'open'}`;
    if (opts.list) {
      const list = pick(ctx.lists, opts.list, (l) => [l.name], 'Список');
      path = `/lists/${list.id}/cards`;
    }
    let cards = await this.api.get<TCard[]>(path, {
      fields: CARD_LIST_FIELDS,
      ...(opts.list ? { filter: opts.includeArchived ? 'all' : 'open' } : {})
    });

    if (opts.label) {
      const [labelId] = this.labelIds(ctx, [opts.label]);
      cards = cards.filter((c) => c.idLabels.includes(labelId!));
    }
    if (opts.member) {
      const [memberId] = await this.memberIds(ctx, [opts.member]);
      cards = cards.filter((c) => c.idMembers.includes(memberId!));
    }
    if (opts.due) {
      const now = Date.now();
      const week = now + 7 * 86400_000;
      cards = cards.filter((c) => {
        const due = c.due ? Date.parse(c.due) : NaN;
        switch (opts.due) {
          case 'overdue':
            return !Number.isNaN(due) && due < now && !c.dueComplete;
          case 'next_7_days':
            return !Number.isNaN(due) && due >= now && due <= week && !c.dueComplete;
          case 'has_due':
            return !Number.isNaN(due);
          case 'no_due':
            return Number.isNaN(due);
          default:
            return true;
        }
      });
    }

    // Порядок як на дошці: за списками, потім за позицією в списку.
    const listOrder = new Map(ctx.lists.map((l, i) => [l.id, i]));
    cards.sort((a, b) => (listOrder.get(a.idList) ?? 0) - (listOrder.get(b.idList) ?? 0) || a.pos - b.pos);

    return {
      board: { id: board.id, name: board.name },
      total: cards.length,
      truncated: cards.length > opts.limit || undefined,
      cards: cards.slice(0, opts.limit).map((c) => this.cardView(c, ctx, 200))
    };
  }

  async myCards(limit: number) {
    const cards = await this.api.get<TCard[]>('/members/me/cards', { filter: 'open', fields: CARD_LIST_FIELDS });
    const allowed = await this.allowedBoards();
    const visible = allowed ? cards.filter((c) => allowed.has(c.idBoard)) : cards;
    const contexts = new Map<string, BoardContext>();
    const out = [];
    for (const card of visible.slice(0, limit)) {
      let ctx = contexts.get(card.idBoard);
      if (!ctx) {
        ctx = await this.boardContext(card.idBoard);
        contexts.set(card.idBoard, ctx);
      }
      out.push({ board: ctx.board.name, ...this.cardView(card, ctx, 0) });
    }
    return { total: visible.length, truncated: visible.length > limit || undefined, cards: out };
  }

  async getCard(ref: string, commentsLimit: number) {
    const base = await this.resolveCard(ref);
    const [card, ctx, comments] = await Promise.all([
      this.api.get<TCard & { checklists: TChecklist[]; attachments: unknown[]; customFieldItems: unknown[] }>(
        `/cards/${base.id}`,
        {
          fields: `${CARD_LIST_FIELDS},url`,
          checklists: 'all',
          checklist_fields: 'name,pos',
          attachments: true,
          attachment_fields: 'name,url,date,bytes,mimeType',
          customFieldItems: true
        }
      ),
      this.boardContext(base.idBoard),
      commentsLimit > 0
        ? this.api.get<TAction[]>(`/cards/${base.id}/actions`, {
            filter: 'commentCard',
            limit: commentsLimit,
            memberCreator_fields: 'fullName,username'
          })
        : Promise.resolve([] as TAction[])
    ]);

    const view = this.cardView(card, ctx, Number.MAX_SAFE_INTEGER);
    view.board = { id: ctx.board.id, name: ctx.board.name };

    view.checklists = card.checklists
      .sort((a, b) => a.pos - b.pos)
      .map((cl) => ({
        id: cl.id,
        name: cl.name,
        items: cl.checkItems
          .sort((a, b) => a.pos - b.pos)
          .map((it: TCheckItem) => ({ id: it.id, text: it.name, done: it.state === 'complete', due: it.due ?? undefined }))
      }));

    const attachments = card.attachments as Array<{ name: string; url: string; date: string; bytes: number | null; mimeType: string }>;
    if (attachments.length) {
      view.attachments = attachments.map((a) => ({ name: a.name, url: a.url, date: a.date, bytes: a.bytes ?? undefined, mimeType: a.mimeType || undefined }));
    }

    const items = card.customFieldItems as Array<{ idCustomField: string; value?: Record<string, string>; idValue?: string }>;
    if (items.length) {
      const fields = await this.api.get<TCustomField[]>(`/boards/${ctx.board.id}/customFields`);
      view.customFields = Object.fromEntries(
        items.map((item) => {
          const field = fields.find((f) => f.id === item.idCustomField);
          const option = item.idValue ? field?.options?.find((o) => o.id === item.idValue)?.value.text : undefined;
          const raw = item.value ? Object.values(item.value)[0] : undefined;
          return [field?.name ?? item.idCustomField, option ?? raw ?? null];
        })
      );
    }

    view.comments = comments.map((a) => ({
      id: a.id,
      date: a.date,
      by: a.memberCreator?.fullName ?? a.idMemberCreator,
      text: a.data.text ?? ''
    }));
    return view;
  }

  async search(opts: { query: string; board?: string; limit: number }) {
    let idBoards: string | undefined;
    if (opts.board) {
      idBoards = (await this.resolveBoard(opts.board)).id;
    } else {
      const allowed = await this.allowedBoards();
      if (allowed) idBoards = [...allowed].join(',');
    }
    const result = await this.api.get<{ cards: Array<TCard & { board?: { name: string }; list?: { name: string } }> }>('/search', {
      query: opts.query,
      modelTypes: 'cards',
      cards_limit: opts.limit,
      card_fields: 'name,shortUrl,idBoard,idList,closed,due,dueComplete,dateLastActivity',
      card_board: true,
      board_fields: 'name',
      card_list: true,
      partial: true,
      ...(idBoards ? { idBoards } : {})
    });
    return {
      cards: result.cards.map((c) => ({
        id: c.id,
        name: c.name,
        url: c.shortUrl,
        board: c.board?.name ?? c.idBoard,
        list: c.list?.name ?? c.idList,
        due: c.due ?? undefined,
        archived: c.closed || undefined,
        lastActivity: c.dateLastActivity
      }))
    };
  }

  async boardActivity(opts: { board: string; limit: number; since?: string }) {
    const board = await this.resolveBoard(opts.board);
    const actions = await this.api.get<TAction[]>(`/boards/${board.id}/actions`, {
      limit: opts.limit,
      since: opts.since,
      filter: [
        'createCard',
        'updateCard',
        'commentCard',
        'deleteCard',
        'copyCard',
        'moveCardToBoard',
        'moveCardFromBoard',
        'addMemberToCard',
        'removeMemberFromCard',
        'addChecklistToCard',
        'updateCheckItemStateOnCard',
        'addAttachmentToCard',
        'createList',
        'updateList'
      ].join(','),
      memberCreator_fields: 'fullName,username'
    });
    return {
      board: { id: board.id, name: board.name },
      actions: actions.map((a) => {
        const d = a.data;
        const entry: Record<string, unknown> = {
          date: a.date,
          type: a.type,
          by: a.memberCreator?.fullName ?? a.idMemberCreator
        };
        if (d.card) entry.card = { id: d.card.id, name: d.card.name };
        if (d.list) entry.list = d.list.name;
        if (d.listBefore && d.listAfter) entry.moved = `${d.listBefore.name} → ${d.listAfter.name}`;
        if (d.checkItem) entry.checkItem = `${d.checkItem.name} (${d.checkItem.state})`;
        if (d.member) entry.member = d.member.name;
        if (a.type === 'commentCard' && d.text) entry.text = d.text.length > 500 ? `${d.text.slice(0, 500)}…` : d.text;
        if (a.type === 'updateCard' && d.old) {
          const changed = Object.keys(d.old).filter((k) => k !== 'idList');
          if (changed.length) entry.changed = changed;
        }
        return entry;
      })
    };
  }

  // --- запис -------------------------------------------------------------

  private async resolveList(listRef: string, boardRef?: string): Promise<{ list: TList; ctx: BoardContext }> {
    if (ID_RE.test(listRef.trim())) {
      const list = await this.api.get<TList>(`/lists/${listRef.trim()}`, { fields: 'name,closed,pos,idBoard' });
      await this.assertBoard(list.idBoard!);
      return { list, ctx: await this.boardContext(list.idBoard!) };
    }
    if (!boardRef) throw new Error('Список задано назвою — вкажіть також дошку (board).');
    const board = await this.resolveBoard(boardRef);
    const ctx = await this.boardContext(board.id);
    const list = pick(
      ctx.lists.filter((l) => !l.closed),
      listRef,
      (l) => [l.name],
      'Список'
    );
    return { list, ctx };
  }

  async createCard(opts: {
    list: string;
    board?: string;
    name: string;
    desc?: string;
    due?: string;
    start?: string;
    labels?: string[];
    members?: string[];
    position: 'top' | 'bottom';
  }) {
    const { list, ctx } = await this.resolveList(opts.list, opts.board);
    const body: Record<string, unknown> = { idList: list.id, name: opts.name, pos: opts.position };
    if (opts.desc) body.desc = opts.desc;
    if (opts.due) body.due = toIso(opts.due, 'due');
    if (opts.start) body.start = toIso(opts.start, 'start');
    if (opts.labels?.length) body.idLabels = this.labelIds(ctx, opts.labels).join(',');
    if (opts.members?.length) body.idMembers = (await this.memberIds(ctx, opts.members)).join(',');
    this.countWrite();
    const card = await this.api.post<TCard>('/cards', body);
    log.info({ op: 'trello.card.create', cardId: card.id, boardId: ctx.board.id, listId: list.id }, 'card created');
    return { created: this.cardView(card, ctx, 0) };
  }

  async updateCard(opts: {
    card: string;
    name?: string;
    desc?: string;
    due?: string | null;
    start?: string | null;
    dueComplete?: boolean;
    list?: string;
    board?: string;
    position?: 'top' | 'bottom';
    addLabels?: string[];
    removeLabels?: string[];
    addMembers?: string[];
    removeMembers?: string[];
    archived?: boolean;
  }) {
    const card = await this.resolveCard(opts.card);
    let ctx = await this.boardContext(card.idBoard);
    const body: Record<string, unknown> = {};
    const changed: string[] = [];

    if (opts.name !== undefined) (body.name = opts.name), changed.push('name');
    if (opts.desc !== undefined) (body.desc = opts.desc), changed.push('desc');
    if (opts.due !== undefined) (body.due = opts.due ? toIso(opts.due, 'due') : null), changed.push('due');
    if (opts.start !== undefined) (body.start = opts.start ? toIso(opts.start, 'start') : null), changed.push('start');
    if (opts.dueComplete !== undefined) (body.dueComplete = opts.dueComplete), changed.push('dueComplete');
    if (opts.archived !== undefined) (body.closed = opts.archived), changed.push('archived');

    if (opts.list || opts.board) {
      if (!opts.list) throw new Error('Для перенесення на іншу дошку вкажіть і список (list).');
      const target = await this.resolveList(opts.list, opts.board ?? ctx.board.id);
      body.idList = target.list.id;
      if (target.ctx.board.id !== card.idBoard) {
        body.idBoard = target.ctx.board.id;
        // Мітки належать дошці: на чужій дошці вони втрачаються.
        body.idLabels = '';
        changed.push('board');
      }
      changed.push('list');
      ctx = target.ctx;
      body.pos = opts.position ?? 'bottom';
    } else if (opts.position) {
      body.pos = opts.position;
      changed.push('position');
    }

    if (opts.addLabels?.length || opts.removeLabels?.length) {
      if (body.idBoard) throw new Error('Мітки змінюйте окремим викликом після перенесення на іншу дошку.');
      const set = new Set(card.idLabels);
      for (const id of this.labelIds(ctx, opts.addLabels ?? [])) set.add(id);
      for (const id of this.labelIds(ctx, opts.removeLabels ?? [])) set.delete(id);
      body.idLabels = [...set].join(',');
      changed.push('labels');
    }
    if (opts.addMembers?.length || opts.removeMembers?.length) {
      const set = new Set(card.idMembers);
      for (const id of await this.memberIds(ctx, opts.addMembers ?? [])) set.add(id);
      for (const id of await this.memberIds(ctx, opts.removeMembers ?? [])) set.delete(id);
      body.idMembers = [...set].join(',');
      changed.push('members');
    }

    if (!changed.length) throw new Error('Не вказано жодної зміни.');
    this.countWrite();
    const updated = await this.api.put<TCard>(`/cards/${card.id}`, body);
    log.info({ op: 'trello.card.update', cardId: card.id, boardId: updated.idBoard, changed }, 'card updated');
    return { changed, card: this.cardView(updated, ctx, 0) };
  }

  async addComment(opts: { card: string; text: string }) {
    const card = await this.resolveCard(opts.card);
    this.countWrite();
    const action = await this.api.post<TAction>(`/cards/${card.id}/actions/comments`, { text: opts.text });
    log.info({ op: 'trello.comment.add', cardId: card.id, commentId: action.id, length: opts.text.length }, 'comment added');
    return { commentId: action.id, card: { id: card.id, name: card.name, url: card.shortUrl } };
  }

  async addChecklistItems(opts: { card: string; checklist: string; items: string[] }) {
    const card = await this.resolveCard(opts.card);
    const checklists = await this.api.get<TChecklist[]>(`/cards/${card.id}/checklists`, { fields: 'name' });
    let checklist = checklists.find((c) => c.id === opts.checklist || norm(c.name) === norm(opts.checklist));
    let createdChecklist = false;
    if (!checklist) {
      this.countWrite();
      checklist = await this.api.post<TChecklist>(`/cards/${card.id}/checklists`, { name: opts.checklist });
      createdChecklist = true;
    }
    const added: Array<{ id: string; text: string }> = [];
    for (const text of opts.items) {
      this.countWrite();
      const item = await this.api.post<TCheckItem>(`/checklists/${checklist.id}/checkItems`, { name: text, pos: 'bottom' });
      added.push({ id: item.id, text: item.name });
    }
    log.info(
      { op: 'trello.checklist.add', cardId: card.id, checklistId: checklist.id, createdChecklist, items: added.length },
      'checklist items added'
    );
    return { checklist: { id: checklist.id, name: checklist.name, created: createdChecklist }, added };
  }

  async setChecklistItem(opts: { card: string; item: string; done?: boolean; text?: string }) {
    const card = await this.resolveCard(opts.card);
    const checklists = await this.api.get<TChecklist[]>(`/cards/${card.id}/checklists`, { fields: 'name' });
    const all = checklists.flatMap((c) => c.checkItems);
    const item = pick(all, opts.item, (i) => [i.name], 'Пункт чекліста');
    const body: Record<string, unknown> = {};
    if (opts.done !== undefined) body.state = opts.done ? 'complete' : 'incomplete';
    if (opts.text !== undefined) body.name = opts.text;
    if (!Object.keys(body).length) throw new Error('Вкажіть done або text.');
    this.countWrite();
    const updated = await this.api.put<TCheckItem>(`/cards/${card.id}/checkItem/${item.id}`, body);
    log.info({ op: 'trello.checkitem.update', cardId: card.id, checkItemId: item.id, fields: Object.keys(body) }, 'check item updated');
    return { id: updated.id, text: updated.name, done: updated.state === 'complete' };
  }

  async createList(opts: { board: string; name: string; position: 'top' | 'bottom' }) {
    const board = await this.resolveBoard(opts.board, false);
    this.countWrite();
    const list = await this.api.post<TList>('/lists', { name: opts.name, idBoard: board.id, pos: opts.position });
    log.info({ op: 'trello.list.create', boardId: board.id, listId: list.id }, 'list created');
    return { created: { id: list.id, name: list.name, board: board.name } };
  }
}

/** Дата лише з днем — полудень UTC, щоб день не з'їхав у жодному поясі. */
function toIso(value: string, field: string): string {
  const trimmed = value.trim();
  const candidate = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T12:00:00Z` : trimmed;
  const parsed = new Date(candidate);
  if (Number.isNaN(parsed.getTime())) throw new Error(`Некоректна дата в ${field}: ${value}`);
  return parsed.toISOString();
}

let service: TrelloService | undefined;

export function getService(config: Config): TrelloService {
  service ??= new TrelloService(config);
  return service;
}

export { TrelloError };
