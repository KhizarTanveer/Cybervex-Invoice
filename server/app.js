import express from 'express';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import nodemailer from 'nodemailer';
import { existsSync } from 'node:fs';
import { numberKey, normalizeEmail } from './db.js';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_PDF_BYTES = 8 * 1024 * 1024;
const TOKEN_TTL = '30d';
const DUPLICATE_NUMBER = 'An invoice number is already used by another invoice in your account. Change it and save again.';

/**
 * The API. `env` holds JWT_SECRET, the SMTP_* values and optional CORS_ORIGIN.
 * `sendMail` can be swapped in tests; by default it uses SMTP.
 */
export function createApp({ db, env = process.env, staticDir, sendMail } = {}) {
  if (!env.JWT_SECRET || env.JWT_SECRET.length < 32) {
    throw new Error('JWT_SECRET must be set to a random string of at least 32 characters.');
  }
  const users = db.collection('users');
  const invoices = db.collection('invoices');
  const settings = db.collection('settings');
  const mail = sendMail ?? smtpSender(env);

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 'loopback');

  if (env.CORS_ORIGIN) {
    app.use('/api', (req, res, next) => {
      res.set('Access-Control-Allow-Origin', env.CORS_ORIGIN);
      res.set('Access-Control-Allow-Headers', 'authorization, content-type');
      res.set('Access-Control-Allow-Methods', 'GET, POST, PUT, OPTIONS');
      if (req.method === 'OPTIONS') return res.sendStatus(204);
      next();
    });
  }
  app.use('/api', express.json({ limit: '15mb' }));

  // ---- auth --------------------------------------------------------------------
  const failures = new Map(); // key -> { count, until }
  const LIMIT = 10;
  const WINDOW_MS = 15 * 60 * 1000;

  app.post('/api/auth/login', async (req, res) => {
    const email = normalizeEmail(req.body?.email);
    const password = String(req.body?.password ?? '');
    const key = `${req.ip}|${email}`;
    const f = failures.get(key);
    if (f && f.count >= LIMIT && f.until > Date.now()) {
      return res.status(429).json({ error: 'Too many attempts. Try again in a few minutes.' });
    }
    const user = email ? await users.findOne({ email }) : null;
    const ok = !!user?.passwordHash && (await bcrypt.compare(password, user.passwordHash));
    if (!ok) {
      const next = f && f.until > Date.now() ? f.count + 1 : 1;
      failures.set(key, { count: next, until: Date.now() + WINDOW_MS });
      return res.status(401).json({ error: 'Wrong email or password.' });
    }
    failures.delete(key);
    const token = jwt.sign({ sub: user._id, email: user.email }, env.JWT_SECRET, { expiresIn: TOKEN_TTL });
    res.json({ token, user: { id: user._id, email: user.email } });
  });

  const requireUser = async (req, res, next) => {
    const header = req.get('authorization') ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7) : '';
    try {
      const payload = jwt.verify(token, env.JWT_SECRET);
      const user = await users.findOne({ _id: payload.sub }, { projection: { email: 1 } });
      if (!user) throw new Error('gone');
      req.user = { id: user._id, email: user.email };
      next();
    } catch {
      res.status(401).json({ error: 'Please sign in again.' });
    }
  };

  app.get('/api/auth/me', requireUser, (req, res) => res.json({ user: req.user }));

  // ---- invoices ------------------------------------------------------------------
  app.get('/api/invoices', requireUser, async (req, res) => {
    const rows = await invoices.find({ userId: req.user.id }, { projection: { data: 1 } })
      .sort({ updatedAt: -1 }).toArray();
    res.json(rows.map((r) => r.data));
  });

  /** Insert or replace invoices: body { invoices: [invoice, ...] }. */
  app.put('/api/invoices', requireUser, async (req, res) => {
    const list = req.body?.invoices;
    if (!Array.isArray(list) || list.some((i) => !i || typeof i.id !== 'string' || !i.id || typeof i.number !== 'string')) {
      return res.status(400).json({ error: 'Invalid invoices.' });
    }
    if (!list.length) return res.json({ ok: true });
    // Two invoices in one request with the same number would also clash.
    const keys = list.map((i) => numberKey(i.number));
    if (new Set(keys).size !== keys.length) return res.status(409).json({ error: DUPLICATE_NUMBER });
    try {
      await invoices.bulkWrite(list.map((inv) => ({
        replaceOne: {
          filter: { userId: req.user.id, id: inv.id },
          replacement: {
            userId: req.user.id,
            id: inv.id,
            number: inv.number,
            numberKey: numberKey(inv.number),
            data: inv,
            updatedAt: validDate(inv.updatedAt),
          },
          upsert: true,
        },
      })));
    } catch (e) {
      if (e?.code === 11000 || /E11000/.test(e?.message)) return res.status(409).json({ error: DUPLICATE_NUMBER });
      throw e;
    }
    res.json({ ok: true });
  });

  /** Delete invoices: body { ids: [id, ...] }. */
  app.post('/api/invoices/delete', requireUser, async (req, res) => {
    const ids = req.body?.ids;
    if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string')) return res.status(400).json({ error: 'Invalid ids.' });
    if (ids.length) await invoices.deleteMany({ userId: req.user.id, id: { $in: ids } });
    res.json({ ok: true });
  });

  // ---- settings ------------------------------------------------------------------
  app.get('/api/settings', requireUser, async (req, res) => {
    const row = await settings.findOne({ _id: req.user.id });
    res.json({ data: row?.data ?? null });
  });

  app.put('/api/settings', requireUser, async (req, res) => {
    const data = req.body?.data;
    if (!data || typeof data !== 'object' || Array.isArray(data)) return res.status(400).json({ error: 'Invalid settings.' });
    await settings.replaceOne({ _id: req.user.id }, { data, updatedAt: new Date() }, { upsert: true });
    res.json({ ok: true });
  });

  // ---- email ---------------------------------------------------------------------
  app.post('/api/email', requireUser, async (req, res) => {
    if (!env.SMTP_USER || !env.SMTP_PASS) {
      return res.status(500).json({ error: 'Email is not configured on the server (SMTP_USER / SMTP_PASS).' });
    }
    const body = req.body ?? {};
    const to = String(body.to ?? '').trim();
    const subject = String(body.subject ?? '').trim();
    if (!EMAIL.test(to)) return res.status(400).json({ error: 'Enter a valid recipient email address.' });
    if (!subject || /[\r\n]/.test(subject)) return res.status(400).json({ error: 'Enter a valid subject.' });
    if (typeof body.pdfBase64 !== 'string' || !body.pdfBase64) return res.status(400).json({ error: 'The PDF is missing.' });
    if (body.pdfBase64.length * 0.75 > MAX_PDF_BYTES) return res.status(413).json({ error: 'The PDF is too large to email.' });
    const filename = String(body.filename || 'document.pdf').replace(/[\\/:*?"<>|\r\n]+/g, ' ').slice(0, 140);

    try {
      await mail({
        from: { name: env.SMTP_FROM_NAME || 'Cybervex Digital', address: env.SMTP_USER },
        to,
        subject,
        text: String(body.text ?? ''),
        attachments: [{ filename, content: body.pdfBase64, encoding: 'base64', contentType: 'application/pdf' }],
      });
    } catch (e) {
      console.error('SMTP send failed', e);
      // Show the mail server's own reason (e.g. "535 Authentication failed") so it can be fixed.
      const reason = String(e?.response || e?.code || e?.message || '').slice(0, 200);
      return res.status(502).json({ error: `The mail server rejected the message. Check the SMTP login and try again.${reason ? ` (${reason})` : ''}` });
    }
    res.json({ ok: true });
  });

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found.' }));

  // ---- the built app (dist/), if present ----------------------------------------------
  if (staticDir && existsSync(staticDir)) {
    app.use(express.static(staticDir, { index: 'index.html' }));
  }

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'The request is too large.' });
    if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid request.' });
    console.error(err);
    res.status(500).json({ error: 'Something went wrong on the server.' });
  });

  return app;
}

function validDate(v) {
  const d = v ? new Date(v) : new Date();
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

function smtpSender(env) {
  let transport;
  return (message) => {
    transport ??= nodemailer.createTransport({
      host: env.SMTP_HOST || 'smtp.titan.email',
      port: Number(env.SMTP_PORT || 465),
      secure: Number(env.SMTP_PORT || 465) === 465,
      auth: { user: env.SMTP_USER, pass: env.SMTP_PASS },
    });
    return transport.sendMail(message);
  };
}
