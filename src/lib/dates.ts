import type { Chat } from './db';

export interface ChatSection {
  key: string;
  title: string;
  data: Chat[];
}

const DAY = 86400000;
const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];

/** Drawer sections: Pinned, Today, Yesterday, Previous 7/30 days, then by month. Foldered chats are excluded. */
export function groupChats(chats: Chat[], now = new Date()): ChatSection[] {
  const today = midnight(now);
  const sections = new Map<string, ChatSection>();
  const add = (key: string, title: string, c: Chat) => {
    if (!sections.has(key)) sections.set(key, { key, title, data: [] });
    sections.get(key)!.data.push(c);
  };
  const order = ['pinned', 'today', 'yesterday', 'week', 'month'];
  for (const c of [...chats].sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (c.folderId) continue;
    if (c.pinned) {
      add('pinned', 'Pinned', c);
      continue;
    }
    const days = Math.round((today - midnight(new Date(c.updatedAt))) / DAY);
    if (days <= 0) add('today', 'Today', c);
    else if (days === 1) add('yesterday', 'Yesterday', c);
    else if (days <= 7) add('week', 'Previous 7 days', c);
    else if (days <= 30) add('month', 'Previous 30 days', c);
    else {
      const d = new Date(c.updatedAt);
      const key = `${d.getFullYear()}-${String(d.getMonth()).padStart(2, '0')}`;
      add(key, d.getFullYear() === now.getFullYear() ? MONTHS[d.getMonth()] : `${MONTHS[d.getMonth()]} ${d.getFullYear()}`, c);
    }
  }
  return [...sections.values()].sort((a, b) => {
    const ia = order.indexOf(a.key);
    const ib = order.indexOf(b.key);
    if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
    return b.key.localeCompare(a.key);
  });
}
