import { MongoClient } from 'mongodb';

// One MongoDB connection for the whole server. Collections:
//   users     { _id: uuid, email, passwordHash, createdAt }
//   invoices  { userId, id, number, numberKey, data, updatedAt }  (one per invoice; `data` is the full invoice)
//   settings  { _id: userId, data, updatedAt }                     (one per account)

export async function connect(uri = process.env.MONGODB_URI, dbName = process.env.MONGODB_DB) {
  if (!uri) throw new Error('MONGODB_URI is not set.');
  const client = new MongoClient(uri);
  await client.connect();
  const db = client.db(dbName || 'cybervex_invoice');
  await ensureIndexes(db);
  return { client, db };
}

export async function ensureIndexes(db) {
  await db.collection('users').createIndex({ email: 1 }, { unique: true });
  await db.collection('invoices').createIndex({ userId: 1, id: 1 }, { unique: true });
  // Invoice numbers are unique per account, ignoring case and surrounding spaces.
  await db.collection('invoices').createIndex({ userId: 1, numberKey: 1 }, { unique: true, name: 'user_number_unique' });
  await db.collection('invoices').createIndex({ userId: 1, updatedAt: -1 });
}

export const numberKey = (number) => String(number ?? '').trim().toLowerCase();
export const normalizeEmail = (email) => String(email ?? '').trim().toLowerCase();
