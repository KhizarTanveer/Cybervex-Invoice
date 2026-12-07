// Runs against a real MongoDB (MONGODB_TEST_URI, default the local server) in a
// throwaway database that is dropped afterwards. Skipped if MongoDB isn't running.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MongoClient } from 'mongodb';
import bcrypt from 'bcryptjs';
import { ensureIndexes } from './db.js';
import { createApp } from './app.js';
import { migrate } from './scripts/migrate-lib.js';

const uri = process.env.MONGODB_TEST_URI || 'mongodb://127.0.0.1:27017';
let client;
try {
  client = new MongoClient(uri, { serverSelectionTimeoutMS: 1500 });
  await client.connect();
} catch {
  client = null;
}

describe.skipIf(!client)('API server on MongoDB', () => {
  const db = client?.db(`cybervex_test_${Date.now()}`);
  const sent = [];
  let server;
  let base;

  const call = async (path, { method = 'GET', body, token } = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json() };
  };
  const login = async (email, password) => (await call('/api/auth/login', { method: 'POST', body: { email, password } })).body.token;

  beforeAll(async () => {
    await ensureIndexes(db);
    const hash = await bcrypt.hash('correct horse', 4);
    await db.collection('users').insertMany([
      { _id: 'user-a', email: 'a@example.test', passwordHash: hash },
      { _id: 'user-b', email: 'b@example.test', passwordHash: hash },
    ]);
    const app = createApp({
      db,
      env: { JWT_SECRET: 'x'.repeat(40), SMTP_USER: 'mail@example.test', SMTP_PASS: 'p' },
      sendMail: async (m) => { sent.push(m); },
    });
    await new Promise((r) => { server = app.listen(0, '127.0.0.1', r); });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    server?.close();
    await db?.dropDatabase();
    await client?.close();
  });

  it('signs in only with the right password', async () => {
    expect((await call('/api/auth/login', { method: 'POST', body: { email: 'a@example.test', password: 'nope' } })).status).toBe(401);
    const ok = await call('/api/auth/login', { method: 'POST', body: { email: ' A@Example.test ', password: 'correct horse' } });
    expect(ok.status).toBe(200);
    expect(ok.body.user).toEqual({ id: 'user-a', email: 'a@example.test' });
    expect((await call('/api/auth/me', { token: ok.body.token })).body.user.id).toBe('user-a');
  });

  it('refuses requests without a valid login', async () => {
    expect((await call('/api/invoices')).status).toBe(401);
    expect((await call('/api/invoices', { token: 'forged' })).status).toBe(401);
  });

  it('saves, lists, updates and deletes invoices, newest first', async () => {
    const t = await login('a@example.test', 'correct horse');
    const one = { id: 'inv-1', number: 'CVD-2026-0001', updatedAt: '2026-01-01T00:00:00Z', total: 1 };
    const two = { id: 'inv-2', number: 'CVD-2026-0002', updatedAt: '2026-02-01T00:00:00Z', total: 2 };
    expect((await call('/api/invoices', { method: 'PUT', token: t, body: { invoices: [one, two] } })).status).toBe(200);
    expect((await call('/api/invoices', { token: t })).body.map((i) => i.id)).toEqual(['inv-2', 'inv-1']);

    await call('/api/invoices', { method: 'PUT', token: t, body: { invoices: [{ ...one, total: 9, updatedAt: '2026-03-01T00:00:00Z' }] } });
    const list = (await call('/api/invoices', { token: t })).body;
    expect(list).toHaveLength(2);
    expect(list[0]).toMatchObject({ id: 'inv-1', total: 9 });

    await call('/api/invoices/delete', { method: 'POST', token: t, body: { ids: ['inv-2'] } });
    expect((await call('/api/invoices', { token: t })).body.map((i) => i.id)).toEqual(['inv-1']);
  });

  it('blocks a duplicate invoice number in the same account, ignoring case and spaces', async () => {
    const t = await login('a@example.test', 'correct horse');
    const dup = await call('/api/invoices', { method: 'PUT', token: t, body: { invoices: [{ id: 'inv-x', number: ' cvd-2026-0001 ' }] } });
    expect(dup.status).toBe(409);
    expect(dup.body.error).toMatch(/already used/);
  });

  it('keeps each account’s data separate', async () => {
    const tb = await login('b@example.test', 'correct horse');
    expect((await call('/api/invoices', { token: tb })).body).toEqual([]);
    // The same number is fine in another account, and B can't delete A's invoice.
    expect((await call('/api/invoices', { method: 'PUT', token: tb, body: { invoices: [{ id: 'inv-b', number: 'CVD-2026-0001' }] } })).status).toBe(200);
    await call('/api/invoices/delete', { method: 'POST', token: tb, body: { ids: ['inv-1'] } });
    const ta = await login('a@example.test', 'correct horse');
    expect((await call('/api/invoices', { token: ta })).body.map((i) => i.id)).toEqual(['inv-1']);
  });

  it('stores one settings record per account', async () => {
    const t = await login('a@example.test', 'correct horse');
    expect((await call('/api/settings', { token: t })).body).toEqual({ data: null });
    await call('/api/settings', { method: 'PUT', token: t, body: { data: { business: { brandName: 'Cybervex' }, counters: { 'CVD-2026': 2 } } } });
    expect((await call('/api/settings', { token: t })).body.data.counters['CVD-2026']).toBe(2);
    const tb = await login('b@example.test', 'correct horse');
    expect((await call('/api/settings', { token: tb })).body).toEqual({ data: null });
  });

  it('emails a PDF', async () => {
    const t = await login('a@example.test', 'correct horse');
    const bad = await call('/api/email', { method: 'POST', token: t, body: { to: 'not-an-email', subject: 'x', pdfBase64: 'AAAA' } });
    expect(bad.status).toBe(400);
    const ok = await call('/api/email', { method: 'POST', token: t, body: { to: 'client@example.test', subject: 'Invoice', text: 'Hi', filename: 'a.pdf', pdfBase64: 'JVBERi0=' } });
    expect(ok.status).toBe(200);
    expect(sent.at(-1)).toMatchObject({ to: 'client@example.test', subject: 'Invoice' });
    expect(sent.at(-1).attachments[0]).toMatchObject({ filename: 'a.pdf', content: 'JVBERi0=' });
  });

  it('migrates Supabase rows, keeping the user id and password, and can run twice', async () => {
    const rows = {
      cybervex_invoices: [
        { id: 'old-1', user_id: 'sb-user', number: 'CVD-2025-0001', data: { id: 'old-1', number: 'CVD-2025-0001', total: 100 }, updated_at: '2025-05-01T00:00:00Z' },
        { id: 'old-2', user_id: 'sb-user', number: 'CVD-2025-0002', data: { id: 'old-2', number: 'CVD-2025-0002', total: 200 }, updated_at: '2025-06-01T00:00:00Z' },
      ],
      cybervex_settings: [{ user_id: 'sb-user', data: { business: { brandName: 'Cybervex Digital' }, counters: { 'CVD-2025': 2 } }, updated_at: '2025-06-01T00:00:00Z' }],
    };
    const supabase = {
      from: (t) => ({ select: () => ({ order: () => ({ range: async (from, to) => ({ data: rows[t].slice(from, to + 1), error: null }) }) }) }),
    };
    const accounts = [{ id: 'sb-user', email: 'Owner@Example.test', password: 'old supabase pw' }];
    await migrate({ supabase, db, accounts, log: () => {} });
    const report = await migrate({ supabase, db, accounts, log: () => {} });
    expect(report[0]).toMatchObject({ userId: 'sb-user', invoices: 2, verified: 2, settingsOk: true });
    expect(await db.collection('invoices').countDocuments({ userId: 'sb-user' })).toBe(2);

    const t = await login('owner@example.test', 'old supabase pw');
    expect(t).toBeTruthy();
    expect((await call('/api/invoices', { token: t })).body.map((i) => i.total)).toEqual([200, 100]);
    expect((await call('/api/settings', { token: t })).body.data.business.brandName).toBe('Cybervex Digital');
  });
});
