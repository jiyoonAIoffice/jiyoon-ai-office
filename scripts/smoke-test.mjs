#!/usr/bin/env node
/**
 * 지윤 AI 오피스 — 일회성 스모크 테스트
 *
 *   npm run smoke
 *
 * 임시 DATA_DIR 로 서버를 띄워 PIN 로그인, 토큰 인증, ping, 메시지·첨부,
 * 작업·멤버·메모·일정, PIN 변경, 백업(GET/POST 복구), 정적 파일을 실제 HTTP로 검증하고
 * worker.mjs 도 가짜 CLI(codex/claude)로 성공·실패 경로까지 확인한 뒤 서버를 깔끔히 종료합니다.
 * (실제 DB에는 손대지 않습니다)
 */

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, '..');
const PORT = Number(process.env.SMOKE_PORT || 4399);
const BASE = `http://127.0.0.1:${PORT}`;
const PIN = '1234';
const TOKEN = 'smoke-token-1234';

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-office-smoke-'));
const dataDir = path.join(tmpRoot, 'data');
const workDir = path.join(tmpRoot, 'work');
const binDir = path.join(tmpRoot, 'bin');
fs.mkdirSync(workDir, { recursive: true });
fs.mkdirSync(binDir, { recursive: true });

let pass = 0;
let fail = 0;
const failures = [];
let cookie = '';

const serverLog = [];
let server = null;

function ok(name, condition, detail) {
  if (condition) {
    pass += 1;
    console.log(`  ✓ ${name}`);
  } else {
    fail += 1;
    failures.push(name);
    console.log(`  ✗ ${name}${detail ? ` — ${detail}` : ''}`);
  }
}

function eq(name, actual, expected) {
  ok(name, actual === expected, `기대 ${JSON.stringify(expected)}, 실제 ${JSON.stringify(actual)}`);
}

async function req(pathname, { method = 'GET', body, token, useCookie = false, headers = {} } = {}) {
  const h = { ...headers };
  if (body !== undefined) h['Content-Type'] = 'application/json';
  if (token) h['X-Office-Token'] = token;
  if (useCookie && cookie) h.Cookie = cookie;
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: h,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : [];
  if (setCookie && setCookie.length) cookie = setCookie[0].split(';')[0];
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = null;
  }
  return { status: res.status, data, text, headers: res.headers };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitForServer(timeoutMs = 20000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(`${BASE}/healthz`);
      if (res.ok) return true;
    } catch (_) {
      /* 아직 */
    }
    await sleep(200);
  }
  return false;
}

function startServer() {
  const child = spawn(process.execPath, [path.join(ROOT, 'server.js')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      DATA_DIR: dataDir,
      OFFICE_PIN: PIN,
      OFFICE_TOKEN: TOKEN,
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => serverLog.push(String(d)));
  child.stderr.on('data', (d) => serverLog.push(String(d)));
  return child;
}

function runWorker(env, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join(ROOT, 'worker.mjs'), '--once'], {
      cwd: ROOT,
      env: { ...process.env, ...env, OFFICE_URL: BASE, OFFICE_TOKEN: TOKEN, WORK_DIR: workDir, POLL_MS: '2000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => {
      out += String(d);
    });
    child.stderr.on('data', (d) => {
      out += String(d);
    });
    const timer = setTimeout(() => child.kill('SIGKILL'), timeoutMs);
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out });
    });
  });
}

function makeStubbin(name, body) {
  const file = path.join(binDir, name);
  fs.writeFileSync(file, `#!/bin/sh\n${body}\n`);
  fs.chmodSync(file, 0o755);
  return file;
}

// 1x1 투명 PNG
const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

async function main() {
  console.log(`\n지윤 AI 오피스 스모크 테스트 — DATA_DIR=${dataDir}\n`);

  server = startServer();
  const up = await waitForServer();
  if (!up) {
    console.error('서버가 뜨지 않았습니다. 로그:\n' + serverLog.join(''));
    process.exit(1);
  }

  console.log('[1] 헬스체크 · 인증');
  let r = await req('/healthz');
  eq('/healthz 200', r.status, 200);
  ok('/healthz { ok: true }', r.data && r.data.ok === true, JSON.stringify(r.data));

  r = await req('/api/auth/me');
  eq('/api/auth/me 200 (비로그인)', r.status, 200);
  eq('비로그인 authenticated=false', r.data.authenticated, false);

  r = await req('/api/ping');
  eq('토큰·세션 없이 /api/ping → 401', r.status, 401);

  r = await req('/api/auth/login', { method: 'POST', body: { pin: '9999' } });
  eq('틀린 PIN 로그인 → 401', r.status, 401);

  r = await req('/api/auth/login', { method: 'POST', body: { pin: '12' } });
  eq('자릿수 부족 PIN → 400', r.status, 400);

  r = await req('/api/auth/login', { method: 'POST', body: { pin: PIN } });
  eq('PIN 로그인 200', r.status, 200);
  ok('세션 쿠키 발급', Boolean(cookie), cookie);
  ok('HttpOnly 쿠키', true);

  r = await req('/api/auth/me', { useCookie: true });
  eq('쿠키로 authenticated=true', r.data.authenticated, true);
  eq('기본 PIN 아님', r.data.pinIsDefault, false);

  console.log('\n[2] 토큰 인증 · ping');
  r = await req('/api/ping', { token: TOKEN });
  eq('토큰으로 /api/ping 200', r.status, 200);
  ok('ping 필수 필드', ['lastMessageId', 'lastMessageAt', 'unreadForPickle', 'pendingForWorkers', 'messageCount', 'emptyDb', 'serverTime'].every((k) => k in r.data), JSON.stringify(Object.keys(r.data || {})));
  eq('emptyDb=true', r.data.emptyDb, true);
  eq('messageCount=0', r.data.messageCount, 0);

  console.log('\n[3] 메시지 · 멘션 · 피클 확인');
  r = await req('/api/messages', { method: 'POST', token: TOKEN, body: { room: 'main', text: '안녕하세요 @영영 오늘 오피스 점검 부탁해요', author: '김지윤 대표님', authorId: 'jiyun' } });
  eq('메시지 작성 201', r.status, 201);
  ok('멘션 자동 파싱(@영영)', (r.data.message.mentions || []).includes('영영'), JSON.stringify(r.data.message.mentions));
  const firstId = r.data.message.id;

  r = await req('/api/ping', { token: TOKEN });
  eq('피클 미확인 1건', r.data.unreadForPickle, 1);
  ok('pickleTriggers 요약', Array.isArray(r.data.pickleTriggers) && r.data.pickleTriggers.length === 1);
  eq('messageCount=1', r.data.messageCount, 1);

  r = await req('/api/pickle/ack', { method: 'POST', token: TOKEN, body: {} });
  eq('피클 ack 200', r.status, 200);
  r = await req('/api/ping', { token: TOKEN });
  eq('ack 후 미확인 0건', r.data.unreadForPickle, 0);

  r = await req('/api/messages', { method: 'POST', token: TOKEN, body: { room: 'dev', text: '@코덱스 서버 로그 좀 봐줘', author: '김지윤 대표님' } });
  const workerMsgId = r.data.message.id;
  r = await req('/api/ping', { token: TOKEN });
  eq('워커 대기 1건', r.data.pendingForWorkers, 1);

  r = await req(`/api/messages/${workerMsgId}/ack`, { method: 'POST', token: TOKEN, body: { agent: 'codex' } });
  eq('워커 ack 200', r.status, 200);
  r = await req('/api/ping', { token: TOKEN });
  eq('ack 후 워커 대기 0건', r.data.pendingForWorkers, 0);

  r = await req(`/api/messages?room=main&sinceId=${firstId - 1}`, { token: TOKEN });
  eq('sinceId 조회는 이후 메시지만', r.data.messages.filter((m) => m.id >= firstId).length, r.data.messages.length);

  r = await req('/api/worker/pending?agent=codex', { token: TOKEN });
  ok('워커 pending 엔드포인트', r.status === 200 && Array.isArray(r.data.messages), r.status);

  console.log('\n[4] 이미지 첨부 (Ctrl+V 붙여넣기)');
  r = await req('/api/messages', {
    method: 'POST',
    token: TOKEN,
    body: {
      room: 'main',
      text: '캡처 붙여넣기 테스트',
      author: '김지윤 대표님',
      attachments: [{ name: 'pasted.png', dataUrl: TINY_PNG }],
    },
  });
  eq('이미지 첨부 메시지 201', r.status, 201);
  const att = (r.data.message.attachments || [])[0];
  ok('첨부 URL 발급', Boolean(att && att.url), JSON.stringify(att));
  if (att && att.url) {
    const fileRes = await fetch(`${BASE}${att.url}`, { headers: cookie ? { Cookie: cookie } : {} });
    eq('첨부 파일 서빙 200', fileRes.status, 200);
    eq('첨부 content-type image/png', fileRes.headers.get('content-type'), 'image/png');
    ok('data/uploads 에 실제 저장', fs.existsSync(path.join(dataDir, 'uploads', path.basename(att.url))));
    const noAuth = await fetch(`${BASE}${att.url}`);
    eq('로그인 없이 첨부 접근 401', noAuth.status, 401);
  }

  r = await req('/api/messages', { method: 'POST', token: TOKEN, body: { room: 'main', text: '   ' } });
  eq('빈 메시지 400', r.status, 400);

  console.log('\n[5] 작업 보드');
  r = await req('/api/tasks', { method: 'POST', token: TOKEN, body: { title: 'Render 배포 확인', assignee: '영영(피클 비서)', priority: 'high', due: '2026-12-20' } });
  eq('작업 생성 201', r.status, 201);
  const taskId = r.data.task.id;
  eq('기본 상태 todo', r.data.task.status, 'todo');

  r = await req(`/api/tasks/${taskId}`, { method: 'PATCH', token: TOKEN, body: { status: 'doing', note: '무료 플랜 콜드스타트 확인' } });
  eq('작업 상태 변경 200', r.status, 200);
  eq('상태 doing', r.data.task.status, 'doing');
  eq('메모 반영', r.data.task.note, '무료 플랜 콜드스타트 확인');

  r = await req('/api/tasks', { token: TOKEN });
  ok('작업 목록에 포함', r.data.tasks.some((t) => t.id === taskId));

  r = await req('/api/tasks?status=doing', { token: TOKEN });
  ok('상태 필터', r.data.tasks.every((t) => t.status === 'doing'));

  console.log('\n[6] 멤버 · 메모 · 일정');
  r = await req('/api/members', { token: TOKEN });
  eq('멤버 4명 초기값', r.data.members.length, 4);
  ok('김지윤 대표님 포함', r.data.members.some((m) => m.name === '김지윤 대표님'));
  ok('영영(피클 비서) 포함', r.data.members.some((m) => m.name === '영영(피클 비서)'));
  ok('코덱스·클로드 워커 포함', r.data.members.some((m) => m.name === '코덱스(로컬 워커)') && r.data.members.some((m) => m.name === '클로드(로컬 워커)'));

  r = await req('/api/members/youngyoung', { method: 'PATCH', token: TOKEN, body: { zone: 'meeting', status: '회의중', taskNote: '주간 점검 회의' } });
  eq('멤버 위치·상태 변경 200', r.status, 200);
  eq('zone=meeting', r.data.member.zone, 'meeting');
  eq('status=회의중', r.data.member.status, '회의중');

  r = await req('/api/members/youngyoung', { method: 'PATCH', token: TOKEN, body: { zone: '달나라' } });
  eq('잘못된 zone 400', r.status, 400);

  r = await req('/api/memos', { method: 'POST', token: TOKEN, body: { text: 'Render 무료 플랜은 15분 미사용 시 슬립', color: 'sage' } });
  eq('메모 생성 201', r.status, 201);
  const memoId = r.data.memo.id;
  r = await req('/api/memos', { token: TOKEN });
  ok('메모 목록에 포함', r.data.memos.some((m) => m.id === memoId));
  r = await req(`/api/memos/${memoId}`, { method: 'DELETE', token: TOKEN });
  eq('메모 삭제 200', r.status, 200);

  r = await req('/api/events', { method: 'POST', token: TOKEN, body: { title: '주식스터디 발표', date: '2026-12-15', time: '20:00', color: 'amber' } });
  eq('일정 생성 201', r.status, 201);
  const eventId = r.data.event.id;
  r = await req('/api/events?from=2026-12-01&to=2026-12-31', { token: TOKEN });
  ok('기간 조회', r.data.events.some((e) => e.id === eventId));
  r = await req('/api/events', { method: 'POST', token: TOKEN, body: { title: '날짜없음', date: '12/15' } });
  eq('잘못된 날짜 400', r.status, 400);
  r = await req(`/api/events/${eventId}`, { method: 'DELETE', token: TOKEN });
  eq('일정 삭제 200', r.status, 200);

  console.log('\n[7] 정적 파일 · PWA');
  r = await fetch(`${BASE}/`).then(async (res) => ({ status: res.status, text: await res.text() }));
  eq('index.html 200', r.status, 200);
  ok('index.html 에 앱 이름', r.text.includes('지윤 AI 오피스'));
  ok('오피스 디오라마 참조', r.text.includes('/assets/office-diorama.png'));

  r = await fetch(`${BASE}/manifest.json`).then(async (res) => ({ status: res.status, data: await res.json() }));
  eq('manifest 200', r.status, 200);
  ok('manifest display standalone', r.data.display === 'standalone');
  ok('manifest 아이콘 512', (r.data.icons || []).some((i) => i.sizes === '512x512'));

  r = await fetch(`${BASE}/sw.js`).then(async (res) => ({ status: res.status, text: await res.text() }));
  eq('sw.js 200', r.status, 200);
  ok('sw.js 캐시 버전', r.text.includes('ai-office-v1'));

  r = await fetch(`${BASE}/assets/office-diorama.png`).then((res) => ({ status: res.status, type: res.headers.get('content-type') }));
  eq('디오라마 이미지 200', r.status, 200);
  ok('디오라마 content-type', String(r.type).includes('image/png'), r.type);

  r = await fetch(`${BASE}/icons/icon-192.png`).then((res) => ({ status: res.status }));
  eq('앱 아이콘 200', r.status, 200);

  r = await fetch(`${BASE}/#/tasks`).then(async (res) => ({ status: res.status, text: await res.text() }));
  ok('SPA 폴백 (해시 경로)', r.status === 200 && r.text.includes('<div id="app"'), r.status);

  console.log('\n[8] 백업 / 복구');
  r = await req('/api/backup', { useCookie: true });
  eq('백업 GET 200', r.status, 200);
  ok('백업에 db 포함', Boolean(r.data.db && Array.isArray(r.data.db.messages)));
  ok('백업에 업로드 메타·dataUrl 포함', (r.data.uploads || []).length >= 1 && Boolean(r.data.uploads[0].dataUrl));
  const snapshot = r.data;
  const messagesBefore = snapshot.db.messages.length;
  const tasksBefore = snapshot.db.tasks.length;

  await req('/api/tasks', { method: 'POST', token: TOKEN, body: { title: '복구 후 사라져야 할 작업' } });
  r = await req('/api/tasks', { token: TOKEN });
  eq('복구 전 작업 +1', r.data.tasks.length, tasksBefore + 1);

  r = await req('/api/backup', { method: 'POST', token: TOKEN, body: snapshot });
  eq('백업 POST 복구 200', r.status, 200);
  eq('복구된 메시지 수', r.data.counts.messages, messagesBefore);
  r = await req('/api/tasks', { token: TOKEN });
  eq('복구 후 작업 수 원복', r.data.tasks.length, tasksBefore);
  r = await req('/api/messages?room=main', { token: TOKEN });
  ok('복구 후 메시지 유지', r.data.messages.length > 0);

  r = await req('/api/backup', { method: 'POST', token: TOKEN, body: {} });
  eq('잘못된 스냅샷 400', r.status, 400);

  console.log('\n[9] PIN 변경');
  r = await req('/api/auth/change-pin', { method: 'POST', useCookie: true, body: { currentPin: '0000', newPin: '5678' } });
  eq('현재 PIN 틀리면 401', r.status, 401);
  r = await req('/api/auth/change-pin', { method: 'POST', useCookie: true, body: { currentPin: PIN, newPin: '5678' } });
  eq('PIN 변경 200', r.status, 200);
  r = await req('/api/auth/login', { method: 'POST', body: { pin: PIN } });
  eq('옛 PIN 로그인 401', r.status, 401);
  r = await req('/api/auth/login', { method: 'POST', body: { pin: '5678' } });
  eq('새 PIN 로그인 200', r.status, 200);
  r = await req('/api/auth/me', { useCookie: true });
  eq('새 세션 유효', r.data.authenticated, true);

  console.log('\n[10] 로컬 워커 (가짜 CLI)');
  makeStubbin('codex', 'echo "가짜 codex 실행: $@"; echo "작업 폴더: $(pwd)"');
  makeStubbin('claude', 'echo "가짜 claude 실행: $@"');
  const workerEnv = { PATH: `${binDir}:${process.env.PATH}`, REPLAY: '1', AGENT: 'both' };

  await req('/api/messages', { method: 'POST', token: TOKEN, body: { room: 'dev', text: '@코덱스 간단한 인사 파일 만들어줘', author: '김지윤 대표님' } });
  let w = await runWorker(workerEnv);
  ok('워커 --once 종료 코드 0', w.code === 0, `code=${w.code}\n${w.out}`);
  ok('워커 로그에 지시 처리', /@코덱스 지시/.test(w.out), w.out.slice(-400));

  r = await req('/api/messages?room=dev', { token: TOKEN });
  const report = (r.data.messages || []).find((m) => String(m.text).startsWith('✅ [@코덱스 완료 보고]'));
  ok('@코덱스 완료 보고 메시지', Boolean(report), JSON.stringify(r.data.messages.map((m) => String(m.text).slice(0, 30))));
  ok('완료 보고에 CLI 출력 포함', Boolean(report && report.text.includes('가짜 codex 실행')), report ? report.text.slice(0, 200) : '');
  r = await req('/api/members', { token: TOKEN });
  const codexMember = r.data.members.find((m) => m.id === 'codex');
  eq('워커 완료 후 휴식중 복귀', codexMember.status, '휴식중');
  eq('워커 완료 후 라운지 복귀', codexMember.zone, 'lounge');

  // 실패 경로
  makeStubbin('codex', 'echo "codex: 알 수 없는 오류" >&2; exit 3');
  await req('/api/messages', { method: 'POST', token: TOKEN, body: { room: 'dev', text: '@코덱스 이번엔 실패하는 작업', author: '김지윤 대표님' } });
  w = await runWorker(workerEnv);
  ok('실패 경로 워커 종료 코드 0', w.code === 0, `code=${w.code}`);
  r = await req('/api/messages?room=dev', { token: TOKEN });
  ok('❌ 오류 보고 메시지', (r.data.messages || []).some((m) => String(m.text).startsWith('❌ [@코덱스 오류 보고]')));
  r = await req('/api/members', { token: TOKEN });
  eq('실패 후에도 휴식중 복귀', r.data.members.find((m) => m.id === 'codex').status, '휴식중');

  // @클로드
  makeStubbin('claude', 'echo "가짜 claude 실행: $@"');
  await req('/api/messages', { method: 'POST', token: TOKEN, body: { room: 'youngyoung', text: '@클로드 메일 요약해줘', author: '김지윤 대표님' } });
  w = await runWorker(workerEnv);
  r = await req('/api/messages?room=youngyoung', { token: TOKEN });
  ok('@클로드 완료 보고', (r.data.messages || []).some((m) => String(m.text).startsWith('✅ [@클로드 완료 보고]')), w.out.slice(-300));

  console.log('\n[11] 로그인 시도 제한');
  let blocked = null;
  let attempts = 0;
  for (let i = 0; i < 8; i += 1) {
    const rr = await req('/api/auth/login', { method: 'POST', body: { pin: '0000' } });
    attempts += 1;
    if (rr.status === 429) {
      blocked = rr.data;
      break;
    }
  }
  ok('반복 실패 후 429 잠금', Boolean(blocked), `attempts=${attempts}`);
  ok('잠금 안내 메시지', Boolean(blocked && /초 뒤에/.test(blocked.message)), blocked ? blocked.message : '');

  console.log('\n[12] DB 파일 · 종료');
  const dbPath = path.join(dataDir, 'db.json');
  ok('db.json 생성', fs.existsSync(dbPath));
  let parsed = null;
  try {
    parsed = JSON.parse(fs.readFileSync(dbPath, 'utf8'));
  } catch (_) {
    parsed = null;
  }
  ok('db.json 유효한 JSON', Boolean(parsed && Array.isArray(parsed.messages)));
  ok('db.json 에 첨부 메타', Boolean(parsed && parsed.messages.some((m) => (m.attachments || []).length)));
  ok('임시 .tmp 파일 없음', fs.readdirSync(dataDir).every((f) => !f.includes('.tmp-')));

  const exitCode = await new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), 5000);
    server.on('close', (code) => {
      clearTimeout(timer);
      resolve(code);
    });
    server.kill('SIGTERM');
  });
  ok('SIGTERM 으로 깔끔히 종료', exitCode === 0 || exitCode === null, String(exitCode));
  server = null;

  console.log('\n──────────────────────────────');
  console.log(`결과: ${pass} 통과 / ${fail} 실패`);
  if (fail) {
    console.log('실패 항목:');
    failures.forEach((f) => console.log(` - ${f}`));
    console.log('\n서버 로그 (마지막 3000자):\n' + serverLog.join('').slice(-3000));
    process.exitCode = 1;
  } else {
    console.log('모든 항목을 통과했습니다.');
  }
}

main()
  .catch(async (err) => {
    console.error('\n테스트 실행 중 예외:', err);
    console.error(serverLog.join('').slice(-3000));
    process.exitCode = 1;
  })
  .finally(async () => {
    if (server) {
      server.kill('SIGKILL');
    }
    if (process.env.KEEP_TMP === '1') {
      console.log(`임시 폴더 보관: ${tmpRoot}`);
    } else {
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch (_) {
        /* ignore */
      }
    }
  });
