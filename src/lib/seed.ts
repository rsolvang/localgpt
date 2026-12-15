import { createChat, createFolder, type DB, insertMessage, updateChat } from './db';
import { newId } from './ids';

const DAY = 86400000;
const SAMPLES: [string, number, string, string][] = [
  [
    'Sourdough starter troubleshooting',
    0,
    'My starter smells like acetone. Is it dead?',
    'Not dead — **hungry**. An acetone smell means it ran out of food. Feed it 1:1:1 twice a day for two days.',
  ],
  [
    'Rust lifetimes explained',
    0,
    'Why does the borrow checker reject this?',
    "Because the returned reference could outlive `s`. Add a lifetime parameter:\n\n```rust\nfn first<'a>(s: &'a str) -> &'a str { &s[..1] }\n```",
  ],
  [
    'Trip ideas for Lisbon',
    1,
    'Three days in Lisbon in November — what should I see?',
    'Alfama on day one, Belém and the LX Factory on day two, and a day trip to Sintra.',
  ],
  ['Compare index funds', 4, 'VTI vs VOO?', 'VOO tracks the S&P 500; VTI holds the whole US market, including small caps.'],
  ['Kokoro voice settings', 6, 'Which Kokoro voice sounds most natural?', 'af_heart and af_bella are the most natural in most listening tests.'],
  ['Postgres index tuning', 12, 'Query is slow on a 40M row table', 'Check `EXPLAIN ANALYZE` first. A partial index on the filtered column usually helps.'],
  ['Birthday gift for dad', 25, 'He likes woodworking and coffee', 'A hand-forged chisel set or a manual burr grinder.'],
  ['Learning Arabic calligraphy', 70, 'Where should I start?', 'Start with Naskh and a 3.8 mm reed pen.'],
  ['Tax questions 2025', 300, 'Can I deduct my home office?', 'If it is used regularly and exclusively for work, yes.'],
];

/** Dev-only demo data spread across dates, plus one folder. */
export async function seedDemo(db: DB) {
  const work = await createFolder(db, 'Work');
  for (const [title, ago, q, a] of SAMPLES) {
    const chat = await createChat(db, { title });
    const t = Date.now() - ago * DAY - 3600000;
    await insertMessage(db, { id: newId(), chatId: chat.id, role: 'user', content: q, status: 'done', createdAt: t });
    await insertMessage(db, { id: newId(), chatId: chat.id, role: 'assistant', content: a, status: 'done', createdAt: t + 1000 });
    await db.runAsync('UPDATE chats SET updated_at=? WHERE id=?', t + 1000, chat.id);
    if (/Postgres|Rust/.test(title)) await updateChat(db, chat.id, { folderId: work.id });
    if (/Sourdough/.test(title)) await updateChat(db, chat.id, { pinned: true });
  }
}
