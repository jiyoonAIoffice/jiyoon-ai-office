'use strict';

/* 지윤 AI 오피스 — 프론트엔드 */
(() => {
  // ─────────── 기본 유틸 ───────────
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  const esc = (s) =>
    String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const pad = (n) => String(n).padStart(2, '0');
  const fmtTime = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  };
  const fmtDate = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}월 ${d.getDate()}일`;
  };
  const fmtDay = (iso) => {
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '' : `${d.getMonth() + 1}/${d.getDate()} ${fmtTime(iso)}`;
  };
  const localDateStr = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

  const ROOM_NAMES = { main: '대회의실', youngyoung: '영영 비서실', dev: '개발·작업실' };
  const STATUS_LIST = ['업무중', '회의중', '휴식중', '대기중'];
  const ZONE_LIST = [
    { key: 'ceo', label: '대표실' },
    { key: 'meeting', label: '대회의실' },
    { key: 'work', label: '업무 존' },
    { key: 'lounge', label: '휴식 라운지' },
  ];
  const PRIORITY_LABEL = { low: '낮음', normal: '보통', high: '높음', urgent: '긴급' };
  const STATUS_LABEL = { todo: '할 일', doing: '진행 중', done: '완료' };

  const state = {
    authed: false,
    members: [],
    room: 'main',
    messages: [],
    lastMessageId: 0,
    ping: null,
    zoom: 1,
    pan: { x: 0, y: 0 },
    authorId: localStorage.getItem('office.authorId') || 'jiyun',
    attachments: [],
    tasks: [],
    memoColor: 'amber',
    calDate: new Date(),
    events: [],
    pollTimer: null,
    pollMs: 3000,
    lastMembersSync: 0,
    lastRtt: null,
    route: 'office',
  };

  // ─────────── API ───────────
  async function api(path, opts = {}) {
    const init = { credentials: 'same-origin', method: opts.method || 'GET', headers: {} };
    if (opts.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(opts.body);
    }
    const res = await fetch(path, init);
    if (res.status === 401) {
      showLock();
      throw new Error('로그인이 필요합니다.');
    }
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    if (!res.ok || data.ok === false) {
      throw new Error(data.message || data.error || `요청 실패 (${res.status})`);
    }
    return data;
  }

  // ─────────── 토스트 / 모달 ───────────
  let toastTimer = null;
  function toast(message, bad = false) {
    const el = $('#toast');
    el.textContent = message;
    el.classList.toggle('bad', Boolean(bad));
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      el.hidden = true;
    }, 2600);
  }

  function openModal(html, wide = false) {
    const card = $('#modal-card');
    card.innerHTML = html;
    card.classList.toggle('wide', wide);
    $('#modal').hidden = false;
  }
  function closeModal() {
    $('#modal').hidden = true;
    $('#modal-card').innerHTML = '';
  }
  const modalIsOpen = () => !$('#modal').hidden;

  // ─────────── 잠금 / 로그인 ───────────
  const pin = { value: '', busy: false };

  function renderPinDots() {
    $$('#pin-dots i').forEach((dot, i) => dot.classList.toggle('on', i < pin.value.length));
  }

  function showLock(message) {
    state.authed = false;
    $('#app').hidden = true;
    $('#lock-screen').hidden = false;
    pin.value = '';
    renderPinDots();
    $('#pin-error').textContent = message || '';
    stopPolling();
  }

  function hideLock() {
    $('#lock-screen').hidden = true;
    $('#app').hidden = false;
    $('#pin-error').textContent = '';
  }

  async function submitPin() {
    if (pin.busy || pin.value.length !== 4) return;
    pin.busy = true;
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin: pin.value }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(data.message || 'PIN이 맞지 않습니다.');
      }
      hideLock();
      await enterApp();
      if (data.pinIsDefault) toast('기본 PIN(0000)으로 로그인했습니다. PIN 변경을 권장합니다.');
    } catch (err) {
      pin.value = '';
      renderPinDots();
      $('#pin-error').textContent = err.message || '로그인에 실패했습니다.';
      const card = $('.lock-card');
      card.classList.remove('shake');
      void card.offsetWidth;
      card.classList.add('shake');
    } finally {
      pin.busy = false;
    }
  }

  function bindPinPad() {
    $('#pin-pad').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-key]');
      if (!btn) return;
      const key = btn.dataset.key;
      if (key === 'back') {
        pin.value = pin.value.slice(0, -1);
      } else if (key === 'clear') {
        pin.value = '';
      } else if (/^\d$/.test(key) && pin.value.length < 4) {
        pin.value += key;
      }
      renderPinDots();
      if (pin.value.length === 4) setTimeout(submitPin, 90);
    });

    document.addEventListener('keydown', (e) => {
      if ($('#lock-screen').hidden) return;
      if (modalIsOpen()) {
        if (e.key === 'Escape') closeModal();
        return;
      }
      if (/^\d$/.test(e.key) && pin.value.length < 4) {
        pin.value += e.key;
        renderPinDots();
        if (pin.value.length === 4) setTimeout(submitPin, 90);
      } else if (e.key === 'Backspace') {
        pin.value = pin.value.slice(0, -1);
        renderPinDots();
      } else if (e.key === 'Enter' && pin.value.length === 4) {
        submitPin();
      }
    });
  }

  // ─────────── 앱 진입 ───────────
  async function enterApp() {
    state.authed = true;
    hideLock();
    await loadMembers();
    renderAuthorSelect();
    startPolling();
    navigate();
  }

  async function loadMembers() {
    try {
      const data = await api('/api/members');
      state.members = data.members || [];
    } catch (_) {
      /* 로그인 화면 유지 */
    }
  }

  const memberById = (id) => state.members.find((m) => m.id === id) || null;
  const memberByName = (name) => state.members.find((m) => m.name === name || m.name.startsWith(String(name || ''))) || null;
  const memberEmoji = (m) => (m && m.emoji) || '🙂';
  const memberColor = (m, fallback) => (m && m.color) || fallback || '#e6b071';
  const shortName = (name) => String(name || '').split('(')[0].trim();

  function renderAuthorSelect() {
    const sel = $('#chat-author');
    if (!sel) return;
    sel.innerHTML = state.members
      .map((m) => `<option value="${esc(m.id)}">${esc(m.name)}</option>`)
      .join('');
    if (!state.members.some((m) => m.id === state.authorId)) state.authorId = state.members[0] ? state.members[0].id : 'jiyun';
    sel.value = state.authorId;
  }

  // ─────────── 라우터 ───────────
  const TITLES = {
    office: '오피스',
    rooms: '회의실',
    tasks: '작업 보드',
    dashboard: '대시보드',
    calendar: '캘린더',
    memos: '메모',
  };

  function parseHash() {
    const raw = (location.hash || '#/office').replace(/^#\/?/, '');
    const [view, param] = raw.split('/');
    return { view: TITLES[view] ? view : 'office', param: param || '' };
  }

  async function navigate() {
    if (!state.authed) return;
    const { view, param } = parseHash();
    state.route = view;

    $$('.view').forEach((v) => {
      v.hidden = v.id !== `view-${view}`;
    });
    $$('#nav a').forEach((a) => {
      a.classList.toggle('active', a.dataset.route === view);
    });
    $('#page-title').textContent = view === 'rooms' ? `회의실 · ${ROOM_NAMES[state.room] || ''}` : TITLES[view];
    closeSidebar();

    if (view === 'office') {
      renderOffice();
    } else if (view === 'rooms') {
      const room = ['main', 'youngyoung', 'dev'].includes(param) ? param : state.room;
      await openRoom(room);
    } else if (view === 'tasks') {
      await loadTasks();
    } else if (view === 'dashboard') {
      await loadDashboard();
    } else if (view === 'calendar') {
      await loadEvents();
      renderCalendar();
    } else if (view === 'memos') {
      await loadMemos();
    }
  }

  function goTo(hash) {
    if (location.hash === hash) navigate();
    else location.hash = hash;
  }

  // ─────────── 오피스 ───────────
  const ZONE_DEFS = [
    { key: 'ceo', label: '대표실', x: 37.5, y: 11.5, w: 22, h: 33 },
    { key: 'meeting', label: '대회의실', x: 12.8, y: 40, w: 26.2, h: 31 },
    { key: 'work', label: '업무 존', x: 38.6, y: 51.5, w: 24.4, h: 28.5 },
    { key: 'lounge', label: '휴식 라운지', x: 63, y: 29.5, w: 21.5, h: 34 },
  ];
  const ZONE_ANCHOR = {
    ceo: { x: 48.5, y: 29 },
    meeting: { x: 26, y: 56 },
    work: { x: 47, y: 64 },
    lounge: { x: 73.5, y: 47.5 },
  };
  const SPREAD = [
    [0, 0],
    [-7.5, 3],
    [7.5, 3],
    [-4, -7],
    [4, -7],
    [0, 7.5],
    [-10, -4],
    [10, -4],
  ];

  function renderOffice() {
    const zoneLayer = $('#zone-layer');
    const counts = {};
    state.members.forEach((m) => {
      counts[m.zone] = (counts[m.zone] || 0) + 1;
    });

    zoneLayer.innerHTML = ZONE_DEFS.map((z) => {
      const n = counts[z.key] || 0;
      return `<div class="zone" data-zone="${z.key}" style="left:${z.x}%;top:${z.y}%;width:${z.w}%;height:${z.h}%;" role="button" tabindex="0" aria-label="${esc(z.label)} 구역">
        <span class="zone-label">${esc(z.label)}</span>
        ${n ? `<span class="zone-count">${n}명</span>` : ''}
      </div>`;
    }).join('');

    const byZone = {};
    state.members.forEach((m) => {
      byZone[m.zone] = byZone[m.zone] || [];
      byZone[m.zone].push(m);
    });

    const avatars = [];
    Object.entries(byZone).forEach(([zone, list]) => {
      const anchor = ZONE_ANCHOR[zone] || ZONE_ANCHOR.work;
      list.forEach((m, i) => {
        const off = SPREAD[i % SPREAD.length];
        const x = anchor.x + off[0];
        const y = anchor.y + off[1];
        avatars.push(`<button type="button" class="avatar" data-member="${esc(m.id)}" data-status="${esc(m.status)}"
            style="left:${x}%;top:${y}%;--mc:${esc(m.color || '#e6b071')}"
            title="${esc(m.name)} · ${esc(m.status)}">
            <span class="avatar-body">${esc(memberEmoji(m))}<span class="avatar-badge">${esc(m.status)}</span></span>
            <span class="avatar-name">${esc(shortName(m.name))}</span>
          </button>`);
      });
    });

    $('#avatar-layer').innerHTML = avatars.join('');

    const legend = $('#office-legend');
    legend.innerHTML =
      state.members
        .map(
          (m) => `<span><i class="legend-dot" style="background:${esc(m.color || '#e6b071')}"></i>
            <b>${esc(shortName(m.name))}</b> ${esc(m.status)}${m.taskNote ? ` · ${esc(m.taskNote)}` : ''}</span>`
        )
        .join('') +
      `<span style="margin-left:auto">아바타를 누르면 위치·상태를 바꿀 수 있어요.</span>`;

    applyZoom();
  }

  function applyZoom() {
    const stage = $('#office-stage');
    if (!stage) return;
    stage.style.transform = `translate(${state.pan.x}%, ${state.pan.y}%) scale(${state.zoom})`;
  }

  function clampPan() {
    const limit = Math.max(0, (state.zoom - 1) * 46);
    state.pan.x = Math.max(-limit, Math.min(limit, state.pan.x));
    state.pan.y = Math.max(-limit * 0.7, Math.min(limit * 0.7, state.pan.y));
  }

  function bindOffice() {
    $('#zoom-in').addEventListener('click', () => {
      state.zoom = Math.min(2.4, Number((state.zoom + 0.25).toFixed(2)));
      clampPan();
      applyZoom();
    });
    $('#zoom-out').addEventListener('click', () => {
      state.zoom = Math.max(1, Number((state.zoom - 0.25).toFixed(2)));
      if (state.zoom === 1) state.pan = { x: 0, y: 0 };
      clampPan();
      applyZoom();
    });
    $('#zoom-reset').addEventListener('click', () => {
      state.zoom = 1;
      state.pan = { x: 0, y: 0 };
      applyZoom();
    });

    $('#avatar-layer').addEventListener('click', (e) => {
      const btn = e.target.closest('.avatar');
      if (!btn) return;
      openMemberModal(btn.dataset.member);
    });

    $('#zone-layer').addEventListener('click', (e) => {
      const zone = e.target.closest('.zone');
      if (!zone) return;
      const list = state.members.filter((m) => m.zone === zone.dataset.zone);
      const def = ZONE_DEFS.find((z) => z.key === zone.dataset.zone);
      openModal(`
        <div class="modal-head">
          <h3>${esc(def ? def.label : zone.dataset.zone)}</h3>
          <button type="button" class="modal-close" data-close>✕</button>
        </div>
        <div class="mini-list">
          ${list.length
            ? list
                .map(
                  (m) => `<div class="member-row">
                    <span class="member-ava" style="--mc:${esc(m.color || '#e6b071')}">${esc(memberEmoji(m))}</span>
                    <div class="member-info"><strong>${esc(m.name)}</strong><small>${esc(m.taskNote || m.role)}</small></div>
                    <span class="status-pill" data-s="${esc(m.status)}">${esc(m.status)}</span>
                  </div>`
                )
                .join('')
            : '<p class="modal-note">지금 이 구역에 있는 멤버가 없습니다.</p>'}
        </div>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" data-close>닫기</button>
        </div>`);
    });

    // 확대 상태에서 드래그로 이동
    const stage = $('#office-stage');
    let dragging = null;
    stage.addEventListener('pointerdown', (e) => {
      if (state.zoom <= 1) return;
      dragging = { x: e.clientX, y: e.clientY, panX: state.pan.x, panY: state.pan.y };
      stage.setPointerCapture(e.pointerId);
      stage.style.cursor = 'grabbing';
    });
    stage.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const rect = stage.getBoundingClientRect();
      const dx = ((e.clientX - dragging.x) / rect.width) * 100;
      const dy = ((e.clientY - dragging.y) / rect.height) * 100;
      state.pan.x = dragging.panX + dx;
      state.pan.y = dragging.panY + dy;
      clampPan();
      applyZoom();
    });
    stage.addEventListener('pointerup', () => {
      dragging = null;
      stage.style.cursor = '';
    });
  }

  function openMemberModal(memberId) {
    const m = memberById(memberId);
    if (!m) return;
    openModal(`
      <div class="modal-head">
        <h3>${esc(m.name)}</h3>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <p class="modal-note">${esc(m.role)} · 최근 변경 ${esc(fmtDay(m.updatedAt || new Date().toISOString()))}</p>
      <form id="member-form">
        <div class="field-row">
          <div class="field">
            <label>구역</label>
            <select name="zone">
              ${ZONE_LIST.map((z) => `<option value="${z.key}" ${z.key === m.zone ? 'selected' : ''}>${z.label}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>상태</label>
            <select name="status">
              ${STATUS_LIST.map((s) => `<option value="${s}" ${s === m.status ? 'selected' : ''}>${s}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field">
          <label>현재 작업</label>
          <input name="taskNote" maxlength="300" value="${esc(m.taskNote || '')}" placeholder="예: Render 배포 확인" />
        </div>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" data-close>닫기</button>
          <button type="submit" class="primary-btn">저장</button>
        </div>
      </form>`);

    $('#member-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const data = await api(`/api/members/${encodeURIComponent(m.id)}`, {
          method: 'PATCH',
          body: {
            zone: fd.get('zone'),
            status: fd.get('status'),
            taskNote: fd.get('taskNote'),
          },
        });
        const idx = state.members.findIndex((x) => x.id === m.id);
        if (idx >= 0) state.members[idx] = data.member;
        closeModal();
        renderOffice();
        toast('멤버 상태를 저장했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // ─────────── 회의실 ───────────
  function bindRooms() {
    $('#room-tabs').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-room]');
      if (!btn) return;
      goTo(`#/rooms/${btn.dataset.room}`);
    });

    $('#mention-chips').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-mention]');
      if (!btn) return;
      const input = $('#chat-input');
      const mention = `${btn.dataset.mention} `;
      const start = input.selectionStart || input.value.length;
      const end = input.selectionEnd || input.value.length;
      input.value = input.value.slice(0, start) + mention + input.value.slice(end);
      input.focus();
      input.selectionStart = input.selectionEnd = start + mention.length;
      autoGrow();
    });

    $('#chat-author').addEventListener('change', (e) => {
      state.authorId = e.target.value;
      localStorage.setItem('office.authorId', state.authorId);
    });

    const input = $('#chat-input');
    input.addEventListener('input', autoGrow);
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendMessage();
      }
    });
    input.addEventListener('paste', handlePaste);
    $('#chat-send').addEventListener('click', sendMessage);

    $('#attach-strip').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-remove]');
      if (!btn) return;
      state.attachments.splice(Number(btn.dataset.remove), 1);
      renderAttachStrip();
    });

    $('#chat-list').addEventListener('click', (e) => {
      const img = e.target.closest('img[data-full]');
      if (!img) return;
      openModal(`<div class="modal-head"><h3>첨부 이미지</h3><button type="button" class="modal-close" data-close>✕</button></div>
        <img src="${esc(img.dataset.full)}" alt="첨부 이미지" style="width:100%;border-radius:12px" />`, true);
    });
  }

  function autoGrow() {
    const input = $('#chat-input');
    input.style.height = 'auto';
    input.style.height = `${Math.min(input.scrollHeight, 170)}px`;
  }

  function handlePaste(e) {
    const items = (e.clipboardData && e.clipboardData.items) || [];
    const images = [];
    for (const item of items) {
      if (item.type && item.type.startsWith('image/')) {
        const file = item.getAsFile();
        if (file) images.push(file);
      }
    }
    if (!images.length) return;
    e.preventDefault();
    images.slice(0, 4).forEach((file) => {
      const reader = new FileReader();
      reader.onload = () => {
        if (typeof reader.result !== 'string') return;
        if (state.attachments.length >= 6) {
          toast('이미지는 한 번에 6장까지 첨부됩니다.', true);
          return;
        }
        state.attachments.push({ name: file.name || 'pasted-image.png', dataUrl: reader.result });
        renderAttachStrip();
      };
      reader.readAsDataURL(file);
    });
  }

  function renderAttachStrip() {
    const strip = $('#attach-strip');
    if (!state.attachments.length) {
      strip.hidden = true;
      strip.innerHTML = '';
      return;
    }
    strip.hidden = false;
    strip.innerHTML = state.attachments
      .map(
        (a, i) => `<div class="attach-chip">
          <img src="${esc(a.dataUrl)}" alt="${esc(a.name)}" />
          <button type="button" data-remove="${i}" aria-label="첨부 삭제">✕</button>
        </div>`
      )
      .join('');
  }

  async function openRoom(room) {
    state.room = room;
    $('#page-title').textContent = `회의실 · ${ROOM_NAMES[room] || ''}`;
    $$('#room-tabs button').forEach((b) => b.classList.toggle('active', b.dataset.room === room));
    $('#chat-list').innerHTML = '<p class="chat-empty">불러오는 중…</p>';
    try {
      const data = await api(`/api/messages?room=${encodeURIComponent(room)}&limit=120`);
      state.messages = data.messages || [];
      state.lastMessageId = state.messages.reduce((mx, m) => Math.max(mx, m.id), 0);
      renderMessages();
    } catch (err) {
      $('#chat-list').innerHTML = `<p class="chat-empty">${esc(err.message)}</p>`;
    }
  }

  function messageClass(m) {
    const text = String(m.text || '');
    if (text.startsWith('✅')) return 'report';
    if (text.startsWith('❌')) return 'error';
    return '';
  }

  function renderText(text) {
    let html = esc(text);
    html = html.replace(/(https?:\/\/[^\s<]+)/g, (url) => `<a href="${url}" target="_blank" rel="noopener noreferrer">${url}</a>`);
    html = html.replace(/@(영영|피클|제미나이|그록|뮤즈|코덱스|클로드|지윤|all)(?![가-힣A-Za-z0-9_])/g, (m) => `<span class="mention">${m}</span>`);
    return html;
  }

  function renderMessage(m) {
    const M = memberById(m.authorId) || memberByName(m.author);
    const color = memberColor(M);
    const emoji = M ? memberEmoji(M) : '🙂';
    const cls = messageClass(m);
    const isMe = (M && M.id === 'jiyun') || m.authorId === 'jiyun';
    const attachments = (m.attachments || [])
      .filter((a) => a && a.url)
      .map((a) => `<img src="${esc(a.url)}" data-full="${esc(a.url)}" alt="${esc(a.name || '첨부')}" loading="lazy" />`)
      .join('');

    return `<article class="msg ${cls} ${isMe ? 'me' : ''}" data-id="${m.id}">
      <div class="msg-avatar" style="--mc:${esc(color)}">${esc(emoji)}</div>
      <div class="msg-main">
        <div class="msg-head">
          <span class="msg-author" style="--mc:${esc(color)}">${esc(m.author || '알 수 없음')}</span>
          <span class="msg-time">${esc(fmtTime(m.createdAt))}</span>
        </div>
        <div class="msg-body">
          ${cls === 'report' ? '<span class="msg-report-tag">완료 보고</span>' : ''}
          ${cls === 'error' ? '<span class="msg-report-tag">오류 보고</span>' : ''}
          ${m.text ? renderText(m.text) : ''}
        </div>
        ${attachments ? `<div class="msg-attachments">${attachments}</div>` : ''}
      </div>
    </article>`;
  }

  function renderMessages() {
    const list = $('#chat-list');
    if (!state.messages.length) {
      list.innerHTML = `<p class="chat-empty">아직 대화가 없습니다.<br/>@영영 · @제미나이 · @그록 · @코덱스 · @클로드 로 첫 지시를 남겨 보세요.</p>`;
      return;
    }
    list.innerHTML = state.messages.map(renderMessage).join('');
    scrollChat(true);
  }

  function appendMessages(extra) {
    if (!extra.length) return;
    const list = $('#chat-list');
    if (list.querySelector('.chat-empty')) list.innerHTML = '';
    const nearBottom = isNearBottom();
    list.insertAdjacentHTML('beforeend', extra.map(renderMessage).join(''));
    state.messages = state.messages.concat(extra);
    state.lastMessageId = Math.max(state.lastMessageId, ...extra.map((m) => m.id));
    if (nearBottom) scrollChat();
  }

  function scrollChat(instant = false) {
    const box = $('#chat-scroll');
    if (!box) return;
    box.style.scrollBehavior = instant ? 'auto' : 'smooth';
    box.scrollTop = box.scrollHeight;
  }

  function isNearBottom() {
    const box = $('#chat-scroll');
    if (!box) return true;
    return box.scrollHeight - box.scrollTop - box.clientHeight < 140;
  }

  async function sendMessage() {
    const input = $('#chat-input');
    const text = input.value.trim();
    if (!text && !state.attachments.length) return;
    const btn = $('#chat-send');
    btn.disabled = true;
    try {
      const author = memberById(state.authorId);
      const data = await api('/api/messages', {
        method: 'POST',
        body: {
          room: state.room,
          text,
          authorId: author ? author.id : undefined,
          author: author ? author.name : '김지윤 대표님',
          attachments: state.attachments.map((a) => ({ name: a.name, dataUrl: a.dataUrl })),
        },
      });
      input.value = '';
      state.attachments = [];
      renderAttachStrip();
      autoGrow();
      appendMessages([data.message]);
      scrollChat();
      pollNow();
    } catch (err) {
      toast(err.message, true);
    } finally {
      btn.disabled = false;
    }
  }

  // ─────────── 작업 ───────────
  async function loadTasks() {
    const data = await api('/api/tasks');
    state.tasks = data.tasks || [];
    renderBoard();
  }

  function taskCard(t) {
    const overdue = t.due && t.due < localDateStr() && t.status !== 'done';
    const dueLabel = t.due ? (t.due === localDateStr() ? '오늘' : t.due.slice(5).replace('-', '/')) : '';
    return `<div class="task-card ${t.status === 'done' ? 'done' : ''}" draggable="true" data-id="${t.id}">
      <div class="task-top">
        <i class="task-prio" data-p="${esc(t.priority || 'normal')}" title="${esc(PRIORITY_LABEL[t.priority] || '보통')}"></i>
        <div class="task-title">${esc(t.title)}</div>
      </div>
      ${t.note ? `<p class="task-note">${esc(t.note)}</p>` : ''}
      <div class="task-meta">
        ${t.assignee ? `<span class="chip assignee">${esc(shortName(t.assignee))}</span>` : ''}
        ${t.due ? `<span class="chip due ${overdue ? 'overdue' : ''}">${esc(dueLabel)}</span>` : ''}
        ${t.priority && t.priority !== 'normal' ? `<span class="chip">${esc(PRIORITY_LABEL[t.priority])}</span>` : ''}
        <div class="task-actions">
          ${t.status !== 'todo' ? `<button type="button" data-act="prev" title="이전 단계">←</button>` : ''}
          ${t.status !== 'done' ? `<button type="button" data-act="next" title="다음 단계">→</button>` : ''}
          <button type="button" data-act="edit" title="수정">✎</button>
          <button type="button" data-act="del" class="del" title="삭제">✕</button>
        </div>
      </div>
    </div>`;
  }

  function renderBoard() {
    ['todo', 'doing', 'done'].forEach((status) => {
      const list = $(`#list-${status}`);
      const items = state.tasks.filter((t) => t.status === status);
      $('#count-' + status).textContent = String(items.length);
      list.innerHTML = items.length
        ? items.map(taskCard).join('')
        : '<p class="empty-hint">비어 있어요</p>';
      list.dataset.status = status;
    });
  }

  function bindTasks() {
    $('#btn-add-task').addEventListener('click', () => openTaskModal());

    $('#board').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const card = btn.closest('.task-card');
      const id = Number(card.dataset.id);
      const task = state.tasks.find((t) => t.id === id);
      if (!task) return;
      const act = btn.dataset.act;
      try {
        if (act === 'del') {
          if (!confirm(`'${task.title}' 작업을 삭제할까요?`)) return;
          await api(`/api/tasks/${id}`, { method: 'DELETE' });
          state.tasks = state.tasks.filter((t) => t.id !== id);
          renderBoard();
          toast('작업을 삭제했습니다.');
        } else if (act === 'edit') {
          openTaskModal(task);
        } else {
          const order = ['todo', 'doing', 'done'];
          const idx = order.indexOf(task.status);
          const nextStatus = order[Math.min(order.length - 1, Math.max(0, idx + (act === 'next' ? 1 : -1)))];
          const data = await api(`/api/tasks/${id}`, { method: 'PATCH', body: { status: nextStatus } });
          Object.assign(task, data.task);
          renderBoard();
        }
      } catch (err) {
        toast(err.message, true);
      }
    });

    // 드래그 앤 드롭
    let dragId = null;
    $('#board').addEventListener('dragstart', (e) => {
      const card = e.target.closest('.task-card');
      if (!card) return;
      dragId = Number(card.dataset.id);
      card.classList.add('dragging');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', String(dragId));
    });
    $('#board').addEventListener('dragend', (e) => {
      const card = e.target.closest('.task-card');
      if (card) card.classList.remove('dragging');
      $$('.board-list').forEach((l) => l.classList.remove('drag-over'));
    });
    $('#board').addEventListener('dragover', (e) => {
      const list = e.target.closest('.board-list');
      if (!list || dragId == null) return;
      e.preventDefault();
      list.classList.add('drag-over');
    });
    $('#board').addEventListener('dragleave', (e) => {
      const list = e.target.closest('.board-list');
      if (list) list.classList.remove('drag-over');
    });
    $('#board').addEventListener('drop', async (e) => {
      const list = e.target.closest('.board-list');
      if (!list || dragId == null) return;
      e.preventDefault();
      list.classList.remove('drag-over');
      const status = list.dataset.status;
      const task = state.tasks.find((t) => t.id === dragId);
      dragId = null;
      if (!task || task.status === status) return;
      try {
        const data = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body: { status } });
        Object.assign(task, data.task);
        renderBoard();
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function openTaskModal(task) {
    const editing = Boolean(task);
    const t = task || { title: '', note: '', status: 'todo', assignee: '', priority: 'normal', due: '' };
    openModal(`
      <div class="modal-head">
        <h3>${editing ? '작업 수정' : '새 작업'}</h3>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <form id="task-form">
        <div class="field">
          <label>제목</label>
          <input name="title" required maxlength="200" value="${esc(t.title)}" placeholder="예: Render 배포 확인" />
        </div>
        <div class="field">
          <label>메모</label>
          <textarea name="note" maxlength="2000" placeholder="세부 내용 (선택)">${esc(t.note)}</textarea>
        </div>
        <div class="field-row">
          <div class="field">
            <label>담당</label>
            <select name="assignee">
              <option value="">지정 안 함</option>
              ${state.members.map((m) => `<option value="${esc(m.name)}" ${t.assignee === m.name ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}
            </select>
          </div>
          <div class="field">
            <label>우선순위</label>
            <select name="priority">
              ${Object.entries(PRIORITY_LABEL).map(([k, v]) => `<option value="${k}" ${t.priority === k ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="field-row">
          <div class="field">
            <label>마감일</label>
            <input type="date" name="due" value="${esc(t.due || '')}" />
          </div>
          <div class="field">
            <label>상태</label>
            <select name="status">
              ${Object.entries(STATUS_LABEL).map(([k, v]) => `<option value="${k}" ${t.status === k ? 'selected' : ''}>${v}</option>`).join('')}
            </select>
          </div>
        </div>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" data-close>취소</button>
          <button type="submit" class="primary-btn">${editing ? '저장' : '추가'}</button>
        </div>
      </form>`);

    $('#task-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const body = {
        title: fd.get('title'),
        note: fd.get('note'),
        assignee: fd.get('assignee'),
        priority: fd.get('priority'),
        due: fd.get('due') || null,
        status: fd.get('status'),
      };
      try {
        if (editing) {
          const data = await api(`/api/tasks/${task.id}`, { method: 'PATCH', body });
          Object.assign(task, data.task);
        } else {
          const data = await api('/api/tasks', { method: 'POST', body });
          state.tasks.push(data.task);
        }
        closeModal();
        renderBoard();
        toast(editing ? '작업을 저장했습니다.' : '작업을 추가했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // ─────────── 대시보드 ───────────
  async function loadDashboard() {
    const t0 = performance.now();
    const [data] = await Promise.all([api('/api/state')]);
    state.lastRtt = Math.round(performance.now() - t0);

    const members = data.members || [];
    const tasks = data.tasks || [];
    const memos = data.memos || [];
    const events = data.events || [];
    const msgs = data.recentMessages || [];
    const today = localDateStr();
    const todo = tasks.filter((t) => t.status === 'todo').length;
    const doing = tasks.filter((t) => t.status === 'doing').length;
    const done = tasks.filter((t) => t.status === 'done').length;
    const total = tasks.length || 1;
    const todayEvents = events.filter((e) => e.date === today);
    const upcoming = events
      .filter((e) => e.date >= today)
      .sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`))
      .slice(0, 5);

    const card = (colClass, title, body) => `<section class="card ${colClass}"><h4>${title}</h4>${body}</section>`;

    const stats = [
      ['진행 중 작업', doing, `${todo}개 대기`],
      ['완료한 작업', done, `전체 ${tasks.length}개`],
      ['오늘 일정', todayEvents.length, today.replace(/-/g, '.')],
      ['메시지', data.counters.messageCount, '최근 대화 기준'],
    ]
      .map(([label, value, sub]) => card('stat-card', esc(label), `<div class="big">${value}</div><div class="sub">${esc(sub)}</div>`))
      .join('');

    const memberRows = members
      .map(
        (m) => `<div class="member-row">
          <span class="member-ava" style="--mc:${esc(m.color || '#e6b071')}">${esc(memberEmoji(m))}</span>
          <div class="member-info"><strong>${esc(m.name)}</strong><small>${esc(m.taskNote || m.role)}</small></div>
          <span class="status-pill" data-s="${esc(m.status)}">${esc(m.status)}</span>
        </div>`
      )
      .join('');

    const serverCard = card(
      'dash-server',
      '서버 상태',
      `<div class="kv"><span>응답</span><b>${state.lastRtt} ms</b></div>
       <div class="kv"><span>가동 시간</span><b>${Math.floor((data.uptimeSec || 0) / 60)}분</b></div>
       <div class="kv"><span>메시지</span><b>${data.counters.messageCount}건</b></div>
       <div class="kv"><span>작업 / 메모 / 일정</span><b>${tasks.length} / ${memos.length} / ${events.length}</b></div>
       <div class="kv"><span>마지막 피클 확인</span><b>${esc(fmtDay(data.meta.lastPickleCheckedAt || new Date().toISOString()))}</b></div>
       ${data.counters.messageCount === 0 ? '<div class="warn-box">DB가 비어 있습니다. Render 무료 플랜은 재시작 시 데이터가 초기화될 수 있으니 <b>백업</b>을 받아 두세요.</div>' : ''}
       <div style="display:flex;gap:8px;flex-wrap:wrap">
         <button type="button" class="mini-btn primary" id="btn-backup">백업 받기</button>
         <button type="button" class="mini-btn" id="btn-restore">백업 복구</button>
       </div>`
    );

    const progressCard = card(
      'dash-progress',
      '작업 진행률',
      `<div class="big">${Math.round((done / total) * 100)}%</div>
       <div class="progress-track"><div class="progress-fill" style="width:${Math.round((done / total) * 100)}%"></div></div>
       <div class="progress-legend"><span>할 일 <b>${todo}</b></span><span>진행 중 <b>${doing}</b></span><span>완료 <b>${done}</b></span></div>`
    );

    const upcomingCard = card(
      'dash-upcoming',
      '다가오는 일정',
      upcoming.length
        ? `<div class="mini-list">${upcoming
            .map(
              (e) => `<div class="mini-item"><time>${esc(e.date.slice(5).replace('-', '/'))}${e.time ? ` ${esc(e.time)}` : ''}</time><span>${esc(e.title)}</span></div>`
            )
            .join('')}</div>`
        : '<p class="modal-note" style="margin:10px 0 0">예정된 일정이 없습니다.</p>'
    );

    const chatCard = card(
      'dash-chat',
      '최근 대화',
      msgs.length
        ? `<div class="mini-list">${msgs
            .map(
              (m) => `<div class="mini-item"><time>${esc(fmtDay(m.createdAt))}</time><span><b class="who">${esc(shortName(m.author))}</b> ${esc(String(m.text || '').slice(0, 46))}</span></div>`
            )
            .join('')}</div>`
        : '<p class="modal-note" style="margin:10px 0 0">아직 대화가 없습니다.</p>'
    );

    const memoCard = card(
      'dash-memos',
      '최근 메모',
      memos.length
        ? `<div class="mini-list">${memos
            .slice(0, 4)
            .map((m) => `<div class="mini-item"><time>${esc(fmtDate(m.createdAt))}</time><span>${esc(String(m.text || '').slice(0, 46))}</span></div>`)
            .join('')}</div>`
        : '<p class="modal-note" style="margin:10px 0 0">메모가 없습니다.</p>'
    );

    const membersCard = card('dash-members', '멤버 현황', `<div class="mini-list" style="margin-top:6px">${memberRows}</div>`);

    $('#dash-grid').innerHTML = stats + membersCard + serverCard + progressCard + upcomingCard + chatCard + memoCard;

    $('#btn-backup')?.addEventListener('click', downloadBackup);
    $('#btn-restore')?.addEventListener('click', restoreBackupFlow);
  }

  async function downloadBackup() {
    try {
      toast('백업을 준비하고 있습니다…');
      const res = await fetch('/api/backup', { credentials: 'same-origin' });
      if (res.status === 401) return showLock();
      if (!res.ok) throw new Error('백업을 받지 못했습니다.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      const stamp = new Date().toISOString().slice(0, 10);
      a.href = url;
      a.download = `ai-office-backup-${stamp}.json`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      toast('백업 파일을 저장했습니다.');
    } catch (err) {
      toast(err.message, true);
    }
  }

  async function restoreBackupFlow() {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'application/json,.json';
    input.addEventListener('change', async () => {
      const file = input.files && input.files[0];
      if (!file) return;
      if (!confirm('이 백업으로 현재 데이터를 덮어쓸까요? 되돌릴 수 없습니다.')) return;
      try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const data = await api('/api/backup', { method: 'POST', body: parsed });
        toast(`복구 완료 — 메시지 ${data.counts.messages}건, 이미지 ${data.counts.uploads}개`);
        await loadMembers();
        navigate();
      } catch (err) {
        toast(`복구 실패: ${err.message}`, true);
      }
    });
    input.click();
  }

  // ─────────── 캘린더 ───────────
  async function loadEvents() {
    const data = await api('/api/events');
    state.events = data.events || [];
  }

  function renderCalendar() {
    const base = state.calDate;
    const year = base.getFullYear();
    const month = base.getMonth();
    $('#cal-month').textContent = `${year}년 ${month + 1}월`;

    const first = new Date(year, month, 1);
    const start = new Date(first);
    start.setDate(1 - first.getDay());
    const today = localDateStr();

    const dows = ['일', '월', '화', '수', '목', '금', '토'];
    let html = dows.map((d, i) => `<div class="cal-dow ${i === 0 ? 'sun' : i === 6 ? 'sat' : ''}">${d}</div>`).join('');

    for (let i = 0; i < 42; i += 1) {
      const d = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i);
      const ds = localDateStr(d);
      const inMonth = d.getMonth() === month;
      const dayEvents = state.events.filter((e) => e.date === ds);
      const dow = d.getDay();
      html += `<button type="button" class="cal-cell ${inMonth ? '' : 'out'} ${ds === today ? 'today' : ''} ${dow === 0 ? 'sun' : dow === 6 ? 'sat' : ''}" data-date="${ds}">
        <span class="cal-day">${d.getDate()}</span>
        ${dayEvents
          .slice(0, 3)
          .map((e) => `<span class="cal-ev" data-c="${esc(e.color || 'amber')}">${esc(e.time ? `${e.time} ` : '')}${esc(e.title)}</span>`)
          .join('')}
        ${dayEvents.length > 3 ? `<span class="cal-more">+${dayEvents.length - 3}</span>` : ''}
      </button>`;
    }
    $('#cal-grid').innerHTML = html;

    const todayStr = localDateStr();
    const upcoming = state.events
      .filter((e) => e.date >= todayStr)
      .sort((a, b) => `${a.date}${a.time || ''}`.localeCompare(`${b.date}${b.time || ''}`))
      .slice(0, 8);

    $('#cal-upcoming').innerHTML = `<h4>다가오는 일정</h4>${
      upcoming.length
        ? upcoming
            .map(
              (e) => `<div class="ev-row" data-id="${e.id}">
                <span class="when">${esc(e.date.slice(5).replace('-', '/'))}${e.time ? ` ${esc(e.time)}` : ''}</span>
                <span class="title">${esc(e.title)}</span>
                <button type="button" class="del" data-del="${e.id}" aria-label="삭제">✕</button>
              </div>`
            )
            .join('')
        : '<p class="modal-note">예정된 일정이 없습니다.</p>'
    }`;
  }

  function bindCalendar() {
    $('#cal-prev').addEventListener('click', () => {
      state.calDate = new Date(state.calDate.getFullYear(), state.calDate.getMonth() - 1, 1);
      renderCalendar();
    });
    $('#cal-next').addEventListener('click', () => {
      state.calDate = new Date(state.calDate.getFullYear(), state.calDate.getMonth() + 1, 1);
      renderCalendar();
    });
    $('#cal-today').addEventListener('click', () => {
      state.calDate = new Date();
      renderCalendar();
    });
    $('#btn-add-event').addEventListener('click', () => openEventModal(localDateStr()));

    $('#cal-grid').addEventListener('click', (e) => {
      const cell = e.target.closest('.cal-cell');
      if (!cell) return;
      openEventModal(cell.dataset.date);
    });

    $('#cal-upcoming').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-del]');
      if (!btn) return;
      const id = Number(btn.dataset.del);
      try {
        await api(`/api/events/${id}`, { method: 'DELETE' });
        state.events = state.events.filter((x) => x.id !== id);
        renderCalendar();
        toast('일정을 삭제했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  function openEventModal(date) {
    const dayEvents = state.events.filter((e) => e.date === date);
    openModal(`
      <div class="modal-head">
        <h3>${esc(date.replace(/-/g, '. '))} 일정</h3>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      ${dayEvents.length
        ? `<div class="mini-list" style="margin:0 0 14px">${dayEvents
            .map(
              (e) => `<div class="mini-item"><time>${esc(e.time || '종일')}</time><span>${esc(e.title)}</span>
                <button type="button" class="del" data-del="${e.id}" style="margin-left:auto;background:none;border:0;color:var(--muted)">✕</button></div>`
            )
            .join('')}</div>`
        : '<p class="modal-note">이 날 일정이 없습니다.</p>'}
      <form id="event-form">
        <div class="field">
          <label>제목</label>
          <input name="title" required maxlength="200" placeholder="예: 주식스터디 발표" />
        </div>
        <div class="field-row">
          <div class="field"><label>시간 (선택)</label><input type="time" name="time" /></div>
          <div class="field"><label>색상</label>
            <select name="color">
              <option value="amber">앰버</option><option value="sage">세이지</option>
              <option value="slate">슬레이트</option><option value="rose">로즈</option>
            </select>
          </div>
        </div>
        <div class="field"><label>메모 (선택)</label><textarea name="note" maxlength="1000"></textarea></div>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" data-close>취소</button>
          <button type="submit" class="primary-btn">일정 추가</button>
        </div>
      </form>`);

    $('#event-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      try {
        const data = await api('/api/events', {
          method: 'POST',
          body: { date, title: fd.get('title'), time: fd.get('time'), color: fd.get('color'), note: fd.get('note') },
        });
        state.events.push(data.event);
        closeModal();
        renderCalendar();
        toast('일정을 추가했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });

    $$('#modal-card button[data-del]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        const id = Number(btn.dataset.del);
        try {
          await api(`/api/events/${id}`, { method: 'DELETE' });
          state.events = state.events.filter((x) => x.id !== id);
          closeModal();
          renderCalendar();
          toast('일정을 삭제했습니다.');
        } catch (err) {
          toast(err.message, true);
        }
      });
    });
  }

  // ─────────── 메모 ───────────
  async function loadMemos() {
    const data = await api('/api/memos');
    renderMemos(data.memos || []);
  }

  function renderMemos(memos) {
    const grid = $('#memo-grid');
    if (!memos.length) {
      grid.innerHTML = '<p class="empty-hint">아직 메모가 없습니다.</p>';
      return;
    }
    grid.innerHTML = memos
      .map(
        (m) => `<article class="memo-card" data-c="${esc(m.color || 'amber')}" data-id="${m.id}">
          <div class="memo-text">${esc(m.text)}</div>
          <div class="memo-foot"><span>${esc(fmtDay(m.createdAt))}</span>
            <button type="button" data-del="${m.id}">삭제</button>
          </div>
        </article>`
      )
      .join('');
  }

  function bindMemos() {
    $('#memo-color').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-color]');
      if (!btn) return;
      state.memoColor = btn.dataset.color;
      $$('#memo-color button').forEach((b) => b.classList.toggle('active', b === btn));
    });

    const save = async () => {
      const input = $('#memo-input');
      const text = input.value.trim();
      if (!text) return;
      try {
        await api('/api/memos', { method: 'POST', body: { text, color: state.memoColor } });
        input.value = '';
        await loadMemos();
        toast('메모를 추가했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    };

    $('#memo-save').addEventListener('click', save);
    $('#memo-input').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault();
        save();
      }
    });

    $('#memo-grid').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-del]');
      if (!btn) return;
      const id = Number(btn.dataset.del);
      try {
        await api(`/api/memos/${id}`, { method: 'DELETE' });
        await loadMemos();
        toast('메모를 삭제했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  // ─────────── 폴링 ───────────
  function setPollState(kind, label, sub) {
    const box = $('#poll-status');
    box.classList.remove('live', 'warn', 'dead');
    if (kind) box.classList.add(kind);
    $('#poll-label').textContent = label;
    $('#poll-sub').textContent = sub;
  }

  async function pollNow() {
    if (!state.authed || document.hidden) return;
    try {
      const ping = await api('/api/ping');
      state.ping = ping;

      const badge = $('#badge-rooms');
      if (ping.unreadForPickle > 0) {
        badge.hidden = false;
        badge.textContent = String(ping.unreadForPickle);
        setPollState('warn', `확인할 메시지 ${ping.unreadForPickle}건`, `마지막 확인 ${fmtTime(ping.lastPickleCheckedAt || ping.serverTime)}`);
      } else {
        badge.hidden = true;
        setPollState('live', 'AI 폴링 대기', `마지막 확인 ${fmtTime(ping.lastPickleCheckedAt || ping.serverTime)}`);
      }

      if (ping.emptyDb) {
        $('#foot-note').textContent = 'DB가 비어 있습니다. Render 재시작 대비 백업을 권장합니다.';
      } else {
        $('#foot-note').textContent = `메시지 ${ping.messageCount}건 · 워커 대기 ${ping.pendingForWorkers}건`;
      }

      $('#conn-state').classList.remove('off');
      $('#conn-state').innerHTML = '<i></i>연결됨';

      if (state.route === 'rooms' && ping.lastMessageId > state.lastMessageId) {
        const data = await api(`/api/messages?room=${encodeURIComponent(state.room)}&sinceId=${state.lastMessageId}`);
        appendMessages(data.messages || []);
      }
      // 오피스 화면에서 워커가 움직이면 8초 간격으로 디오라마를 다시 그린다
      if (state.route === 'office' && !modalIsOpen() && Date.now() - state.lastMembersSync > 8000) {
        state.lastMembersSync = Date.now();
        api('/api/members')
          .then((data) => {
            state.members = data.members || [];
            if (state.route === 'office' && !modalIsOpen()) renderOffice();
          })
          .catch(() => {});
      }
    } catch (err) {
      setPollState('dead', '연결 끊김', err.message || '서버에 닿지 않습니다');
      $('#conn-state').classList.add('off');
      $('#conn-state').innerHTML = '<i></i>끊김';
    }
  }

  function startPolling() {
    stopPolling();
    pollNow();
    state.pollTimer = setInterval(pollNow, state.pollMs);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) pollNow();
    });
  }

  function stopPolling() {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  // ─────────── PIN 변경 / 잠그기 / 사이드바 ───────────
  function openPinModal() {
    openModal(`
      <div class="modal-head">
        <h3>PIN 변경</h3>
        <button type="button" class="modal-close" data-close>✕</button>
      </div>
      <p class="modal-note">4자리 숫자 PIN입니다. 변경한 PIN은 이 서버의 DB에 해시로 저장됩니다.</p>
      <form id="pin-form">
        <div class="field"><label>현재 PIN</label><input class="pin-input" name="currentPin" inputmode="numeric" maxlength="4" pattern="\\d{4}" required /></div>
        <div class="field"><label>새 PIN</label><input class="pin-input" name="newPin" inputmode="numeric" maxlength="4" pattern="\\d{4}" required /></div>
        <div class="field"><label>새 PIN 확인</label><input class="pin-input" name="confirmPin" inputmode="numeric" maxlength="4" pattern="\\d{4}" required /></div>
        <div class="modal-actions">
          <button type="button" class="ghost-btn" data-close>취소</button>
          <button type="submit" class="primary-btn">변경</button>
        </div>
      </form>`);

    $('#pin-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const currentPin = String(fd.get('currentPin') || '');
      const newPin = String(fd.get('newPin') || '');
      const confirmPin = String(fd.get('confirmPin') || '');
      if (newPin !== confirmPin) {
        toast('새 PIN 두 개가 서로 다릅니다.', true);
        return;
      }
      try {
        await api('/api/auth/change-pin', { method: 'POST', body: { currentPin, newPin } });
        closeModal();
        toast('PIN을 변경했습니다.');
      } catch (err) {
        toast(err.message, true);
      }
    });
  }

  async function lockApp() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch (_) {
      /* 무시 */
    }
    showLock('잠갔습니다. PIN을 입력해 주세요.');
  }

  function openSidebar() {
    $('#sidebar').classList.add('open');
    $('#sidebar-scrim').hidden = false;
  }
  function closeSidebar() {
    $('#sidebar').classList.remove('open');
    $('#sidebar-scrim').hidden = true;
  }

  // ─────────── 전역 이벤트 ───────────
  function bindGlobal() {
    $('#modal').addEventListener('click', (e) => {
      if (e.target.id === 'modal' || e.target.closest('[data-close]')) closeModal();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && modalIsOpen()) closeModal();
    });

    $('#btn-change-pin').addEventListener('click', openPinModal);
    $('#btn-lock').addEventListener('click', lockApp);
    $('#menu-btn').addEventListener('click', openSidebar);
    $('#sidebar-close').addEventListener('click', closeSidebar);
    $('#sidebar-scrim').addEventListener('click', closeSidebar);

    $('#nav').addEventListener('click', (e) => {
      const a = e.target.closest('a');
      if (a) {
        closeSidebar();
      }
    });

    window.addEventListener('hashchange', navigate);

    document.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) closeModal();
    });
  }

  // ─────────── PWA ───────────
  function registerSW() {
    if (!('serviceWorker' in navigator)) return;
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  // ─────────── 부팅 ───────────
  async function boot() {
    bindPinPad();
    bindOffice();
    bindRooms();
    bindTasks();
    bindCalendar();
    bindMemos();
    bindGlobal();
    registerSW();
    renderPinDots();

    try {
      const me = await api('/api/auth/me');
      if (me.authenticated) {
        hideLock();
        await enterApp();
      } else {
        showLock();
      }
    } catch (_) {
      showLock();
    }
  }

  boot();
})();
