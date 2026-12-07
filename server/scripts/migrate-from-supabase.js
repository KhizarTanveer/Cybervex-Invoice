// Copies the existing data from Supabase into MongoDB. Run once (running again is safe).
//
//   npm run migrate -- <email>
//       Signs in to Supabase as that account (asks for its password) and copies its
//       invoices and settings. The MongoDB login gets the same email and password.
//
//   npm run migrate -- --all
//       Copies every account. Needs SUPABASE_SERVICE_ROLE_KEY in .env (Supabase →
//       Project Settings → API). Passwords can't be read from Supabase, so set each
//       one afterwards with: npm run user -- password <email>
//
// Supabase URL and anon key are read from VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY
// (or SUPABASE_URL / SUPABASE_ANON_KEY). Supabase is only read, never changed.
import { createClient } from '@supabase/supabase-js';
import { connect } from '../db.js';
import { migrate } from './migrate-lib.js';
import { askPassword } from './prompt.js';

const arg = process.argv[2];
const url = process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL;
const anonKey = process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!arg) {
  console.log('Usage: npm run migrate -- <email>   or   npm run migrate -- --all');
  process.exit(1);
}
if (!url) throw new Error('Set VITE_SUPABASE_URL (or SUPABASE_URL) in .env.');

const options = { auth: { persistSession: false, autoRefreshToken: false } };
let supabase;
let accounts;

if (arg === '--all') {
  if (!serviceKey) throw new Error('--all needs SUPABASE_SERVICE_ROLE_KEY in .env.');
  supabase = createClient(url, serviceKey, options);
  accounts = [];
  for (let page = 1; ; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw new Error(error.message);
    accounts.push(...data.users.filter((u) => u.email).map((u) => ({ id: u.id, email: u.email })));
    if (data.users.length < 1000) break;
  }
} else {
  if (!anonKey) throw new Error('Set VITE_SUPABASE_ANON_KEY (or SUPABASE_ANON_KEY) in .env.');
  supabase = createClient(url, anonKey, options);
  const password = process.env.SUPABASE_PASSWORD ?? (await askPassword(`Supabase password for ${arg}: `));
  const { data, error } = await supabase.auth.signInWithPassword({ email: arg.trim(), password });
  if (error) throw new Error(`Supabase sign-in failed: ${error.message}`);
  accounts = [{ id: data.user.id, email: data.user.email, password }];
}

const { client, db } = await connect();
try {
  console.log(`Copying ${accounts.length} account(s) to MongoDB database "${db.databaseName}"...`);
  await migrate({ supabase, db, accounts });
  console.log('Done. Supabase was not changed.');
  if (arg === '--all') console.log('Now set each password: npm run user -- password <email>');
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
