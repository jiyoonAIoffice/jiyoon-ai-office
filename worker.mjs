#!/usr/bin/env node
/**
 * 지윤 AI 오피스 — 로컬 워커 (집 PC에서 실행)
 *
 *   node worker.mjs
 *
 * 외부 패키지 없이 Node 18+ 내장 fetch / child_process 만 사용합니다.
 *
 * 환경변수
 *   OFFICE_URL      오피스 주소 (기본 http://localhost:3000)
 *   OFFICE_TOKEN    서버의 X-Office-Token 값 (필수)
 *   WORK_DIR        CLI를 실행할 디렉터리 (기본 현재 디렉터리)
 *   POLL_MS         폴링 주기 ms (기본 25000)
 *   AGENT           codex | claude | both (기본 both)
 *   WORK_TIMEOUT_MS 명령 제한 시간 ms (기본 600000 = 10분)
 *   REPLAY         1이면 워커 시작 시 밀린 지시도 처리 (기본 0: 지금 이후 메시지만)
 *
 * 동작
 *   1) 25초마다 GET /api/messages?sinceId=... 로 새 메시지를 확인
 *   2) @코덱스 멘션이 있으면 멤버 상태를 업무중(work)으로 바꾸고
 *      WORK_DIR 에서 `codex exec "<지시내용>"` 실행
 *   3) 끝나면 회의실에 `✅ [@코덱스 완료 보고]` 전송 후 휴식중(lounge) 복귀
 *   4) @클로드 는 `claude -p "<지시내용>"` 로 동일하게 처리
 *   5) 실패하면 `❌ [@코덱스 오류 보고]` 를 남기고 상태 복귀
 *
 * 옵션: --once  한 번만 폴링하고 종료 (테스트용)
 */

import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';

const OFFICE_URL = (process.env.OFFICE_URL || 'http://localhost:3000').replace(/\/+$/, '');
const OFFICE_TOKEN = process.env.OFFICE_TOKEN || '';
const WORKER_ID = process.env.WORKER_ID || `${os.hostname()}-${process.pid}`;
const WORK_DIR = path.resolve(process.env.WORK_DIR || process.cwd());
const POLL_MS = Math.max(2000, Number(process.env.POLL_MS || 25000));
const WORK_TIMEOUT_MS = Math.max(10000, Number(process.env.WORK_TIMEOUT_MS || 600000));
const REPLAY = process.env.REPLAY === '1';
const ONCE = process.argv.includes('--once');
const AGENT_FILTER = (process.env.AGENT || 'all').toLowerCase();

const ROOM_LABEL = { main: '대회의실', youngyoung: '영영 비서실', dev: '개발·작업실' };

const AGENTS = [
  {
    key: 'codex',
    korean: '코덱스',
    memberId: 'codex',
    name: '코덱스(로컬 워커)',
    bin: process.env.CODEX_BIN || 'codex',
    args: (instruction) => ['exec', instruction],
    label: 'codex exec',
  },
  {
    key: 'claude',
    korean: '클로드',
    memberId: 'claude',
    name: '클로드(로컬 워커)',
    bin: process.env.CLAUDE_BIN || 'claude',
    args: (instruction) => ['-p', instruction],
    label: 'claude -p',
  },
  {
    key: 'gemini',
    korean: '제미나이',
    memberId: 'gemini',
    name: '제미나이(무료 워커)',
    bin: process.env.GEMINI_BIN || 'gemini',
    args: (instruction) => ['-p', instruction],
    label: 'gemini -p',
  },
  {
    key: 'muse',
    korean: '그록',
    aliases: ['뮤즈'], // 기존 메시지의 @뮤즈 멘션도 계속 인식
    memberId: 'muse',
    name: '그록(무료 Groq)',
    bin: process.env.MUSE_BIN || 'muse',
    args: (instruction) => [instruction],
    label: 'groq llama-3.3',
  },
].filter((a) => AGENT_FILTER === 'all' || AGENT_FILTER === 'both' || AGENT_FILTER.split(',').map((s) => s.trim()).includes(a.key));

const state = {
  busy: Object.fromEntries(AGENTS.map((a) => [a.key, false])),
  cursors: Object.fromEntries(AGENTS.map((a) => [a.key, 0])),
  polling: false,
  stopping: false,
  lastError: null,
};

const log = (...args) => console.log(`[${new Date().toLocaleTimeString('ko-KR', { hour12: false })}]`, ...args);

// ─────────────────────────── HTTP ───────────────────────────

async function api(pathname, { method = 'GET', body } = {}) {
  const res = await fetch(`${OFFICE_URL}${pathname}`, {
    method,
    headers: {
      'X-Office-Token': OFFICE_TOKEN,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch (_) {
    data = { raw: text };
  }
  if (!res.ok) {
    const message = (data && (data.message || data.error)) || `HTTP ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return data;
}

const setMemberStatus = (agent, patch) =>
  api(`/api/members/${agent.memberId}`, { method: 'PATCH', body: patch });

const ackMessage = (agent, messageId) =>
  api(`/api/messages/${messageId}/ack`, { method: 'POST', body: { agent: agent.key } });

const sendRoomMessage = (room, text) =>
  api('/api/messages', {
    method: 'POST',
    body: { room, text, author: '로컬 워커', kind: 'report' },
  });

// ─────────────────────────── CLI 실행 ───────────────────────────

function tail(text, max = 4000) {
  const clean = String(text || '')
    .replace(/\u001b\[[0-9;]*m/g, '') // ANSI 색상 제거
    .replace(/\r\n/g, '\n')
    .trim();
  if (clean.length <= max) return clean;
  return `…(앞부분 생략)\n${clean.slice(-max)}`;
}

function quotePowerShell(arg) {
  return `'${String(arg).replace(/'/g, "''")}'`;
}

async function runGeminiApi(instruction) {
  const rawKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '';
  const apiKey = rawKey.trim().replace(/^["“”']+|["“”']+$/g, '');
  const models = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : ['gemini-3.8-flash', 'gemini-3.5-flash-lite'];
  const payload = JSON.stringify({
    contents: [{ role: 'user', parts: [{ text: instruction }] }],
  });

  const errors = [];
  for (const model of models) {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
        body: payload,
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        const parts = data?.candidates?.[0]?.content?.parts || [];
        const text = parts.map((p) => p.text || '').join('').trim();
        return { ok: true, code: 0, stdout: text || '(응답이 비어 있습니다)', stderr: '' };
      }
      errors.push(`${model}: ${data?.error?.message || `HTTP ${res.status}`}`);
    } catch (err) {
      errors.push(`${model}: ${err.message}`);
    }
  }
  return { ok: false, code: 1, stdout: '', stderr: `Gemini API 오류: ${errors.join(' | ')}` };
}

async function pickGroqModel(apiKey) {
  if (process.env.GROQ_MODEL) return process.env.GROQ_MODEL;
  try {
    const res = await fetch('https://api.groq.com/openai/v1/models', {
      headers: { Authorization: `Bearer ${apiKey}` },
    });
    const data = await res.json().catch(() => ({}));
    const ids = (data?.data || []).map((m) => m.id).filter(Boolean);
    const preferred = [
      'openai/gpt-oss-120b',
      'llama-3.3-70b-versatile',
      'meta-llama/llama-4-maverick-17b-128e-instruct',
      'meta-llama/llama-4-scout-17b-16e-instruct',
      'qwen/qwen3-32b',
      'llama-3.1-8b-instant',
    ];
    for (const p of preferred) {
      if (ids.includes(p)) return p;
    }
    const chat = ids.find((id) => !/whisper|guard|tts|playai|orpheus/i.test(id));
    if (chat) return chat;
  } catch (_) {
    /* ignore */
  }
  return 'openai/gpt-oss-120b';
}

async function runGroqApi(instruction) {
  const rawKey = process.env.GROQ_API_KEY || '';
  const apiKey = rawKey.trim().replace(/^["“”']+|["“”']+$/g, '');
  const model = await pickGroqModel(apiKey);
  try {
    const res = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model,
        messages: [{ role: 'user', content: instruction }],
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok) {
      const text = (data?.choices?.[0]?.message?.content || '').trim();
      return { ok: true, code: 0, stdout: text || '(응답이 비어 있습니다)', stderr: '' };
    }
    return { ok: false, code: 1, stdout: '', stderr: `Groq API 오류 (${model}): ${data?.error?.message || `HTTP ${res.status}`}` };
  } catch (err) {
    return { ok: false, code: 1, stdout: '', stderr: `Groq API 오류: ${err.message}` };
  }
}

function runCli(agent, instruction) {
  if (agent.key === 'gemini' && (process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)) {
    return runGeminiApi(instruction);
  }
  if (agent.key === 'muse' && process.env.GROQ_API_KEY) {
    return runGroqApi(instruction);
  }
  if (agent.key === 'muse') {
    return Promise.resolve({
      ok: false,
      code: 1,
      stdout: '',
      stderr: 'GROQ_API_KEY가 설정되지 않았습니다. PowerShell에 $env:GROQ_API_KEY="gsk_..." 를 넣고 다시 실행해 주세요.',
    });
  }
  const args = agent.args(instruction);
  const isWin = process.platform === 'win32';

  return new Promise((resolve) => {
    let child;
    if (isWin) {
      const command = `& ${quotePowerShell(agent.bin)} ${args.map(quotePowerShell).join(' ')}`;
      child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
        cwd: WORK_DIR,
        windowsHide: true,
      });
    } else {
      child = spawn(agent.bin, args, {
        cwd: WORK_DIR,
        env: { ...process.env, FORCE_COLOR: '0' },
        shell: false,
      });
    }

    let stdout = '';
    let stderr = '';
    let finished = false;

    const finish = (result) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(result);
    };

    const timer = setTimeout(() => {
      log(`⏱ ${agent.label} 제한 시간(${Math.round(WORK_TIMEOUT_MS / 1000)}s) 초과 — 중단`);
      try {
        if (isWin) spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true });
        else child.kill('SIGTERM');
      } catch (_) {
        /* ignore */
      }
      finish({ ok: false, code: null, stdout, stderr: `${stderr}\n(제한 시간 초과로 중단)` });
    }, WORK_TIMEOUT_MS);

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 400000) stdout = stdout.slice(-200000);
    });
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString();
      if (stderr.length > 400000) stderr = stderr.slice(-200000);
    });

    child.on('error', (err) => {
      finish({ ok: false, code: null, stdout, stderr: `${stderr}\n${err.message}` });
    });

    child.on('close', (code) => {
      finish({ ok: code === 0, code, stdout, stderr });
    });
  });
}

// ─────────────────────────── 지시 처리 ───────────────────────────

function mentions(text, korean) {
  return new RegExp(`@${korean}(?![가-힣A-Za-z0-9_])`).test(String(text || ''));
}

function cleanInstruction(message) {
  return String(message.text || '')
    .replace(/@(코덱스|클로드|제미나이|그록|뮤즈|영영|피클|all|지윤)/g, ' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function claimMessage(agent, id) {
  const res = await fetch(`${OFFICE_URL}/api/messages/${id}/claim`, {
    method: 'POST',
    headers: {
      'X-Office-Token': OFFICE_TOKEN,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ agent: agent.key, workerId: WORKER_ID }),
  });
  if (res.status === 409) return false;
  if (!res.ok) throw new Error(`claim HTTP ${res.status}`);
  return true;
}

async function handle(agent, message) {
  const instruction = cleanInstruction(message);
  const room = message.room || 'main';
  const roomName = ROOM_LABEL[room] || room;

  if (!instruction) {
    await ackMessage(agent, message.id).catch(() => {});
    return;
  }

  try {
    const claimed = await claimMessage(agent, message.id);
    if (!claimed) {
      log(`⏭ ${agent.korean} #${message.id} 다른 PC에서 이미 선점함 — 건너뜀`);
      return;
    }
  } catch (err) {
    log(`⚠️ claim 실패(${err.message}), 건너뜀`);
    return;
  }

  state.busy[agent.key] = true;
  log(`▶ @${agent.korean} 지시 #${message.id} (${roomName}) — ${instruction.slice(0, 60)}`);

  try {
    await setMemberStatus(agent, {
      zone: 'work',
      status: '업무중',
      taskNote: instruction.slice(0, 120),
    });

    const started = Date.now();
    const result = await runCli(agent, instruction);
    const seconds = Math.round((Date.now() - started) / 1000);
    const detail = tail(result.ok ? result.stdout || '(출력 없음)' : result.stderr || result.stdout || '(출력 없음)');

    const header = result.ok
      ? `✅ [@${agent.korean} 완료 보고]`
      : `❌ [@${agent.korean} 오류 보고] (exit ${result.code == null ? 'n/a' : result.code})`;

    const body = [
      header,
      '',
      `· 방: ${roomName}`,
      `· 지시: ${instruction.slice(0, 200)}`,
      `· 실행: ${agent.label} · ${seconds}초 · ${WORK_DIR}`,
      '',
      '---',
      detail,
    ].join('\n');

    await sendRoomMessage(room, body);
    await ackMessage(agent, message.id).catch(() => {});
    log(`${result.ok ? '✅' : '❌'} ${agent.korean} #${message.id} ${seconds}s`);
  } catch (err) {
    log(`❌ ${agent.korean} #${message.id} 처리 실패: ${err.message}`);
    await sendRoomMessage(room, [`❌ [@${agent.korean} 오류 보고]`, '', `· 지시: ${instruction.slice(0, 200)}`, `· 원인: ${err.message}`].join('\n')).catch(
      () => {}
    );
  } finally {
    state.busy[agent.key] = false;
    await setMemberStatus(agent, {
      zone: 'lounge',
      status: '휴식중',
      taskNote: '집 PC 대기 중',
    }).catch(() => {});
  }
}

// ─────────────────────────── 폴링 ───────────────────────────

async function poll() {
  if (state.polling || state.stopping) return;
  state.polling = true;
  try {
    const minCursor = Math.min(...AGENTS.map((a) => state.cursors[a.key]));
    const data = await api(`/api/messages?sinceId=${minCursor}&limit=60`);
    const messages = data.messages || [];
    const maxId = messages.reduce((mx, m) => Math.max(mx, m.id), minCursor);

    for (const agent of AGENTS) {
      if (state.busy[agent.key]) continue;

      let cursor = state.cursors[agent.key];
      const mine = messages
        .filter((m) => m.id > cursor)
        .filter((m) => m.kind !== 'report' && m.author !== '로컬 워커')
        .filter((m) => [agent.korean, ...(agent.aliases || [])].some((k) => mentions(m.text, k)))
        .filter((m) => !(m.workerAcks && m.workerAcks[agent.key]))
        .filter((m) => !(m.authorId === agent.memberId))
        .sort((a, b) => a.id - b.id);

      for (const message of mine) {
        if (state.stopping) break;
        if (state.busy[agent.key]) break;
        await handle(agent, message);
        cursor = Math.max(cursor, message.id);
      }

      // 처리할 것이 남아 있지 않다면 커서를 끝까지 이동 (이미 처리·무관 메시지 통과)
      if (!state.busy[agent.key]) cursor = Math.max(cursor, maxId);
      state.cursors[agent.key] = cursor;
    }

    state.lastError = null;
  } catch (err) {
    if (state.lastError !== err.message) {
      log(`⚠ 오피스 통신 실패: ${err.message} (${OFFICE_URL})`);
      state.lastError = err.message;
    }
  } finally {
    state.polling = false;
  }
}

async function bootstrap() {
  if (!OFFICE_TOKEN) {
    log('⚠ OFFICE_TOKEN 이 비어 있습니다. 서버 로그의 자동 발급 토큰이나 Render 환경변수를 지정하세요.');
  }

  const ping = await api('/api/ping');
  log(`오피스 연결됨 — ${OFFICE_URL} (메시지 ${ping.messageCount}건)`);

  if (REPLAY) {
    state.cursors.codex = 0;
    state.cursors.claude = 0;
    log('REPLAY=1 — 밀린 지시도 처리합니다.');
  } else {
    const start = Number(ping.lastMessageId) || 0;
    AGENTS.forEach((a) => {
      state.cursors[a.key] = start;
    });
  }

  for (const agent of AGENTS) {
    await setMemberStatus(agent, { zone: 'lounge', status: '휴식중', taskNote: '집 PC 대기 중' }).catch(() => {});
  }
  log(`대기 중 — ${AGENTS.map((a) => `@${a.korean}`).join(', ')} · ${Math.round(POLL_MS / 1000)}초마다 확인 · 작업 폴더 ${WORK_DIR}`);
}

let timer = null;

async function main() {
  log('지윤 AI 오피스 로컬 워커 시작');
  try {
    await bootstrap();
  } catch (err) {
    log(`❌ 시작 실패: ${err.message}`);
    if (ONCE) process.exit(1);
    log('10초 후 다시 시도합니다…');
    await new Promise((r) => setTimeout(r, 10000));
    try {
      await bootstrap();
    } catch (err2) {
      log(`❌ 재시도 실패: ${err2.message}`);
      process.exit(1);
    }
  }

  await poll();
  if (ONCE) {
    log('--once 모드 — 한 번 확인하고 종료합니다.');
    process.exit(0);
  }

  timer = setInterval(poll, POLL_MS);
}

async function shutdown(signal) {
  if (state.stopping) return;
  state.stopping = true;
  log(`${signal} — 종료합니다.`);
  clearInterval(timer);
  for (const agent of AGENTS) {
    if (state.busy[agent.key]) continue;
    await setMemberStatus(agent, { zone: 'lounge', status: '휴식중', taskNote: '워커 종료됨' }).catch(() => {});
  }
  setTimeout(() => process.exit(0), 300);
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));

main();
