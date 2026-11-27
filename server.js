import 'dotenv/config';
import express from 'express';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import fs from 'node:fs/promises';
import path from 'node:path';

const app = express();
const PORT = Number(process.env.PORT || 3000);
const DATA_FILE = path.resolve('data/events.json');
const events = new Map();
let connected = false;
let lastCheck = null;
let message = 'Ожидаю настройки почты.';
let polling = false;

async function loadSaved() {
  try {
    const saved = JSON.parse(await fs.readFile(DATA_FILE, 'utf8'));
    for (const item of saved) events.set(item.id, item);
  } catch {}
}
async function save() {
  await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
  await fs.writeFile(DATA_FILE, JSON.stringify([...events.values()].slice(-300), null, 2));
}
function getText(parsed) {
  return `${parsed.subject || ''}\n${parsed.text || ''}`.replace(/\s+/g, ' ').trim();
}
function extractPrice(text) {
  const match = text.match(/(?:₽|руб\.?|RUB)\s?[\d\s.,]+|[\d\s.,]+\s?(?:₽|руб\.?|RUB)/i);
  return match ? match[0].trim() : '';
}
function makeEvent(parsed, uid) {
  const text = getText(parsed);
  const subject = parsed.subject || 'Уведомление Playerok';
  const saleWords = /(оплатил|оплач[её]н|покупк[аеиу]|заказ оплачен|продан|успешн[ао] оплачен)/i;
  const eventText = `${subject} ${text}`;
  return {
    id: String(uid),
    subject,
    title: subject,
    sender: parsed.from?.text || '',
    price: extractPrice(eventText),
    status: saleWords.test(eventText) ? 'sale' : 'review',
    receivedAt: parsed.date ? parsed.date.toISOString() : new Date().toISOString()
  };
}
async function pollMailbox() {
  if (polling) return;
  if (!process.env.MAIL_USER || !process.env.MAIL_APP_PASSWORD) {
    connected = false;
    message = 'Добавь MAIL_USER и MAIL_APP_PASSWORD в переменные окружения хостинга.';
    lastCheck = new Date().toISOString();
    return;
  }
  polling = true;
  const client = new ImapFlow({
    host: process.env.IMAP_HOST || 'imap.mail.ru',
    port: Number(process.env.IMAP_PORT || 993),
    secure: true,
    auth: { user: process.env.MAIL_USER, pass: process.env.MAIL_APP_PASSWORD },
    logger: false
  });
  try {
    await client.connect();
    connected = true;
    const lock = await client.getMailboxLock('INBOX');
    try {
      const since = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
      for await (const msg of client.fetch({ since }, { uid: true, source: true, envelope: true, internalDate: true })) {
        const parsed = await simpleParser(msg.source);
        const combined = `${parsed.from?.text || ''} ${parsed.subject || ''} ${parsed.text || ''}`;
        if (!/playerok/i.test(combined)) continue;
        const id = String(msg.uid);
        if (!events.has(id)) events.set(id, makeEvent(parsed, msg.uid));
      }
    } finally { lock.release(); }
    await save();
    message = 'Проверка почты выполнена. Статусы писем предварительные.';
  } catch (err) {
    connected = false;
    message = `Ошибка IMAP: ${err.message}`;
    console.error('IMAP polling error:', err.message);
  } finally {
    lastCheck = new Date().toISOString();
    try { await client.logout(); } catch {}
    polling = false;
  }
}

app.use(express.static('public'));
app.get('/api/status', (_req, res) => {
  res.json({
    connected,
    lastCheck,
    message,
    events: [...events.values()].sort((a, b) => new Date(b.receivedAt) - new Date(a.receivedAt))
  });
});
app.get('/health', (_req, res) => res.json({ ok: true }));

await loadSaved();
app.listen(PORT, () => console.log(`Playerok Monitor listening on ${PORT}`));
pollMailbox();
setInterval(pollMailbox, 30000);
