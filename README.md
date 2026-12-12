# 지윤 AI 오피스 (PWA)

김지윤 대표님과 AI 비서(영영), 집 PC의 로컬 워커(코덱스·클로드)가 함께 쓰는 **사설 오피스 웹앱**입니다.
4자리 PIN으로 잠그고, 3D 디오라마 위에서 멤버 위치·상태를 보고, 회의실에서 `@멘션`으로 일을 시키고,
작업 보드·캘린더·메모로 하루를 정리합니다.

- **웹앱**: `server.js` (Express) + `public/` (반응형 다크 PWA)
- **로컬 워커**: `worker.mjs` (외부 패키지 0개, Node 18+ 단독 실행, 25초 폴링)

---

## 1. 무엇이 들어 있나

| 영역 | 기능 |
| --- | --- |
| 인증 | 4자리 PIN 로그인(기본 `0000`), HttpOnly 세션 쿠키(30일), PIN 변경, 잠그기, 봇용 `X-Office-Token` |
| 오피스 | 디오라마 위 4개 구역(대표실·대회의실·업무 존·휴식 라운지) 오버레이, `+ − 전체` 줌(확대 시 드래그 이동), 아바타·상태 뱃지, 클릭 시 위치/상태/현재 작업 수정 |
| 회의실 | 대회의실·영영 비서실·개발·작업실 3개 방, `@all @영영 @코덱스 @클로드` 원클릭 칩, `Ctrl+V` 이미지 붙여넣기 미리보기·전송, `✅` 완료 보고 강조 |
| 작업 | `할 일 / 진행 중 / 완료` 3열 보드, 드래그 앤 드롭 + `← →` 이동, 담당·우선순위·마감일, 수정·삭제 |
| 대시보드 | 작업 진행률, 멤버 현황, 서버 상태(응답 ms·가동 시간), 다가오는 일정, 최근 대화·메모, **백업 받기 / 백업 복구** |
| 캘린더 | 월간 그리드, 날짜 클릭으로 일정 추가·삭제, 다가오는 일정 목록 |
| 메모 | 색상 메모(4색), 추가·삭제 |
| AI 연동 | `GET /api/ping` 1초 체크용(피클 미확인·워커 대기 수), `POST /api/pickle/ack`, 워커 완료 보고 자동 반영 |
| PWA | `manifest.json` + `sw.js`, 홈 화면 설치, 모바일 반응형(사이드바 드로어) |

---

## 2. 요구사항

- **Node.js 18 이상** (Render 기본값 22에서 그대로 동작합니다)
- 의존성은 `express` 하나뿐입니다. (`npm install` 시 약 68개 패키지, 수 초 소요)

---

## 3. 로컬 실행

```bash
cd ai-office
npm install
npm start
# → http://localhost:3000
```

PIN과 토큰을 지정해서 띄우려면:

```bash
# macOS / Linux
OFFICE_PIN=1234 OFFICE_TOKEN=내가_정한_긴_토큰 npm start
```

```powershell
# Windows PowerShell
$env:OFFICE_PIN="1234"; $env:OFFICE_TOKEN="내가_정한_긴_토큰"; npm start
```

- 처음 열면 **잠금 화면**이 나옵니다. 기본 PIN은 `0000`이고, 로그인 후 사이드바의 **PIN 변경**에서 바꿔 주세요.
- `OFFICE_TOKEN`을 지정하지 않으면 서버가 최초 실행 때 임의 토큰을 만들어 콘솔에 출력합니다.
  (`[office] OFFICE_TOKEN 미설정 — 자동 발급된 토큰: ...`) 이 값을 워커의 `OFFICE_TOKEN`으로 쓰면 됩니다.
- 데이터는 `data/db.json`(원자적 저장)과 `data/uploads/`(붙여넣은 이미지)에 쌓입니다.

### 환경변수

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `PORT` | `3000` | Render는 자동 주입합니다 |
| `OFFICE_PIN` | `0000` | 최초 기본 PIN. 앱에서 PIN을 바꾸면 DB의 해시가 우선합니다 |
| `OFFICE_TOKEN` | 자동 발급 | 봇·워커 인증 토큰 (`X-Office-Token` 헤더 또는 `?token=`) |
| `DATA_DIR` | `./data` | DB·업로드 보관 경로 |
| `TRUST_PROXY` | – | `1`이면 `X-Forwarded-*` 신뢰(Render 뒤에서 secure 쿠키 판단용) |

---

## 4. 폴더 구조

```
ai-office/
├── package.json          express 하나, "start": "node server.js"
├── server.js             Express + JSON 파일 DB + 인증 + API
├── worker.mjs            집 PC 로컬 워커 (codex / claude CLI 실행)
├── render.yaml           Render 배포 설정(선택)
├── scripts/
│   └── smoke-test.mjs    일회성 통합 테스트 (임시 DB로 서버를 띄웠다가 종료)
├── public/
│   ├── index.html        잠금 화면 + 앱 셸(6개 화면)
│   ├── styles.css        다크 웜 브라운/슬레이트 테마, 반응형
│   ├── app.js            라우팅·오피스·회의실·작업·대시보드·캘린더·메모
│   ├── manifest.json     PWA 매니페스트
│   ├── sw.js             서비스 워커(정적 셸 캐시, /api·/uploads 는 캐시 안 함)
│   ├── icons/            icon-192/512, maskable, apple-touch
│   └── assets/
│       └── office-diorama.png   메인 오피스 3D 디오라마 배경
├── data/                 (런타임 생성) db.json, uploads/
└── README.md
```

---

## 5. API 요약

인증이 필요한 API는 **세션 쿠키** 또는 **`X-Office-Token` 헤더** 둘 중 하나로 통과합니다.
`/healthz`만 인증 없이 열려 있습니다.

| Method | Path | 인증 | 설명 |
| --- | --- | --- | --- |
| GET | `/healthz` | – | `200 { ok: true }` |
| POST | `/api/auth/login` | – | `{ pin }` → 세션 쿠키 발급 |
| POST | `/api/auth/logout` | – | 쿠키 삭제 |
| GET | `/api/auth/me` | – | `{ authenticated, via, pinIsDefault }` |
| POST | `/api/auth/change-pin` | 세션 | `{ currentPin, newPin }` (4자리) |
| GET | `/api/ping` | ✔ | 1초 체크용: `lastMessageId`, `lastMessageAt`, `unreadForPickle`, `pickleTriggers`, `pendingForWorkers`, `messageCount`, `emptyDb`, `serverTime` |
| POST | `/api/pickle/ack` | ✔ | 피클이 확인한 시각(`meta.lastPickleCheckedAt`) 갱신 |
| GET | `/api/messages` | ✔ | `?room=main|youngyoung|dev&sinceId=&limit=` |
| POST | `/api/messages` | ✔ | `{ room, text, author?, authorId?, attachments:[{name,dataUrl}] }` — `@멘션` 자동 파싱 |
| POST | `/api/messages/:id/ack` | ✔ | `{ agent: "codex"|"claude" }` 처리 완료 표시 |
| POST | `/api/messages/:id` | ✔ | (DELETE) 메시지 삭제 |
| GET | `/api/worker/pending` | ✔ | `?agent=codex` 미처리 지시 목록 |
| GET | `/api/tasks` | ✔ | `?status=todo|doing|done` |
| POST/PATCH/DELETE | `/api/tasks`, `/api/tasks/:id` | ✔ | 작업 보드 |
| GET | `/api/members` | ✔ | 멤버 4명 + zone/status 목록 |
| PATCH | `/api/members/:id` | ✔ | `{ zone, status, taskNote }` |
| GET | `/api/memos` · POST · DELETE | ✔ | 메모 |
| GET | `/api/events` · POST · DELETE | ✔ | `?from=&to=` 캘린더 |
| GET | `/api/state` | ✔ | 대시보드용 한 번에 조회 |
| GET | `/api/backup` | ✔ | DB 전체 + 업로드 이미지 메타(+`dataUrl`) 스냅샷 JSON |
| POST | `/api/backup` | ✔ | 스냅샷으로 원자적 복구 (`restoreConfig: true`면 인증 설정까지 복원) |
| GET | `/uploads/:file` | ✔ | 붙여넣은 이미지(로그인 필요) |

**멤버 초기값**

| id | 이름 | 역할 | 구역 | 상태 |
| --- | --- | --- | --- | --- |
| `jiyun` | 김지윤 대표님 | 대표 | 대표실 | 업무중 |
| `youngyoung` | 영영(피클 비서) | 피클 비서 | 업무 존 | 업무중 |
| `codex` | 코덱스(로컬 워커) | Codex CLI | 휴식 라운지 | 휴식중 |
| `claude` | 클로드(로컬 워커) | Claude CLI | 휴식 라운지 | 휴식중 |

---

## 6. Render 배포

> 이번 작업에서는 저장소 생성·푸시·배포 등록은 하지 않았습니다. 아래 순서로 진행하면 됩니다.

1. `ai-office/` 폴더를 **저장소 루트**로 GitHub에 올립니다.
   (`node_modules/`, `data/`는 `.gitignore`에 들어 있어 올라가지 않습니다.)
2. Render → **New + → Web Service** → 저장소 선택.
   - Environment: `Node`
   - Build Command: `npm install`
   - Start Command: `npm start`
   - Health Check Path: `/healthz`
3. **Environment**에 값 추가
   - `OFFICE_PIN` = 원하는 4자리 (예: `4821`)
   - `OFFICE_TOKEN` = 길고 임의의 문자열 (워커에도 같은 값 입력)
4. Deploy → `https://<서비스>.onrender.com` 접속 → PIN 로그인.
5. 휴대폰에서 Safari/Chrome으로 열고 **홈 화면에 추가**하면 앱처럼 뜹니다.

`render.yaml`을 쓰면 위 설정이 자동으로 잡힙니다(Blueprint). `OFFICE_TOKEN`은 Render가 자동 생성하며,
대시보드 Environment에서 값을 복사해 워커에 넣으면 됩니다.

### 무료 플랜 주의점

- 15분 동안 요청이 없으면 슬립합니다. 다음 접속 때 깨어나는 데 **50초 안팎** 걸릴 수 있습니다.
- 무료 플랜은 영구 디스크가 없어 **재시작 시 `data/`가 초기화**됩니다.
  → 대시보드의 **백업 받기**로 JSON을 받아 두고, 필요할 때 **백업 복구**로 되돌리세요.
  (`GET /api/backup`은 업로드 이미지까지 dataURL로 담아서 이 파일 하나면 완전히 복구됩니다.)
- 데이터를 계속 쌓으려면 Render **Persistent Disk**를 붙이고 `DATA_DIR`을 그 마운트 경로(예: `/var/data`)로 지정하세요.

---

## 7. 집 PC 로컬 워커 (`worker.mjs`)

집 PC에서 돌면서, 회의실의 `@코덱스` / `@클로드` 지시를 실제 CLI로 실행하고 결과를 오피스에 보고합니다.

### 준비

- Node.js 18 이상
- Codex CLI: `codex --version` 이 동작하고 로그인이 되어 있어야 합니다.
- Claude Code CLI: `claude --version` 이 동작하고 로그인이 되어 있어야 합니다.
- (하나만 써도 됩니다 → `AGENT=codex` 또는 `AGENT=claude`)

### 실행

```bash
# macOS / Linux
OFFICE_URL=https://내오피스.onrender.com \
OFFICE_TOKEN=서버와_같은_토큰 \
WORK_DIR=$HOME/work \
node worker.mjs
```

```powershell
# Windows PowerShell
$env:OFFICE_URL="https://내오피스.onrender.com"
$env:OFFICE_TOKEN="서버와_같은_토큰"
$env:WORK_DIR="C:\work\jiyoon"
node worker.mjs
```

### 동작

| 단계 | 내용 |
| --- | --- |
| 1 | `POLL_MS`(기본 25초)마다 `GET /api/messages?sinceId=...` 로 새 메시지 확인 |
| 2 | `@코덱스` 멘션이 있으면 멤버 상태를 **업무중 · 업무 존**으로 변경 |
| 3 | `WORK_DIR`에서 `codex exec "<지시내용>"` 실행 (출력은 최대 20만 자 보관, 보고에는 마지막 4,000자) |
| 4 | 회의실에 `✅ [@코덱스 완료 보고]` 전송 → 상태 **휴식중 · 휴식 라운지** 복귀 |
| 5 | `@클로드`는 `claude -p "<지시내용>"` 로 동일 처리 |
| 6 | 실패·시간 초과 시 `❌ [@코덱스 오류 보고]` 남기고 상태 복귀 |
| 7 | 처리한 메시지는 `POST /api/messages/:id/ack` 로 표시 → `/api/ping`의 `pendingForWorkers`에서 빠짐 |

### 환경변수

| 변수 | 기본값 | 설명 |
| --- | --- | --- |
| `OFFICE_URL` | `http://localhost:3000` | 오피스 주소 |
| `OFFICE_TOKEN` | – | 서버의 `OFFICE_TOKEN`과 동일 |
| `WORK_DIR` | 현재 디렉터리 | CLI를 실행할 작업 폴더 |
| `POLL_MS` | `25000` | 폴링 주기(최소 2초) |
| `AGENT` | `both` | `codex` / `claude` / `both` |
| `WORK_TIMEOUT_MS` | `600000` (10분) | 명령 제한 시간. 초과 시 프로세스 종료 |
| `REPLAY` | `0` | `1`이면 워커 시작 시 밀린 지시(미처리)도 실행 |
| `CODEX_BIN` / `CLAUDE_BIN` | `codex` / `claude` | CLI 경로 직접 지정 |
| `--once` (인자) | – | 한 번만 폴링하고 종료 (테스트·수동 실행용) |

### 자동 시작(선택)

- **Windows**: 작업 스케줄러 → “기본 작업 만들기” → 트리거 “로그온할 때” → 동작 “프로그램 시작”
  프로그램 `node`, 인수 `C:\path\ai-office\worker.mjs`, 시작 위치 `C:\path\ai-office`
  (환경변수는 `setx OFFICE_URL ...` 등으로 사용자 변수에 넣어 두면 됩니다.)
- **macOS**: `~/Library/LaunchAgents/kr.jiyoon.ai-office.worker.plist` 에 `ProgramArguments`로 `node /경로/worker.mjs`, `EnvironmentVariables`에 `OFFICE_URL`·`OFFICE_TOKEN`·`WORK_DIR`, `RunAtLoad=true`.
- **Linux**: `systemd --user` 유닛으로 동일하게 등록.

### 보안

- 토큰은 **서버와 워커에만** 두고, 채팅·메모·스크린샷에 노출하지 마세요. (`X-Office-Token`은 전체 API 권한입니다)
- 워커는 로그인한 사용자 권한으로 CLI를 실행합니다. `WORK_DIR`은 LLM이 다뤄도 되는 폴더로 지정하세요.
- 오피스는 HTTPS(Render 기본 도메인)로 쓰세요. HTTP로 열면 PIN과 토큰이 평문으로 오갑니다.

---

## 8. 백업 / 복구

- 화면: **대시보드 → 백업 받기** (JSON 파일 다운로드), **백업 복구** (파일 선택).
- 터미널:

```bash
# 백업
curl -s -H "X-Office-Token: $OFFICE_TOKEN" https://내오피스.onrender.com/api/backup -o backup.json

# 복구
curl -s -X POST -H "X-Office-Token: $OFFICE_TOKEN" -H "Content-Type: application/json" \
  --data-binary @backup.json https://내오피스.onrender.com/api/backup
```

- 복구는 임시 파일에 쓴 뒤 rename 하는 **원자적 저장**이라 도중에 깨지지 않습니다.
- 기본값은 현재 서버의 PIN·토큰·세션 키를 유지합니다(복구 후 잠기는 사고 방지). 인증 설정까지 되돌리려면 스냅샷에 `"restoreConfig": true`를 넣으세요.
- 이미지가 많으면 백업 파일이 커집니다. 메타만 필요하면 `GET /api/backup?metaOnly=1`.

---

## 9. 테스트

```bash
npm run smoke
```

임시 `DATA_DIR`로 서버를 띄워 실제 HTTP로 검증하고, 끝나면 서버를 종료하고 임시 폴더를 지웁니다.
(실제 `data/`는 건드리지 않습니다. `KEEP_TMP=1`로 폴더를 남길 수 있습니다.)

검증 항목(98개):

1. `/healthz`, 비로그인 `/api/auth/me`, 무인증 401
2. PIN 로그인(오류·자릿수·성공), 쿠키 세션, 토큰 인증
3. `/api/ping` 필수 필드 · `emptyDb` · 피클 미확인/ack · 워커 대기/ack · `sinceId`
4. 이미지 dataURL 첨부 저장·서빙·비로그인 차단·8MB 제한 경로
5. 작업 생성/상태 변경/필터, 멤버 zone·status 검증, 메모·일정 CRUD
6. 정적 파일·매니페스트·서비스워커·디오라마·아이콘·SPA 폴백
7. 백업 GET → 변형 → POST 복구로 원복, 잘못된 스냅샷 400
8. PIN 변경 후 옛 PIN 거부·새 PIN 로그인
9. `worker.mjs --once` 성공 경로(✅ 보고·상태 복귀), 실패 경로(❌ 보고), `@클로드` 경로
10. `db.json` 원자적 저장(임시 `.tmp` 없음), SIGTERM 정상 종료

최근 실행 결과: **98 통과 / 0 실패**

---

## 10. 문제 해결

| 증상 | 확인 |
| --- | --- |
| 계속 잠금 화면 | PIN 4자리 확인. PIN을 잊었다면 `data/db.json`의 `config.pinHash`를 지우고 재시작하면 `OFFICE_PIN`(또는 `0000`)으로 돌아갑니다 |
| 워커가 지시를 못 받음 | 멘션이 정확히 `@코덱스` / `@클로드` 인지, `OFFICE_TOKEN`이 서버와 같은지, 워커 시작 이후 메시지인지(`REPLAY=1`로 밀린 것도 처리) |
| `codex: command not found` | CLI 설치·로그인 확인, `CODEX_BIN`에 전체 경로 지정 |
| Render에서 데이터가 사라짐 | 무료 플랜 재시작 → 백업/복구 또는 Persistent Disk |
| 이미지 붙여넣기 실패 | 8MB 이하 PNG/JPEG/WebP/GIF, 한 번에 6장까지 |
| 첫 접속이 느림 | Render 무료 플랜 슬립에서 깨어나는 중(50초 내외) |

---

## 11. 참고

- 세션 쿠키는 `HttpOnly`, `SameSite=Lax`, HTTPS에서는 `Secure`입니다.
- 첨부 파일은 `/uploads/<난수파일명>` 으로 서빙되며 **로그인해야** 볼 수 있습니다.
- 단일 프로세스 파일 DB라 동시 쓰기가 많지 않은 개인용에 맞춰져 있습니다(메시지 2,000건 보관 후 오래된 것부터 정리).
