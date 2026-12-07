import bcrypt from 'bcryptjs';
import { numberKey, normalizeEmail } from '../db.js';

const PAGE = 1000;

/** Reads every row of a Supabase query, 1000 at a time. */
async function readAll(makeQuery) {
  const rows = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await makeQuery().range(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

/**
 * Copies accounts, invoices and settings from Supabase into MongoDB. Safe to run
 * again: everything is matched by id and replaced, nothing is duplicated.
 *
 * `accounts`: [{ id, email, password? }]. With a password the Mongo login gets
 * that same password; without one it has to be set with `npm run user -- password`.
 * The Supabase client must be allowed to read these accounts' rows (signed in
 * as that user, or using the service role key).
 */
export async function migrate({ supabase, db, accounts, log = console.log }) {
  const users = db.collection('users');
  const invoices = db.collection('invoices');
  const settings = db.collection('settings');
  const report = [];

  const invoiceRows = await readAll(() => supabase.from('cybervex_invoices').select('id, user_id, number, data, updated_at').order('id'));
  const settingRows = await readAll(() => supabase.from('cybervex_settings').select('user_id, data, updated_at').order('user_id'));

  for (const account of accounts) {
    const email = normalizeEmail(account.email);
    // Keep the Supabase user id so browsers that were signed in keep their data.
    // If this email was already created in Mongo, use that login instead.
    const existing = await users.findOne({ email });
    const userId = existing?._id ?? account.id;
    const set = {};
    if (account.password) set.passwordHash = await bcrypt.hash(account.password, 12);
    if (existing) {
      if (Object.keys(set).length) await users.updateOne({ _id: userId }, { $set: set });
    } else {
      await users.insertOne({ _id: userId, email, passwordHash: set.passwordHash ?? null, createdAt: new Date(), migratedFrom: 'supabase' });
    }

    const mine = invoiceRows.filter((r) => r.user_id === account.id);
    if (mine.length) {
      await invoices.bulkWrite(mine.map((r) => ({
        replaceOne: {
          filter: { userId, id: r.id },
          replacement: {
            userId,
            id: r.id,
            number: r.number,
            numberKey: numberKey(r.number),
            data: r.data,
            updatedAt: new Date(r.updated_at),
          },
          upsert: true,
        },
      })));
    }
    const s = settingRows.find((r) => r.user_id === account.id);
    if (s) await settings.replaceOne({ _id: userId }, { data: s.data, updatedAt: new Date(s.updated_at) }, { upsert: true });

    // Check: everything read from Supabase is now in Mongo, unchanged.
    const stored = await invoices.find({ userId, id: { $in: mine.map((r) => r.id) } }).toArray();
    const byId = new Map(stored.map((d) => [d.id, d]));
    const missing = mine.filter((r) => JSON.stringify(byId.get(r.id)?.data) !== JSON.stringify(r.data));
    const storedSettings = s ? await settings.findOne({ _id: userId }) : null;
    const settingsOk = !s || JSON.stringify(storedSettings?.data) === JSON.stringify(s.data);

    const line = { email, userId, invoices: mine.length, verified: mine.length - missing.length, settings: !!s, settingsOk };
    report.push(line);
    log(`${email}: ${line.verified}/${line.invoices} invoices copied, settings ${s ? (settingsOk ? 'copied' : 'MISMATCH') : 'none saved'}`);
    if (missing.length || !settingsOk) throw new Error(`Verification failed for ${email}.`);
  }
  return report;
}
