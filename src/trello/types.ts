/** Мінімальні типи відповідей Trello REST API — лише поля, які запитує сервіс. */

export interface TMember {
  id: string;
  username: string;
  fullName: string;
  url?: string;
}

export interface TBoard {
  id: string;
  name: string;
  desc?: string;
  url?: string;
  shortLink?: string;
  closed?: boolean;
  idOrganization?: string | null;
  dateLastActivity?: string | null;
  organization?: { displayName: string } | null;
}

export interface TList {
  id: string;
  name: string;
  closed: boolean;
  pos: number;
  idBoard?: string;
}

export interface TLabel {
  id: string;
  name: string;
  color: string | null;
}

export interface TCard {
  id: string;
  name: string;
  desc: string;
  url?: string;
  shortUrl: string;
  shortLink: string;
  idBoard: string;
  idList: string;
  idLabels: string[];
  idMembers: string[];
  due: string | null;
  dueComplete: boolean;
  start: string | null;
  closed: boolean;
  dateLastActivity: string;
  pos: number;
  badges?: {
    comments: number;
    checkItems: number;
    checkItemsChecked: number;
    attachments: number;
  };
}

export interface TCheckItem {
  id: string;
  name: string;
  state: 'complete' | 'incomplete';
  pos: number;
  due?: string | null;
}

export interface TChecklist {
  id: string;
  name: string;
  pos: number;
  checkItems: TCheckItem[];
}

export interface TCustomField {
  id: string;
  name: string;
  type: string;
  options?: Array<{ id: string; value: { text: string } }>;
}

export interface TAction {
  id: string;
  type: string;
  date: string;
  idMemberCreator: string;
  memberCreator?: { fullName: string; username: string };
  data: {
    text?: string;
    card?: { id: string; name: string };
    list?: { id: string; name: string };
    listBefore?: { id: string; name: string };
    listAfter?: { id: string; name: string };
    checkItem?: { id: string; name: string; state: string };
    member?: { id: string; name: string };
    old?: Record<string, unknown>;
  };
}
