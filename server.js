const express = require('express');
const Database = require('better-sqlite3');
const crypto = require('crypto');
const path = require('path');
const fs = require('fs');

const PORT = process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SECRET = process.env.SESSION_SECRET;
const PROD = process.env.NODE_ENV === 'production';
if (!SECRET || SECRET.length < 16) { console.error('Defina SESSION_SECRET (16+ caracteres).'); process.exit(1); }

// Apenas duas usuárias, definidas por variáveis de ambiente. Não existe cadastro.
const USERS = [1, 2].map(n => ({
  id: 'u' + n,
  email: (process.env[`USER${n}_EMAIL`] || '').trim().toLowerCase(),
  name: process.env[`USER${n}_NAME`] || `Leitora ${n}`,
  pass: process.env[`USER${n}_PASSWORD`] || ''
}));
if (USERS.some(u => !u.email || u.pass.length < 8)) {
  console.error('Defina USER1_EMAIL/USER1_PASSWORD e USER2_EMAIL/USER2_PASSWORD (senha com 8+ caracteres).'); process.exit(1);
}

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new Database(path.join(DATA_DIR, 'duplareads.db'));
db.pragma('journal_mode = WAL');
db.exec('CREATE TABLE IF NOT EXISTS docs (col TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY (col, id))');
const q = {
  list: db.prepare('SELECT id, data FROM docs WHERE col = ?'),
  get: db.prepare('SELECT data FROM docs WHERE col = ? AND id = ?'),
  put: db.prepare('INSERT INTO docs (col,id,data) VALUES (?,?,?) ON CONFLICT(col,id) DO UPDATE SET data = excluded.data'),
  del: db.prepare('DELETE FROM docs WHERE col = ? AND id = ?'),
  delCol: db.prepare('DELETE FROM docs WHERE col = ?')
};

const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => crypto.timingSafeEqual(sha(a), sha(b));
const sign = v => crypto.createHmac('sha256', SECRET).update(v).digest('base64url');
const COOKIE = 'dr_session', WEEKS = 8 * 7 * 864e5;

function readUser(req) {
  const c = (req.headers.cookie || '').split(/;\s*/).find(x => x.startsWith(COOKIE + '='));
  if (!c) return null;
  const [uid, exp, mac] = decodeURIComponent(c.slice(COOKIE.length + 1)).split('.');
  if (!mac || !same(sign(uid + '.' + exp), mac) || Date.now() > +exp) return null;
  return USERS.find(u => u.id === uid) || null;
}
const auth = (req, res, next) => { const u = readUser(req); if (!u) return res.status(401).json({ error: 'login' }); req.user = u; next(); };

const app = express();
app.set('trust proxy', 1);
app.use(express.json({ limit: '2mb' }));
app.use((req, res, next) => { // proteção contra requisições de outros sites
  if (req.method !== 'GET' && !(req.headers['content-type'] || '').includes('application/json')) return res.status(415).end();
  next();
});

const tries = new Map();
app.post('/api/login', (req, res) => {
  const ip = req.ip, t = tries.get(ip) || { n: 0, at: Date.now() };
  if (Date.now() - t.at > 9e5) { t.n = 0; t.at = Date.now(); }
  if (t.n >= 10) return res.status(429).json({ error: 'Muitas tentativas. Aguarde 15 minutos.' });
  const email = String(req.body.email || '').trim().toLowerCase(), pass = String(req.body.password || '');
  const u = USERS.find(x => x.email === email);
  const ok = u && same(u.pass, pass);
  if (!ok) { t.n++; tries.set(ip, t); return res.status(401).json({ error: 'E-mail ou senha incorretos.' }); }
  const exp = Date.now() + WEEKS, val = u.id + '.' + exp;
  res.cookie(COOKIE, val + '.' + sign(val), { httpOnly: true, sameSite: 'lax', secure: PROD, maxAge: WEEKS });
  res.json({ id: u.id, name: u.name });
});
app.post('/api/logout', (req, res) => { res.clearCookie(COOKIE); res.json({ ok: true }); });
app.get('/api/me', auth, (req, res) => res.json({ id: req.user.id, name: req.user.name, members: USERS.map(u => ({ id: u.id, name: u.name })) }));

// Coleções permitidas: books e books/<id>/notes
const COL = /^books(\/[A-Za-z0-9]{1,40}\/notes)?$/, ID = /^[A-Za-z0-9]{1,40}$/;
const chk = (req, res, next) => {
  const { col, id } = req.query;
  if (!COL.test(col || '') || (id !== undefined && !ID.test(id))) return res.status(400).json({ error: 'inválido' });
  next();
};
const rows = col => q.list.all(col).map(r => ({ id: r.id, ...JSON.parse(r.data) }));
const clean = d => { const o = { ...d }; delete o.id; return o; };

app.get('/api/docs', auth, chk, (req, res) => res.json(rows(req.query.col)));
const putDoc = (req, res, id) => {
  const { col } = req.query, data = clean(req.body);
  if (col.endsWith('/notes')) { data.by = req.user.id; data.at = new Date().toISOString(); }
  else if (!data.createdBy) data.createdBy = req.user.id;
  q.put.run(col, id, JSON.stringify(data)); res.json({ id });
};
app.put('/api/doc', auth, chk, (req, res) => putDoc(req, res, req.query.id));
app.post('/api/doc', auth, chk, (req, res) => putDoc(req, res, crypto.randomBytes(8).toString('hex')));
app.patch('/api/doc', auth, chk, (req, res) => {
  const { col, id } = req.query, cur = q.get.get(col, id);
  if (!cur) return res.status(404).json({ error: 'não encontrado' });
  const data = { ...JSON.parse(cur.data), ...clean(req.body) };
  if (req.body.rate != null) { // cada leitora só altera a própria nota
    const n = Math.max(1, Math.min(5, parseInt(req.body.rate) || 1));
    data.ratings = { ...(data.ratings || {}), [req.user.id]: n }; delete data.rate;
  }
  q.put.run(col, id, JSON.stringify(data)); res.json({ id });
});
app.delete('/api/doc', auth, chk, (req, res) => {
  const { col, id } = req.query;
  if (col.endsWith('/notes')) {
    const cur = q.get.get(col, id);
    if (cur && JSON.parse(cur.data).by !== req.user.id) return res.status(403).json({ error: 'só a autora pode apagar' });
  } else q.delCol.run(`books/${id}/notes`);
  q.del.run(col, id); res.json({ ok: true });
});

// Busca no Open Library + Google Books (feita no servidor)
const get = async (url) => { const r = await fetch(url, { headers: { 'User-Agent': 'DuplaReads/1.0' }, signal: AbortSignal.timeout(8000) }); if (!r.ok) throw new Error(r.status); return r.json(); };
app.get('/api/lookup', auth, async (req, res) => {
  const term = String(req.query.q || '').trim().slice(0, 150);
  if (!term) return res.json([]);
  const enc = encodeURIComponent(term), out = [];
  const [g, o] = await Promise.allSettled([
    get(`https://www.googleapis.com/books/v1/volumes?q=${enc}&maxResults=6&printType=books${process.env.GOOGLE_BOOKS_KEY ? '&key=' + process.env.GOOGLE_BOOKS_KEY : ''}`),
    get(`https://openlibrary.org/search.json?q=${enc}&limit=6&fields=title,author_name,first_publish_year,number_of_pages_median,cover_i,subject`)
  ]);
  if (g.status === 'fulfilled') for (const it of g.value.items || []) {
    const v = it.volumeInfo || {}; if (!v.title) continue;
    const img = (v.imageLinks?.thumbnail || '').replace('http://', 'https://').replace('zoom=1', 'zoom=2');
    out.push({ source: 'Google Books', title: v.title + (v.subtitle ? ': ' + v.subtitle : ''), author: (v.authors || []).join(', '), synopsis: v.description || '', genre: (v.categories || [])[0] || '', year: parseInt(v.publishedDate) || null, pages: v.pageCount || null, cover: img });
  }
  if (o.status === 'fulfilled') for (const d of o.value.docs || []) out.push({ source: 'Open Library', title: d.title, author: (d.author_name || []).join(', '), synopsis: '', genre: (d.subject || [])[0] || '', year: d.first_publish_year || null, pages: d.number_of_pages_median || null, cover: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-L.jpg` : '' });
  if (!out.length && g.status === 'rejected' && o.status === 'rejected') return res.status(502).json({ error: 'Serviços de busca indisponíveis.' });
  res.json(out);
});

app.use(express.static(path.join(__dirname, 'public')));
app.listen(PORT, () => console.log('Dupla Reads em http://localhost:' + PORT));
