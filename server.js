'use strict';

/**
 * 지윤 AI 오피스 — 서버
 * Express + JSON 파일 DB(data/db.json, 원자적 저장) + 정적 파일(public/) + 업로드 이미지(data/uploads/)
 *
 * 환경변수
 *   PORT            기본 3000 (Render는 자동 주입)
 *   OFFICE_PIN      기본 PIN (미설정 시 '0000')
 *   OFFICE_TOKEN    봇/스크립트 인증 토큰 (미설정 시 최초 부팅에서 자동 발급 후 db.config.officeToken 에 보관)
 *   DATA_DIR        DB·업로드 보관 경로 (기본 ./data)
 */

const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'));
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const DB_FILE = path.join(DATA_DIR, 'db.json');
const PORT = Number(process.env.PORT || 3000);

const SESSION_COOKIE = 'office_session';
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024;
const MAX_MESSAGES = 2000;

const ROOMS = ['main', 'youngyoung', 'dev'];
const ZONES = ['ceo', 'meeting', 'work', 'lounge'];
const STATUSES = ['업무중', '회의중', '휴식중', '대기중'];
const PRIORITIES = ['low', 'normal', 'high', 'urgent'];

// '그록'이 표시 이름이고, 기존 DB·메시지 호환을 위해 '뮤즈'도 같은 멤버로 인식한다.
const MENTION_NAMES = ['지윤', '영영', '피클', '제미나이', '그록', '뮤즈', '코덱스', '클로드', 'all'];
const PICKLE_MENTIONS = ['영영', '피클', 'all'];
const WORKER_AGENTS = { '코덱스': 'codex', '클로드': 'claude', '제미나이': 'gemini', '그록': 'muse', '뮤즈': 'muse' };

// ─────────────────────────── 유틸 ───────────────────────────

const nowIso = () => new Date().toISOString();
const randomHex = (n) => crypto.randomBytes(n).toString('hex');

function ensureDirs() {
  fs.mkdirSync(UPLOAD_DIR, { recursive: true });
}

function seedMembers() {
  const t = nowIso();
  return [
    {
      id: 'jiyun',
      name: '김지윤 대표님',
      role: '대표',
      zone: 'ceo',
      status: '업무중',
      taskNote: '오피스 오픈 준비',
      color: '#e6b071',
      emoji: '👑',
      updatedAt: t,
    },
    {
      id: 'youngyoung',
      name: '영영(피클 비서)',
      role: '피클 비서',
      zone: 'work',
      status: '업무중',
      taskNote: '회의실·작업 보드 살피는 중',
      color: '#b7d49a',
      emoji: '🌿',
      updatedAt: t,
    },
    {
      id: 'codex',
      name: '코덱스(로컬 워커)',
      role: '로컬 워커 · Codex CLI',
      zone: 'lounge',
      status: '휴식중',
      taskNote: '집 PC 대기 중',
      color: '#8fb8ff',
      emoji: '🤖',
      updatedAt: t,
    },
    {
      id: 'claude',
      name: '클로드(로컬 워커)',
      role: '로컬 워커 · Claude CLI',
      zone: 'lounge',
      status: '휴식중',
      taskNote: '집 PC 대기 중',
      color: '#d3a9ff',
      emoji: '🧠',
      updatedAt: t,
    },
    {
      id: 'gemini',
      name: '제미나이(무료 워커)',
      role: '로컬 워커 · Gemini CLI',
      zone: 'lounge',
      status: '휴식중',
      taskNote: '집 PC 대기 중',
      color: '#7dd3fc',
      emoji: '✨',
      updatedAt: t,
    },
    {
      id: 'muse',
      name: '그록(크리에이티브)',
      role: '크리에이티브 · AI 멤버',
      zone: 'lounge',
      status: '대기중',
      taskNote: '대기 중',
      color: '#f472b6',
      emoji: '🎵',
      updatedAt: t,
    },
  ];
}

function defaultDb() {
  const t = nowIso();
  return {
    version: 1,
    createdAt: t,
    config: {
      // PIN은 환경변수 OFFICE_PIN 이 없을 때만 '0000'으로 동작한다.
      pinHash: null,
      pinSalt: null,
      pinUpdatedAt: null,
      officeToken: randomHex(24),
      sessionSecret: randomHex(32),
    },
    meta: {
      lastPickleCheckedAt: t,
      lastPickleAckAt: null,
      lastWorkerPollAt: null,
    },
    counters: { message: 0, task: 0, memo: 0, event: 0, member: 0 },
    members: seedMembers(),
    messages: [],
    tasks: [],
    memos: [],
    events: [],
  };
}

let db = null;
let lastSaveMs = 0;

function loadDb() {
  ensureDirs();
  if (!fs.existsSync(DB_FILE)) {
    db = defaultDb();
    saveDb();
    console.log(`[office] 새 DB 생성: ${DB_FILE}`);
    return;
  }
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    db = normalizeDb(parsed);
    console.log(`[office] DB 불러옴: 메시지 ${db.messages.length}건, 작업 ${db.tasks.length}건`);
  } catch (err) {
    const backup = `${DB_FILE}.corrupt-${Date.now()}`;
    try { fs.copyFileSync(DB_FILE, backup); } catch (_) { /* ignore */ }
    console.error(`[office] DB 파싱 실패 — ${backup} 로 보관하고 새 DB로 시작합니다:`, err.message);
    db = defaultDb();
    saveDb();
  }
}

function normalizeDb(input) {
  const base = defaultDb();
  const src = input && typeof input === 'object' ? input : {};
  const out = {
    ...base,
    ...src,
    config: { ...base.config, ...(src.config || {}) },
    meta: { ...base.meta, ...(src.meta || {}) },
    counters: { ...base.counters, ...(src.counters || {}) },
  };
  out.members = Array.isArray(src.members) && src.members.length ? src.members : base.members;
  for (const m of base.members) {
    if (!out.members.some((x) => x.id === m.id)) out.members.push(m);
  }
  // 기존 DB의 '뮤즈' 멤버 이름을 '그록'으로 옮긴다 (id 'muse'는 그대로 유지).
  out.members = out.members.map((m) =>
    m && m.id === 'muse' && typeof m.name === 'string' && m.name.includes('뮤즈')
      ? { ...m, name: m.name.replace(/뮤즈/g, '그록') }
      : m
  );
  out.messages = Array.isArray(src.messages) ? src.messages : [];
  out.tasks = Array.isArray(src.tasks) ? src.tasks : [];
  out.memos = Array.isArray(src.memos) ? src.memos : [];
  out.events = Array.isArray(src.events) ? src.events : [];
  // 카운터가 비어 있으면 실제 최대 id로 보정
  const maxId = (arr) => arr.reduce((m, x) => Math.max(m, Number(x.id) || 0), 0);
  out.counters.message = Math.max(Number(out.counters.message) || 0, maxId(out.messages));
  out.counters.task = Math.max(Number(out.counters.task) || 0, maxId(out.tasks));
  out.counters.memo = Math.max(Number(out.counters.memo) || 0, maxId(out.memos));
  out.counters.event = Math.max(Number(out.counters.event) || 0, maxId(out.events));
  return out;
}

/** 원자적 저장: 임시 파일에 쓴 뒤 rename */
function saveDb() {
  ensureDirs();
  const tmp = `${DB_FILE}.tmp-${process.pid}-${Date.now()}`;
  const body = JSON.stringify(db, null, 1);
  fs.writeFileSync(tmp, body);
  fs.renameSync(tmp, DB_FILE);
  lastSaveMs = Date.now();
}

function nextId(kind) {
  db.counters[kind] = (Number(db.counters[kind]) || 0) + 1;
  return db.counters[kind];
}

// ─────────────────────────── 인증 ───────────────────────────

function scrypt(pin, salt) {
  return crypto.scryptSync(String(pin), salt, 32).toString('hex');
}

function effectivePin() {
  return process.env.OFFICE_PIN || '0000';
}

function checkPin(pin) {
  const candidate = String(pin == null ? '' : pin).trim();
  if (!/^\d{4}$/.test(candidate)) return false;
  if (db.config.pinHash && db.config.pinSalt) {
    const hashed = scrypt(candidate, db.config.pinSalt);
    const a = Buffer.from(hashed, 'hex');
    const b = Buffer.from(db.config.pinHash, 'hex');
    return a.length === b.length && crypto.timingSafeEqual(a, b);
  }
  return candidate === effectivePin();
}

function pinIsDefault() {
  return !db.config.pinHash && effectivePin() === '0000';
}

function officeToken() {
  return process.env.OFFICE_TOKEN || db.config.officeToken;
}

function signSession() {
  const exp = Date.now() + SESSION_TTL_MS;
  const payload = `${exp}.${randomHex(6)}`;
  const sig = crypto.createHmac('sha256', db.config.sessionSecret).update(payload).digest('hex');
  return `${payload}.${sig}`;
}

function readSession(req) {
  const raw = parseCookies(req.headers.cookie || '')[SESSION_COOKIE];
  if (!raw) return null;
  const parts = String(raw).split('.');
  if (parts.length !== 3) return null;
  const [exp, nonce, sig] = parts;
  const expected = crypto
    .createHmac('sha256', db.config.sessionSecret)
    .update(`${exp}.${nonce}`)
    .digest('hex');
  const a = Buffer.from(sig, 'hex');
  const b = Buffer.from(expected, 'hex');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  if (Number(exp) < Date.now()) return null;
  return { exp: Number(exp) };
}

function parseCookies(header) {
  const out = {};
  String(header)
    .split(';')
    .forEach((chunk) => {
      const idx = chunk.indexOf('=');
      if (idx < 0) return;
      const k = chunk.slice(0, idx).trim();
      const v = chunk.slice(idx + 1).trim();
      if (k) out[k] = decodeURIComponent(v);
    });
  return out;
}

function cookieOptions(req) {
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  return {
    httpOnly: true,
    sameSite: 'lax',
    secure,
    path: '/',
  };
}

function tokenFromRequest(req) {
  const header = req.headers['x-office-token'];
  if (header) return String(header).trim();
  const auth = req.headers.authorization;
  if (auth && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim();
  if (req.query && typeof req.query.token === 'string' && req.query.token) return req.query.token;
  return null;
}

function hasTokenAuth(req) {
  const given = tokenFromRequest(req);
  if (!given) return false;
  const expected = officeToken();
  const a = Buffer.from(String(given));
  const b = Buffer.from(String(expected));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function requireAuth(req, res, next) {
  if (hasTokenAuth(req)) {
    req.authVia = 'token';
    return next();
  }
  const session = readSession(req);
  if (session) {
    req.authVia = 'session';
    return next();
  }
  return res.status(401).json({ ok: false, error: 'unauthorized', message: '로그인이 필요합니다.' });
}

function requireSession(req, res, next) {
  if (readSession(req)) return next();
  if (hasTokenAuth(req)) {
    req.authVia = 'token';
    return next();
  }
  return res.status(401).json({ ok: false, error: 'unauthorized', message: '로그인이 필요합니다.' });
}

// ─────────────────────────── 멘션·메시지 유틸 ───────────────────────────

function parseMentions(text) {
  const found = new Set();
  const src = String(text || '');
  MENTION_NAMES.forEach((name) => {
    const re = new RegExp(`@${name}(?![가-힣A-Za-z0-9_])`, 'i');
    if (re.test(src)) found.add(name);
  });
  return [...found];
}

function workerAgentsFor(message) {
  if (message.kind === 'report' || message.author === '로컬 워커') return [];
  const agents = [];
  Object.entries(WORKER_AGENTS).forEach(([korean, agent]) => {
    if ((message.mentions || []).includes(korean) && !agents.includes(agent)) agents.push(agent);
  });
  return agents;
}

function isPendingForWorkers(message) {
  const agents = workerAgentsFor(message);
  if (!agents.length) return false;
  const acks = message.workerAcks || {};
  return agents.some((agent) => !acks[agent]);
}

function pickleUnread() {
  const since = db.meta.lastPickleCheckedAt ? Date.parse(db.meta.lastPickleCheckedAt) : 0;
  return db.messages.filter((m) => {
    const at = Date.parse(m.createdAt || 0) || 0;
    if (at <= since) return false;
    const mentioned = (m.mentions || []).some((name) => PICKLE_MENTIONS.includes(name));
    return mentioned || String(m.text || '').includes('✅');
  });
}

function saveAttachment(att, index) {
  if (!att || typeof att !== 'object') return null;
  let dataUrl = typeof att.dataUrl === 'string' ? att.dataUrl : null;
  let url = typeof att.url === 'string' ? att.url : null;
  let type = typeof att.type === 'string' ? att.type : null;
  let size = Number(att.size) || 0;

  if (!dataUrl && !url) return null;
  if (url && !dataUrl) {
    // 이미 업로드된 URL은 그대로 신뢰 (백업 복구 등)
    return { name: att.name || path.basename(url), url, type, size };
  }

  const match = /^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(dataUrl).trim());
  if (!match) return null;
  const mime = match[1].toLowerCase();
  const extMap = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/svg+xml': 'svg',
  };
  const ext = extMap[mime];
  if (!ext) return null;
  const buf = Buffer.from(match[2].replace(/\s/g, ''), 'base64');
  if (!buf.length) return null;
  if (buf.length > MAX_ATTACHMENT_BYTES) {
    const err = new Error('첨부 이미지는 장당 8MB까지 가능합니다.');
    err.statusCode = 413;
    throw err;
  }
  ensureDirs();
  const stamp = new Date().toISOString().replace(/[-:.TZ]/g, '').slice(0, 14);
  const filename = `${stamp}-${index}-${randomHex(4)}.${ext}`;
  fs.writeFileSync(path.join(UPLOAD_DIR, filename), buf);
  return {
    name: att.name || filename,
    url: `/uploads/${filename}`,
    type: mime,
    size: buf.length,
  };
}

// ─────────────────────────── 앱 ───────────────────────────

loadDb();
const app = express();
app.disable('x-powered-by');

if (process.env.TRUST_PROXY === '1') app.set('trust proxy', 1);

app.use(express.json({ limit: '80mb' }));
app.use(express.urlencoded({ extended: false, limit: '2mb' }));

// 인증 없는 헬스체크
app.get('/healthz', (req, res) => res.status(200).json({ ok: true }));

// ── 인증 API ──
const loginAttempts = new Map(); // ip → { count, first, until }
const LOGIN_MAX_FAILS = 5;
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_LOCK_MS = 60 * 1000;

app.post('/api/auth/login', (req, res) => {
  const pin = req.body && req.body.pin != null ? String(req.body.pin).trim() : '';
  const ip = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const rec = loginAttempts.get(ip) || { count: 0, first: now, until: 0 };

  if (rec.until > now) {
    return res.status(429).json({
      ok: false,
      error: 'too_many_attempts',
      message: `시도가 너무 많습니다. ${Math.ceil((rec.until - now) / 1000)}초 뒤에 다시 시도해 주세요.`,
    });
  }

  if (!/^\d{4}$/.test(pin)) {
    return res.status(400).json({ ok: false, error: 'bad_pin_format', message: '4자리 숫자 PIN을 입력해 주세요.' });
  }
  if (!checkPin(pin)) {
    if (now - rec.first > LOGIN_WINDOW_MS) {
      rec.count = 0;
      rec.first = now;
    }
    rec.count += 1;
    if (rec.count >= LOGIN_MAX_FAILS) {
      rec.until = now + LOGIN_LOCK_MS;
      rec.count = 0;
      rec.first = now;
    }
    loginAttempts.set(ip, rec);
    return res.status(401).json({ ok: false, error: 'wrong_pin', message: 'PIN이 맞지 않습니다.' });
  }

  loginAttempts.delete(ip);
  res.cookie(SESSION_COOKIE, signSession(), { ...cookieOptions(req), maxAge: SESSION_TTL_MS });
  return res.json({ ok: true, authenticated: true, pinIsDefault: pinIsDefault() });
});

app.post('/api/auth/logout', (req, res) => {
  res.clearCookie(SESSION_COOKIE, { ...cookieOptions(req) });
  return res.json({ ok: true });
});

app.get('/api/auth/me', (req, res) => {
  const session = readSession(req);
  const viaToken = !session && hasTokenAuth(req);
  return res.json({
    ok: true,
    authenticated: Boolean(session || viaToken),
    via: session ? 'session' : viaToken ? 'token' : null,
    pinIsDefault: pinIsDefault(),
    member: db.members.find((m) => m.id === 'jiyun') || null,
    serverTime: nowIso(),
  });
});

app.post('/api/auth/change-pin', requireSession, (req, res) => {
  const body = req.body || {};
  const currentPin = String(body.currentPin || '').trim();
  const newPin = String(body.newPin || '').trim();
  if (req.authVia === 'token' && !currentPin) {
    // 토큰(스크립트)만으로는 PIN을 바꾸지 못하게 한 겹 둔다.
    return res.status(401).json({ ok: false, error: 'need_current_pin', message: '현재 PIN이 필요합니다.' });
  }
  if (!checkPin(currentPin)) {
    return res.status(401).json({ ok: false, error: 'wrong_pin', message: '현재 PIN이 맞지 않습니다.' });
  }
  if (!/^\d{4}$/.test(newPin)) {
    return res.status(400).json({ ok: false, error: 'bad_pin_format', message: '새 PIN은 4자리 숫자여야 합니다.' });
  }
  const salt = randomHex(16);
  db.config.pinSalt = salt;
  db.config.pinHash = scrypt(newPin, salt);
  db.config.pinUpdatedAt = nowIso();
  saveDb();
  return res.json({ ok: true, pinIsDefault: false });
});

// ── ping (1초 체크용) ──
app.get('/api/ping', requireAuth, (req, res) => {
  const last = db.messages[db.messages.length - 1] || null;
  const unread = pickleUnread();
  const pending = db.messages.filter(isPendingForWorkers);
  const emptyDb =
    db.messages.length === 0 && db.tasks.length === 0 && db.memos.length === 0 && db.events.length === 0;

  return res.json({
    ok: true,
    lastMessageId: last ? last.id : 0,
    lastMessageAt: last ? last.createdAt : null,
    unreadForPickle: unread.length,
    pickleTriggers: unread.slice(-10).map((m) => ({
      id: m.id,
      room: m.room,
      author: m.author,
      text: String(m.text || '').slice(0, 160),
      createdAt: m.createdAt,
    })),
    pendingForWorkers: pending.length,
    messageCount: db.messages.length,
    emptyDb,
    lastPickleCheckedAt: db.meta.lastPickleCheckedAt,
    lastWorkerPollAt: db.meta.lastWorkerPollAt,
    serverTime: nowIso(),
  });
});

app.post('/api/pickle/ack', requireAuth, (req, res) => {
  const at = nowIso();
  db.meta.lastPickleCheckedAt = at;
  db.meta.lastPickleAckAt = at;
  saveDb();
  return res.json({ ok: true, lastPickleCheckedAt: at, unreadForPickle: pickleUnread().length });
});

// ── 메시지 ──
app.get('/api/messages', requireAuth, (req, res) => {
  const room = req.query.room ? String(req.query.room) : null;
  const sinceId = Number(req.query.sinceId || 0) || 0;
  const limit = Math.min(Math.max(Number(req.query.limit || 200) || 200, 1), 500);

  let list = db.messages;
  if (room) list = list.filter((m) => m.room === room);
  if (sinceId > 0) list = list.filter((m) => m.id > sinceId);
  if (list.length > limit) list = sinceId > 0 ? list.slice(0, limit) : list.slice(-limit);

  res.json({
    ok: true,
    room,
    messages: list,
    lastId: db.messages.length ? db.messages[db.messages.length - 1].id : 0,
    serverTime: nowIso(),
  });
});

app.post('/api/messages', requireAuth, (req, res) => {
  const body = req.body || {};
  const room = ROOMS.includes(body.room) ? body.room : 'main';
  const text = String(body.text == null ? '' : body.text).slice(0, 20000).trim();
  const rawAttachments = Array.isArray(body.attachments) ? body.attachments.slice(0, 6) : [];

  const attachments = [];
  try {
    rawAttachments.forEach((att, i) => {
      const saved = saveAttachment(att, i);
      if (saved) attachments.push(saved);
    });
  } catch (err) {
    return res.status(err.statusCode || 400).json({ ok: false, error: 'attachment_failed', message: err.message });
  }

  if (!text && !attachments.length) {
    return res.status(400).json({ ok: false, error: 'empty_message', message: '내용이 없습니다.' });
  }

  const authorId = body.authorId ? String(body.authorId) : null;
  const member = authorId ? db.members.find((m) => m.id === authorId) : null;
  const author = (body.author && String(body.author).slice(0, 60)) || (member && member.name) || '알 수 없음';

  const message = {
    id: nextId('message'),
    room,
    author,
    authorId: member ? member.id : authorId,
    text,
    mentions: parseMentions(text),
    attachments,
    kind: String(body.kind || 'message').slice(0, 30),
    workerAcks: {},
    createdAt: nowIso(),
  };

  db.messages.push(message);
  if (db.messages.length > MAX_MESSAGES) db.messages = db.messages.slice(-MAX_MESSAGES);
  saveDb();
  return res.status(201).json({ ok: true, message });
});

app.post('/api/messages/:id/claim', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const message = db.messages.find((m) => m.id === id);
  if (!message) return res.status(404).json({ ok: false, error: 'not_found' });
  const agent = String((req.body && req.body.agent) || '').trim();
  if (!['codex', 'claude', 'gemini', 'muse'].includes(agent)) {
    return res.status(400).json({ ok: false, error: 'bad_agent', message: '지원하지 않는 워커입니다.' });
  }
  const workerId = String((req.body && req.body.workerId) || 'worker').slice(0, 80);
  message.workerClaims = message.workerClaims || {};
  message.workerAcks = message.workerAcks || {};
  if (message.workerAcks[agent] || message.workerClaims[agent]) {
    return res.status(409).json({
      ok: false,
      error: 'already_claimed',
      claimedBy: message.workerClaims[agent] || null,
      ackedAt: message.workerAcks[agent] || null,
    });
  }
  message.workerClaims[agent] = { workerId, claimedAt: nowIso() };
  db.meta.lastWorkerPollAt = nowIso();
  saveDb();
  return res.json({ ok: true, claimed: true, workerId });
});

app.post('/api/messages/:id/ack', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const message = db.messages.find((m) => m.id === id);
  if (!message) return res.status(404).json({ ok: false, error: 'not_found' });
  const agent = String((req.body && req.body.agent) || '').trim();
  if (!['codex', 'claude', 'gemini', 'muse'].includes(agent)) {
    return res.status(400).json({ ok: false, error: 'bad_agent', message: '지원하지 않는 워커입니다.' });
  }
  message.workerAcks = message.workerAcks || {};
  message.workerAcks[agent] = nowIso();
  db.meta.lastWorkerPollAt = nowIso();
  saveDb();
  return res.json({ ok: true, message });
});

app.delete('/api/messages/:id', requireSession, (req, res) => {
  const id = Number(req.params.id);
  const before = db.messages.length;
  db.messages = db.messages.filter((m) => m.id !== id);
  if (db.messages.length === before) return res.status(404).json({ ok: false, error: 'not_found' });
  saveDb();
  return res.json({ ok: true });
});

// 워커가 자기 앞으로 온 미처리 지시를 바로 가져갈 때 쓰는 편의 엔드포인트
app.get('/api/worker/pending', requireAuth, (req, res) => {
  const agent = String(req.query.agent || '').trim();
  if (!['codex', 'claude'].includes(agent)) {
    return res.status(400).json({ ok: false, error: 'bad_agent' });
  }
  const list = db.messages.filter((m) => workerAgentsFor(m).includes(agent) && !((m.workerAcks || {})[agent]));
  db.meta.lastWorkerPollAt = nowIso();
  return res.json({ ok: true, agent, messages: list, serverTime: nowIso() });
});

// ── 백업 ──
app.get('/api/backup', requireAuth, (req, res) => {
  const metaOnly = req.query.metaOnly === '1' || req.query.metaOnly === 'true';
  let files = [];
  try {
    files = fs.readdirSync(UPLOAD_DIR);
  } catch (_) {
    files = [];
  }
  const uploads = files.map((name) => {
    const full = path.join(UPLOAD_DIR, name);
    let stat = null;
    try { stat = fs.statSync(full); } catch (_) { stat = null; }
    const entry = {
      name,
      url: `/uploads/${name}`,
      size: stat ? stat.size : 0,
      mtime: stat ? stat.mtime.toISOString() : null,
    };
    if (!metaOnly) {
      try {
        const buf = fs.readFileSync(full);
        const ext = path.extname(name).toLowerCase().replace('.', '');
        const mime =
          { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml' }[ext] ||
          'application/octet-stream';
        entry.type = mime;
        entry.dataUrl = `data:${mime};base64,${buf.toString('base64')}`;
      } catch (_) {
        entry.dataUrl = null;
      }
    }
    return entry;
  });

  res.setHeader('Content-Disposition', `attachment; filename="ai-office-backup-${nowIso().slice(0, 10)}.json"`);
  return res.json({
    ok: true,
    app: 'jiyoon-ai-office',
    version: 1,
    exportedAt: nowIso(),
    counts: {
      messages: db.messages.length,
      tasks: db.tasks.length,
      memos: db.memos.length,
      events: db.events.length,
      members: db.members.length,
      uploads: uploads.length,
    },
    db,
    uploads,
  });
});

app.post('/api/backup', requireSession, (req, res) => {
  const body = req.body || {};
  const snapshot = body.db ? body : { db: body, uploads: [] };
  const sourceDb = snapshot.db;
  const looksLikeDb =
    sourceDb &&
    typeof sourceDb === 'object' &&
    ['messages', 'tasks', 'memos', 'events', 'members'].some((k) => Array.isArray(sourceDb[k]));
  if (!looksLikeDb) {
    return res.status(400).json({ ok: false, error: 'bad_snapshot', message: 'db 스냅샷이 없습니다.' });
  }
  const restored = normalizeDb(snapshot.db);

  // 인증 설정은 기본적으로 현재 서버 것을 유지한다(복구 후 잠기는 사고 방지).
  if (body.restoreConfig === true) {
    restored.config = { ...db.config, ...(snapshot.db.config || {}) };
  } else {
    restored.config = db.config;
  }
  if (!restored.config.sessionSecret) restored.config.sessionSecret = randomHex(32);
  if (!restored.config.officeToken) restored.config.officeToken = randomHex(24);

  const uploads = Array.isArray(snapshot.uploads) ? snapshot.uploads : [];
  let written = 0;
  ensureDirs();
  uploads.forEach((u) => {
    if (!u || !u.dataUrl || !u.name) return;
    const match = /^data:([a-zA-Z0-9/+.-]+);base64,([A-Za-z0-9+/=\s]+)$/.exec(String(u.dataUrl));
    if (!match) return;
    const safeName = path.basename(String(u.name));
    if (!/^[A-Za-z0-9._-]+$/.test(safeName)) return;
    try {
      fs.writeFileSync(path.join(UPLOAD_DIR, safeName), Buffer.from(match[2].replace(/\s/g, ''), 'base64'));
      written += 1;
    } catch (_) { /* ignore single file failure */ }
  });

  db = restored;
  saveDb();
  console.log(`[office] 백업 복구 완료 — 메시지 ${db.messages.length}건, 이미지 ${written}개`);
  return res.json({
    ok: true,
    restoredAt: nowIso(),
    counts: {
      messages: db.messages.length,
      tasks: db.tasks.length,
      memos: db.memos.length,
      events: db.events.length,
      uploads: written,
    },
  });
});

// ── 작업 ──
app.get('/api/tasks', requireAuth, (req, res) => {
  const status = req.query.status ? String(req.query.status) : null;
  const tasks = status ? db.tasks.filter((t) => t.status === status) : db.tasks;
  res.json({ ok: true, tasks });
});

app.post('/api/tasks', requireAuth, (req, res) => {
  const body = req.body || {};
  const title = String(body.title || '').trim().slice(0, 200);
  if (!title) return res.status(400).json({ ok: false, error: 'empty_title', message: '제목을 입력해 주세요.' });
  const t = nowIso();
  const task = {
    id: nextId('task'),
    title,
    note: String(body.note || '').slice(0, 2000),
    status: ['todo', 'doing', 'done'].includes(body.status) ? body.status : 'todo',
    assignee: String(body.assignee || '').slice(0, 60),
    priority: PRIORITIES.includes(body.priority) ? body.priority : 'normal',
    due: body.due ? String(body.due).slice(0, 10) : null,
    createdAt: t,
    updatedAt: t,
  };
  db.tasks.push(task);
  saveDb();
  return res.status(201).json({ ok: true, task });
});

app.patch('/api/tasks/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const task = db.tasks.find((t) => t.id === id);
  if (!task) return res.status(404).json({ ok: false, error: 'not_found' });
  const body = req.body || {};
  if (body.title != null) task.title = String(body.title).trim().slice(0, 200) || task.title;
  if (body.note != null) task.note = String(body.note).slice(0, 2000);
  if (body.status != null && ['todo', 'doing', 'done'].includes(body.status)) task.status = body.status;
  if (body.assignee != null) task.assignee = String(body.assignee).slice(0, 60);
  if (body.priority != null && PRIORITIES.includes(body.priority)) task.priority = body.priority;
  if (body.due !== undefined) task.due = body.due ? String(body.due).slice(0, 10) : null;
  task.updatedAt = nowIso();
  saveDb();
  return res.json({ ok: true, task });
});

app.delete('/api/tasks/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const before = db.tasks.length;
  db.tasks = db.tasks.filter((t) => t.id !== id);
  if (db.tasks.length === before) return res.status(404).json({ ok: false, error: 'not_found' });
  saveDb();
  return res.json({ ok: true });
});

// ── 멤버 ──
app.get('/api/members', requireAuth, (req, res) => {
  res.json({ ok: true, members: db.members, zones: ZONES, statuses: STATUSES });
});

app.patch('/api/members/:id', requireAuth, (req, res) => {
  const member = db.members.find((m) => m.id === String(req.params.id));
  if (!member) return res.status(404).json({ ok: false, error: 'not_found' });
  const body = req.body || {};
  if (body.zone != null) {
    if (!ZONES.includes(body.zone)) return res.status(400).json({ ok: false, error: 'bad_zone' });
    member.zone = body.zone;
  }
  if (body.status != null) {
    if (!STATUSES.includes(body.status)) return res.status(400).json({ ok: false, error: 'bad_status' });
    member.status = body.status;
  }
  if (body.taskNote != null) member.taskNote = String(body.taskNote).slice(0, 300);
  if (body.name != null) member.name = String(body.name).slice(0, 60);
  member.updatedAt = nowIso();
  saveDb();
  return res.json({ ok: true, member });
});

app.post('/api/members/:id/status', requireAuth, (req, res) => {
  // 워커가 상태만 간단히 바꿀 때 쓰는 축약형
  const member = db.members.find((m) => m.id === String(req.params.id));
  if (!member) return res.status(404).json({ ok: false, error: 'not_found' });
  const body = req.body || {};
  if (body.zone && ZONES.includes(body.zone)) member.zone = body.zone;
  if (body.status && STATUSES.includes(body.status)) member.status = body.status;
  if (body.taskNote != null) member.taskNote = String(body.taskNote).slice(0, 300);
  member.updatedAt = nowIso();
  saveDb();
  return res.json({ ok: true, member });
});

// ── 메모 ──
app.get('/api/memos', requireAuth, (req, res) => {
  res.json({ ok: true, memos: db.memos });
});

app.post('/api/memos', requireAuth, (req, res) => {
  const body = req.body || {};
  const text = String(body.text || '').trim().slice(0, 4000);
  if (!text) return res.status(400).json({ ok: false, error: 'empty_memo' });
  const memo = {
    id: nextId('memo'),
    text,
    color: ['amber', 'sage', 'slate', 'rose'].includes(body.color) ? body.color : 'amber',
    createdAt: nowIso(),
    updatedAt: nowIso(),
  };
  db.memos.unshift(memo);
  saveDb();
  return res.status(201).json({ ok: true, memo });
});

app.patch('/api/memos/:id', requireAuth, (req, res) => {
  const memo = db.memos.find((m) => m.id === Number(req.params.id));
  if (!memo) return res.status(404).json({ ok: false, error: 'not_found' });
  const body = req.body || {};
  if (body.text != null) memo.text = String(body.text).slice(0, 4000);
  if (body.color != null && ['amber', 'sage', 'slate', 'rose'].includes(body.color)) memo.color = body.color;
  memo.updatedAt = nowIso();
  saveDb();
  return res.json({ ok: true, memo });
});

app.delete('/api/memos/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const before = db.memos.length;
  db.memos = db.memos.filter((m) => m.id !== id);
  if (db.memos.length === before) return res.status(404).json({ ok: false, error: 'not_found' });
  saveDb();
  return res.json({ ok: true });
});

// ── 캘린더 ──
app.get('/api/events', requireAuth, (req, res) => {
  const from = req.query.from ? String(req.query.from).slice(0, 10) : null;
  const to = req.query.to ? String(req.query.to).slice(0, 10) : null;
  let events = db.events;
  if (from) events = events.filter((e) => (e.date || '') >= from);
  if (to) events = events.filter((e) => (e.date || '') <= to);
  events = events.slice().sort((a, b) => (a.date + (a.time || '')).localeCompare(b.date + (b.time || '')));
  res.json({ ok: true, events });
});

app.post('/api/events', requireAuth, (req, res) => {
  const body = req.body || {};
  const title = String(body.title || '').trim().slice(0, 200);
  const date = String(body.date || '').slice(0, 10);
  if (!title) return res.status(400).json({ ok: false, error: 'empty_title' });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return res.status(400).json({ ok: false, error: 'bad_date', message: '날짜는 YYYY-MM-DD 형식이어야 합니다.' });
  }
  const event = {
    id: nextId('event'),
    title,
    date,
    time: body.time ? String(body.time).slice(0, 5) : null,
    note: String(body.note || '').slice(0, 1000),
    color: ['amber', 'sage', 'slate', 'rose'].includes(body.color) ? body.color : 'amber',
    createdAt: nowIso(),
  };
  db.events.push(event);
  saveDb();
  return res.status(201).json({ ok: true, event });
});

app.patch('/api/events/:id', requireAuth, (req, res) => {
  const event = db.events.find((e) => e.id === Number(req.params.id));
  if (!event) return res.status(404).json({ ok: false, error: 'not_found' });
  const body = req.body || {};
  if (body.title != null) event.title = String(body.title).slice(0, 200) || event.title;
  if (body.date != null && /^\d{4}-\d{2}-\d{2}$/.test(String(body.date))) event.date = String(body.date);
  if (body.time !== undefined) event.time = body.time ? String(body.time).slice(0, 5) : null;
  if (body.note != null) event.note = String(body.note).slice(0, 1000);
  if (body.color != null && ['amber', 'sage', 'slate', 'rose'].includes(body.color)) event.color = body.color;
  saveDb();
  return res.json({ ok: true, event });
});

app.delete('/api/events/:id', requireAuth, (req, res) => {
  const id = Number(req.params.id);
  const before = db.events.length;
  db.events = db.events.filter((e) => e.id !== id);
  if (db.events.length === before) return res.status(404).json({ ok: false, error: 'not_found' });
  saveDb();
  return res.json({ ok: true });
});

// ── 대시보드용 한 번에 (편의) ──
app.get('/api/state', requireAuth, (req, res) => {
  const last = db.messages[db.messages.length - 1] || null;
  res.json({
    ok: true,
    serverTime: nowIso(),
    uptimeSec: Math.round(process.uptime()),
    members: db.members,
    tasks: db.tasks,
    memos: db.memos,
    events: db.events,
    recentMessages: db.messages.slice(-8).reverse(),
    meta: db.meta,
    counters: { ...db.counters, messageCount: db.messages.length },
    lastMessageId: last ? last.id : 0,
  });
});

// ── 정적 파일 ──
app.use(
  express.static(PUBLIC_DIR, {
    etag: true,
    maxAge: 0,
    setHeaders: (res, filePath) => {
      if (filePath.endsWith('sw.js')) res.setHeader('Cache-Control', 'no-cache');
    },
  })
);
app.use('/uploads', requireAuth, express.static(UPLOAD_DIR, { maxAge: '7d', fallthrough: true }));

// SPA 폴백 (API·업로드 경로는 제외)
app.use((req, res, next) => {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next();
  if (req.path === '/api' || req.path.startsWith('/api/') || req.path.startsWith('/uploads/')) return next();
  return res.sendFile(path.join(PUBLIC_DIR, 'index.html'));
});

app.use('/api', (req, res) => res.status(404).json({ ok: false, error: 'not_found', path: req.path }));

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error('[office] 오류:', err && err.message);
  const status = err && err.statusCode ? err.statusCode : 500;
  res.status(status).json({ ok: false, error: 'server_error', message: (err && err.message) || '알 수 없는 오류' });
});

const server = app.listen(PORT, () => {
  console.log(`[office] 지윤 AI 오피스 실행中 → http://localhost:${PORT}`);
  console.log(`[office] DATA_DIR=${DATA_DIR}`);
  console.log(`[office] 기본 PIN: ${process.env.OFFICE_PIN ? 'OFFICE_PIN 환경변수 사용' : pinIsDefault() ? '0000 (변경 권장)' : '설정됨'}`);
  if (!process.env.OFFICE_TOKEN) {
    console.log(`[office] OFFICE_TOKEN 미설정 — 자동 발급된 토큰: ${db.config.officeToken}`);
  }
});

process.on('SIGTERM', () => {
  console.log('[office] SIGTERM — 저장 후 종료');
  try { saveDb(); } catch (_) { /* ignore */ }
  server.close(() => process.exit(0));
});
process.on('SIGINT', () => {
  console.log('[office] SIGINT — 저장 후 종료');
  try { saveDb(); } catch (_) { /* ignore */ }
  server.close(() => process.exit(0));
});

module.exports = { app, server };
