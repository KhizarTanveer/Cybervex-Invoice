// Cybervex Invoice API server. Start with: npm start  (reads .env)
import { fileURLToPath } from 'node:url';
import { connect } from './db.js';
import { createApp } from './app.js';

const port = Number(process.env.PORT || 5181);
const host = process.env.HOST || '127.0.0.1';
const staticDir = fileURLToPath(new URL('../dist', import.meta.url));

const { db } = await connect();
const app = createApp({ db, staticDir });
app.listen(port, host, () => console.log(`Cybervex Invoice API on http://${host}:${port}`));
