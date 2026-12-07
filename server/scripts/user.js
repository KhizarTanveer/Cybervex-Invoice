// Manage logins (there is no public sign-up).
//   npm run user -- add <email>            create a login (asks for the password)
//   npm run user -- password <email>       set a new password
//   npm run user -- list                   list logins
//   npm run user -- remove <email>         delete a login and all its invoices and settings
// The password can also be given in the USER_PASSWORD environment variable.
import { randomUUID } from 'node:crypto';
import bcrypt from 'bcryptjs';
import { connect, normalizeEmail } from '../db.js';
import { askPassword } from './prompt.js';

const [cmd, rawEmail] = process.argv.slice(2);
const email = normalizeEmail(rawEmail);
const usage = () => { console.log('Usage: npm run user -- add|password|remove <email>  |  npm run user -- list'); process.exit(1); };

if (!['add', 'password', 'list', 'remove'].includes(cmd)) usage();
if (cmd !== 'list' && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) usage();

const { client, db } = await connect();
const users = db.collection('users');
try {
  if (cmd === 'list') {
    const all = await users.find({}, { projection: { email: 1, passwordHash: 1 } }).sort({ email: 1 }).toArray();
    if (!all.length) console.log('No logins yet.');
    for (const u of all) console.log(`${u.email}${u.passwordHash ? '' : '   (no password yet: run "npm run user -- password ' + u.email + '")'}`);
  } else if (cmd === 'remove') {
    const user = await users.findOne({ email });
    if (!user) throw new Error(`No login for ${email}.`);
    await db.collection('invoices').deleteMany({ userId: user._id });
    await db.collection('settings').deleteOne({ _id: user._id });
    await users.deleteOne({ _id: user._id });
    console.log(`Removed ${email} and its data.`);
  } else {
    const existing = await users.findOne({ email });
    if (cmd === 'add' && existing) throw new Error(`${email} already exists. Use "password" to change its password.`);
    if (cmd === 'password' && !existing) throw new Error(`No login for ${email}. Use "add" to create it.`);
    const password = process.env.USER_PASSWORD ?? (await askPassword(`Password for ${email}: `));
    if (password.length < 8) throw new Error('Use a password of at least 8 characters.');
    const passwordHash = await bcrypt.hash(password, 12);
    if (cmd === 'add') {
      await users.insertOne({ _id: randomUUID(), email, passwordHash, createdAt: new Date() });
      console.log(`Created login ${email}.`);
    } else {
      await users.updateOne({ _id: existing._id }, { $set: { passwordHash } });
      console.log(`Password updated for ${email}.`);
    }
  }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
} finally {
  await client.close();
}
