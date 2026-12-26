# AI Context: Korea Assembly CC Chrome

이 문서는 다음 세션의 AI 에이전트가 현재 저장소를 빠르게 파악하고, Chrome Extension 코드베이스를 안전하게 수정하기 위한 루트 컨텍스트입니다.

## 현재 운영 기준 (2026-11-05)

- 현재 배포 준비 버전은 **1.0.22**다. package/manifest/lockfile root를 함께 갱신하고 최신 `dist/`에서 CWS ZIP을 생성한다. 패키지 정보와 변경 이력은 `docs/CHANGELOG.md`를 참고한다. [PROJECT_AUDIT.md](PROJECT_AUDIT.md)는 1.0.21 감사 기록이다.

- 사용자 명시 요청 없이 Spec Kit/speckit 또는 claude-mem 스킬을 사용하지 않는다. 요청이 없으면 일반 구현·테스트를 바로 진행한다. 아래 Spec Kit 가이드는 명시적으로 요청한 경우에만 적용한다.
- 현재 툴체인·CI·커버리지 기준은 **Node 26 / Vitest 5**다.
- 설정 쓰기는 `assembly-settings-write` Web Lock 안에서 최신 값을 읽고 부분 변경을 병합한다. 페이지 origin의 content script는 `UPDATE_SETTINGS`로 SW에 위임한다. Options는 로드 이후 실제 수정한 필드만 저장하며, 메모리 상태는 durable 저장 성공 후 갱신한다.
- 구버전 설정은 기본값을 먼저 합치지 않고 원본을 정규화해야 alias와 custom 분할 임계값이 보존된다.
- Offscreen 문서는 SW 중단 후에도 살아 있을 수 있다. 다운로드 Blob 매핑은 매 작업 전에 최초 복원하고 변경을 직렬화한다. 이전 SW가 만든 URL도 완료·중단 시 revoke하며, 등록보다 먼저 완료된 다운로드는 현재 상태 조회로 정리한다.
- 1.0.18 기준 Round 3 감사와 후속 수정은 `docs/audits/PROJECT_AUDIT.md` 및 `docs/audits/AUDIT_REMEDIATION.md`의 Round 3 대응을 참고한다. 최신 감사는 Round 6(`docs/audits/PROJECT_AUDIT.md`)이며 대응은 `docs/audits/AUDIT_REMEDIATION.md`의 Round 6 대응에 있다.
- History 내보내기는 Options의 `txtExportEntryNotesEnabled`를 일반·선택·lineage·분할 경로 모두에 전달한다. 시간 범위는 다른 회의(lineage)를 열면 비우고, 범위 결과가 0건이면 다운로드 대신 안내한다.
- 세션 쓰기는 양 백엔드의 최신 record를 비교한 뒤 mutator에 전달한다. IDB transaction 내부에서는 Chrome storage를 await하지 않는다. IDB 쓰기가 실패하면 transaction에서 읽은 원본도 폴백 병합에 사용한다.
- IDB 원본을 읽지 못한 캡처 폴백에는 내부 `unreconciledFallback` 표식을 저장한다. 복구 후 원본 편집을 병합하되 폴백에서 명시적으로 비운 메타데이터도 존중한다. 표식은 JSON·정상 IDB 저장 정규화에서 제외한다.
- 잠금 순서: 세션 ID Web Lock → 폴백 공용 Web Lock. 폴백 인덱스·metadata는 durable per-session 키에서 재구성하며, 인덱스·migration·삭제 모두 공용 잠금 안에서 처리한다. 최신 폴백 복사본은 조건부 정리한다.
- 개별 IDB 삭제 실패는 상위로 전파한다. 최종 stopped 저장 실패는 메모리 guard와 함께 durable 종료 큐 적재도 시도한다.
- Stop의 대기 이벤트 drain 중에는 새 세그먼트 rollover를 시작하지 않는다.
- 백업은 시작 시 ID 집합을 고정하고 각 기록 내용은 읽는 시점 기준이다. 도중 삭제·읽기 실패면 파일 생성을 중단한다. 파일당 25 MiB 기준으로 자동 분할하며 대용량 단일 기록은 전용 조각을 모두 모아 복원한다. 일반 부분 내보내기 JSON은 같은 ID라도 자동 병합하지 않는다.
- 감사 제안 대응·검증 범위는 `docs/audits/AUDIT_REMEDIATION.md`를 참고한다.

## 1. 현재 프로젝트 상태

- 이 저장소의 활성 구현은 `Chrome Extension (Manifest V3) + TypeScript + React + Vite` 입니다.
- 과거 `PyQt6 + Selenium` 데스크톱 앱은 `legacy/` 아래 아카이브 대상으로 분리되어 있으며, 현재 작업 대상이 아닙니다.
- 최우선 기능은 `국회 AI 자막 추출`, `세션 저장`, `TXT / SRT / VTT / JSON / MD / CSV 내보내기`, `history 검색/정리/편집` 입니다.
- 현재 주 UI 는 `사이트 안 우측 패널`이며, popup 은 `페이지 패널 열기 / 저장된 기록 / 환경 설정 / 수집 진단` 중심의 보조 화면입니다.
- 현재 UI 보강 범위에는 `우측 패널 실시간 표시`, `history 전체 기록 검색/기록 내부 검색/복사`, `최근 N줄 복사`, `history 즐겨찾기/세션 메모/태그/카테고리`, `entry 체크박스 기반 부분 복사/부분 export`, `중요 표시만 export`, `시간 범위 export`, `entry 텍스트/발언자/중요 표시/entry note/labels inline 편집`, `entry 병합/분할/삭제`, `preset CRUD`, `전체 JSON 백업/복원`, `autosave 설정/최근 저장 시각 진단`, `autoScroll 옵션 반영`, `자막 우선 대형 미리보기`, `실시간 내용 / 수집된 자막 2단 구성`, `패널/popup 수집 진단 진입`, `즉시 노출되는 내보내기 버튼`, `실험형 side panel`이 포함됩니다.
- 검증 게이트는 `npm run verify`가 수행한다 (`check:depsync` → `check:version` → inject 생성/검사 → parity → format → lint → typecheck → `test:coverage` → `typecheck:ts6` → audit → build, GitHub CI `verify`와 동일). `check:depsync`는 로컬 `node_modules`가 `package-lock.json`과 다르면 먼저 실패하고 `npm ci`를 안내한다. 확장 브라우저 검증이 필요하면 `npm run verify:e2e`, 단독 실행은 `npm run test:e2e:extension`을 사용한다. `npm install` 시 `prepare` 스크립트가 husky를 설치해 pre-commit 훅(`lint-staged` → prettier)이 스테이징된 파일을 자동 정렬하므로 CI `format` 단계 실패를 커밋 전에 막을 수 있다.

```bash
npm run verify
npm run verify:e2e
```

## 2. 핵심 기술 스택

- 빌드: `Vite + @crxjs/vite-plugin` (+ esbuild emit; `tsc`는 typecheck only / `noEmit`)
- 언어: `TypeScript` dual-track
  - **typecheck 기본:** TypeScript **7** (`typescript-7` + `scripts/run-tsc.mjs 7`)
  - **ESLint / `require("typescript")` API:** TypeScript **6** (`typescript@^6`)
  - 비교용: `npm run typecheck:ts6` / `npm run typecheck:ts7`
- UI: `React`
- 테스트: `Vitest`
- 확장 런타임: `Manifest V3`
- 세션 저장: `IndexedDB` 우선, open/capability 실패 시 `chrome.storage.local` per-session fallback, 최후에는 메모리 fallback

## 3. 주요 파일 구조

```text
manifest.json
src/
  background/ …
  content/
    content-script.ts
    app/
      context.ts
      runtime.ts                      # facade
      runtime/
        implementation.ts            # facade → orchestrator
        orchestrator.ts              # facade → orchestrator/
        orchestrator/
          index.ts                   # 공개 진입 (createContentRuntime)
          helpers.ts                 # 순수 헬퍼 (capture page notice, token, committee)
          runtime-core.ts            # facade → runtime-core/
          runtime-core/
            context.ts (상태 bag) / timers.ts / notices.ts
            panel-status.ts / snapshots.ts / ownership.ts / persistence.ts
            fallback-commit.ts / capture-events.ts
            observer-bridge.ts / polling.ts
            session-lifecycle.ts / session-commands.ts
            panel-host.ts / bindings.ts / lifecycle.ts (조립 루트)
          impl.ts                    # 하위 호환 re-export
        constants.ts / types.ts
    runtime/                         # pure helpers (lock, url-reconcile, …)
    injected-observer.ts             # facade → injected-observer/ + bootstrap side-effect
    injected-observer/
      constants.ts / types.ts / dom.ts / reading.ts / bridge.ts / bootstrap.ts
    inpage-panel/
      styles.ts                      # facade → styles/ (tokens/shell/header/sections/live/controls/responsive)
  core/
    subtitle-pipeline.ts             # facade → subtitle-pipeline/
    subtitle-pipeline/
      types.ts / state-helpers.ts / history.ts / extract.ts / commit.ts / lifecycle.ts
  storage/
    session-store.ts                 # facade → session-store/implementation
    session-store/
      implementation.ts              # 공개 API 배럴
      public-api.ts                  # facade → public-api/
      public-api/
        mutations.ts / queries.ts / deletions.ts / import-export.ts / startup.ts
      normalize.ts                   # 순수 정규화·패치
      search-helpers.ts              # 순수 검색
      globals.ts                     # storeRuntime · memoryFallbackStore
      utils.ts / lineage-helpers.ts / mutations-internal.ts
      idb/
        database.ts                  # open/transaction/tryIndexedDb
        records.ts                   # hydrate/list/chunk write
      fallback/
        storage.ts                   # chrome.storage + memory fallback
      entry-chunks.ts / export-payload.ts / backup-bundle.ts
    persist-recovery.ts              # facade → persist-recovery/
    persist-recovery/
      keys.ts / state.ts / sanitize.ts / index-store.ts
      tombstones.ts / diagnostics.ts / queue.ts / testing.ts
    session-write-queue.ts
  history/
    App.tsx                          # facade
    app/
      App.tsx                        # 상태·핸들러 조립 루트
      helpers.ts
      hooks/useHistoryLongTask.ts / useHistoryLibrary.ts
      hooks/useHistoryDetail.ts / useHistoryEntries.ts / useHistoryTransfer.ts
      sections/
        HistoryHero.tsx
        SessionListPanel.tsx
        SessionDetailPanel.tsx       # 우측 상세 presentational
  popup/ · options/ · sidepanel/
```

### SOLID 구조 메모

- **공개 facade 유지**: `content-script.ts`, `app/runtime.ts`, `session-store.ts`, `history/App.tsx`, `core/subtitle-pipeline.ts`, `orchestrator.ts`, `public-api.ts`, `persist-recovery.ts`, `injected-observer.ts`, `inpage-panel/styles.ts`.
- **session-store**: IDB / fallback / normalize / public API 폴더 분리, `storeRuntime` bag으로 가변 상태 공유. 공개 API는 mutations·queries·deletions·import-export·startup 으로 분리.
- **history**: Hero·목록·상세 섹션 + long-task 훅 분리; App 은 상태·핸들러 조립 루트. App 본체는 목록(library)·상세(detail)·엔트리(entries)·입출력(transfer) 도메인 훅으로 분리하고, 도메인을 가로지르는 전환 가드와 화면 조립만 App 에 둔다.
- **content runtime**: `constants`/`types` + `orchestrator/` (helpers + runtime-core). runtime-core 는 상태 bag(`context.ts`) + 15개 도메인 모듈로 분리하고, 모든 함수가 ctx 를 첫 인자로 받는다. 공개 진입은 `createContentRuntime` 하나이며 facade 경로를 유지한다.
- **injected-observer**: 상수·타입·DOM 접근·읽기·브리지·부트스트랩 모듈로 분리. facade import 시 bootstrap side-effect 로 page world 에 1회 설치되며 esbuild 주입 번들 진입을 유지.
- **subtitle-pipeline**: 타입·히스토리·증분 추출·커밋·라이프사이클 모듈로 분리 (순수 함수, facade 경로 유지).
- **persist-recovery**: 키·휘발성 상태·순수 sanitize·인덱스·tombstone·진단·큐·테스트 격리 모듈로 분리, 공개 export 유지(Round 5에서 `retainReplayDeadLetterSessions` 추가). 휘발성 상태는 `state.ts` 싱글턴이 소유하고 진단은 setter 경유로만 갱신.

## 4. 자막 추출 구조

### 4.1 DOM 탐색

- 선택자 우선순위는 아래 순서를 유지합니다.
  - `#viewSubtit .smi_word:last-child`
  - `#viewSubtit .smi_word`
  - `#viewSubtit .incont`
  - `#viewSubtit`
- 단일 노드 의존 금지입니다.
- `.smi_word` 는 목록 전체를 읽고 stable class token 을 `nodeKey` 로 추출합니다.
- top frame 에서는 `framePath + nodeKey` 기준 live row ledger 를 유지합니다.
- stable `nodeKey` 가 잡히면 같은 row 의 보정/완성은 live row 와 마지막 엔트리를 제자리 갱신하고, 새 row 만 commit 후보로 봅니다.
- stable key 가 없으면 `unstable` 로 간주하고 기존 raw/container fallback 으로 내려갑니다.
- 실패 시 container text fallback 을 사용합니다.
- fallback commit 게이트(`src/core/subtitle-pipeline/fallback-commit-gate.ts`, parity `fallbackCommitGate`): 같은 raw 2회 또는 400ms 안정 관측, raw 가 계속 바뀌어도 첫 미확정 관측(`pendingSince`)부터 최대 2000ms 안에 commit. `subtitle:reset` 수신 즉시와 reset 적용 직전에 대기 후보를 먼저 commit 합니다(`commitPendingFallbackOnReset`).
- 본회의(`xcode=10` 또는 `xcgcd=DCM000010...`) container fallback 은 commit/diff용 내부 raw 누적 원문을 잘라내지 않습니다. UI preview는 URL과 무관하게 짧게 표시해야 합니다.

### 4.2 프레임 탐색

- `frame-probe.ts` 는 접근 가능한 `iframe/frame` 을 순회합니다.
- cross-origin 접근 실패는 예외를 삼키고 계속 진행합니다.
- top document, `body`, `documentElement` root fallback 을 같이 사용합니다.

### 4.3 Observer + Polling

- `injected-observer.ts` 가 page world 에서 `MutationObserver` 를 설치합니다.
- 수집 시작 시 자막 레이어가 닫혀 있으면 page function 또는 자막 버튼 클릭으로 자동 활성화를 먼저 시도합니다.
- observer 는 변경 신호를 받되, 실제 텍스트는 selector 기반으로 다시 읽고 `rows + raw preview` 를 함께 브리지합니다.
- 같은 row 의 텍스트가 수정되면 새 key 만 보내지 않고 현재 row 스냅샷을 다시 보내 제자리 갱신을 가능하게 합니다.
- observer, local polling, top-frame fallback 은 모두 같은 `NormalizedCaptureEvent` 형태로 합류합니다.
- top frame 에서는 자막 공백을 즉시 reset 하지 않고 약 1초 grace 뒤에만 실제 reset 을 commit 합니다.
- observer 실패 또는 타겟 미탐색 시 polling fallback 이 동작합니다.
- `content-script.ts` 는 manifest가 로드하는 bootstrap facade 입니다. `src/content/app/runtime.ts` 는 공개 import 경로를 보존하는 facade 이며, `src/content/app/runtime/implementation.ts` 가 top frame 세션 상태와 subtitle pipeline orchestration 을 소유합니다.
- `src/content/inpage-panel.ts` 는 기존 공개 import 경로를 유지하는 facade 이며, 실제 패널 구현은 `src/content/inpage-panel/` 아래의 state / DOM builder / renderer / style 모듈로 분리되어 있습니다.

## 5. subtitle pipeline 고정 의미론

- `normalized capture event -> live reconcile -> normalize -> preview gate -> history/rfind suffix -> noise filter -> merge/add`
- structured row 가 안정적으로 잡히면 row baseline 과 글로벌 history 를 함께 사용해 commit/update 를 분리합니다.
- `_confirmed_compact` / `trailingSuffix` 의미를 유지합니다.
- suffix 매칭은 `rfind` 기반입니다.
- 과거 세션에 남아 있는 `speakerColor`, `speakerChannel`, `speakerChanged` 는 로드 가능해야 하며, history UI에서는 `speakerChannel`을 `발언자 A / 발언자 B / 알 수 없음`으로 표시합니다.
- desync 시 순서는 다음과 같습니다.
  - 직전 raw 대비 delta fallback
  - history anchor 기반 incremental fallback
  - 반복 실패 시 soft resync
- 동일 raw 유지 시 keepalive 로 마지막 entry 의 `endTime` 만 갱신합니다.
- `subtitle_reset` 이 오면 grace 이후 live ledger 와 pipeline state 를 함께 완전 리셋합니다.
- `finalizeSession` 은 현재 state 기준으로 종료 처리합니다.
- 수동 저장 / export 는 현재 패널의 `300건` 렌더 window가 아니라 세션의 committed `entries` 전체를 직렬화합니다. fallback preview는 같은 normalized raw가 2회 이상 또는 400ms 이상 안정적으로 관측된 뒤에만 committed fallback entry로 materialize 됩니다.
- unload / stop / page-exit 계열 prepared snapshot 생성 경로도 preview-only 텍스트를 clone state entry 로 승격하지 않고, 확정 entry 만 저장합니다.
- structured row snapshot 안에 stable/unstable row가 섞여 있으면 stable row subset만 commit 대상으로 내려가고, unstable row는 preview-only로 남겨야 합니다.

## 6. noise filtering 규칙

- `noiseFilterEnabled = true` 일 때만 아래 규칙으로 숫자-only / 기호-only를 차단합니다.
- 허용:
  - 한글 1~2글자
  - 영문 1~2글자
- 차단:
  - 숫자-only
  - 기호-only
- noise filter 설정과 무관하게 `로딩중..`, `로딩 중...`, `Loading...` placeholder는 commit/persist/export 대상에서 제외합니다.
- `noiseFilterEnabled = false` 이면 숫자-only / 기호-only도 통과시킵니다.
- 기본 언어 판정은 한글/영문 중심입니다. 외국어 텍스트 지원 확대는 이번 배치 범위에 포함하지 않았으며, raw foreign text 를 최대한 남기려면 noise filter 를 꺼야 합니다.
- 중복 차단 최소 길이 설정 키는 `recentDuplicateMinLength` 입니다.

## 7. exporter / persistence 규칙

### 7.1 Exporter

- `TXT`: 기본은 호환성을 위해 text 중심 출력입니다. 설정에 따라 timestamp, speaker, entry note/labels/중요 표시를 포함할 수 있습니다.
- `SRT`: 세션 시작 기준 상대 시간, `HH:MM:SS,mmm`
- `VTT`: 세션 시작 기준 상대 시간, `HH:MM:SS.mmm`
- `JSON`: 세션 전체 복원 가능한 구조. 저장된 entry 를 그대로 내보내며 중복 정리를 하지 않습니다.
- JSON payload 와 backup/import sanitize 경로는 `lineageId`, `segmentNumber` 를 보존해야 하며, 기존 JSON 에 두 필드가 없으면 기본값 규칙을 적용해야 합니다.
- 수동 `saveSession` / `exportSessionData` 경로는 세션의 committed `entries` 전체를 사용하며, preview-only 항목으로 내려가지 않습니다.
- **저장(`saveSession` / `updateRunningSession` / `updateSessionContent` 등) 경로**는 structural sanitize만 수행하고 carry-over exact duplicate 제거를 하지 않습니다 (`sanitizeEntriesForStorage`).
- **JSON 을 제외한 export / copy 직전**에만, 시작 시각 차이가 12초 이내인 자막에 한해 carry-over exact duplicate 정리를 적용합니다 (`normalizeEntriesForOutput` / `normalizeSessionForExport`).

### 7.2 Session Store

- `saveSession`
- `loadSession`
- `listSessions`
- `deleteSession`
- `deleteAllSessions`
- `updateRunningSession`
- `upsertSessionRecord`
- `importSessionRecords`
- `exportSessionData`
- `loadSessionsByIds`
- `getSessionLibraryOverview`
- `buildSessionLibraryBackupExport`
- `searchSessions`
- `updateSessionContent`
- `replayQueuedExitPersistRecords`
- `closeRunningSessionsOnStartup`

위 CRUD 흐름과 startup cleanup 의미론은 유지해야 합니다.

- record payload version 과 IndexedDB schema version 은 분리해서 관리합니다.
- 현재 session record schema 는 `version = "4"` 기준이며 `starred`, `pinnedAt`, `note`, `tags`, `category`, `speakerLabels`, `lineageId`, `segmentNumber` 등을 포함합니다. (구 JSON `version = "3"` 도 import 시 정규화됩니다.)
- 현재 IndexedDB schema 는 `5` 기준이며 `lineageId` index 를 포함합니다. migration 은 기존 record 에 `lineageId = id`, `segmentNumber = 1` 기본값을 채워야 합니다.
- `loadSession`/`listSessions` 는 IndexedDB + fallback 을 함께 읽고 `updatedAt` 기준으로 더 최신 레코드를 고릅니다. 동률이면 IndexedDB 를 우선합니다.
- 개별 IndexedDB transaction/read/write 실패는 현재 연산만 fallback 으로 우회하고, 런타임 전체 disable 은 open/capability failure 에만 허용됩니다.
- 성공한 IndexedDB write/delete 는 동일 id fallback copy 를 best-effort 로 정리합니다.
- page-exit 시점의 stopped 스냅샷은 세션별 replay queue 에 함께 적재되고, background 저장 성공 시 해당 세션의 stale queued snapshot 을 정리합니다.
- startup 에서는 queued stopped snapshot replay 를 먼저 수행하고, 그 다음 persisted running session cleanup 을 수행합니다.
- replay / cleanup 결과는 `chrome.storage.local` diagnostics snapshot 으로 저장되며 options `저장 복구 상태`에 노출됩니다.
- `closeRunningSessionsOnStartup` 는 숫자 하나가 아니라 `detected / closed / failed` 요약을 반환해야 합니다.
- JSON import 는 raw session spread 가 아니라 allow-list sanitize 후 normalize 순서를 유지해야 하며, unsupported wrapper version 과 invalid timestamp 는 reject 해야 합니다.
- import 경계에서는 incoming `running` 세션을 모두 `saved` 로 정규화해 실제로 종료된 기록이 stale `수집 중` 상태로 남지 않게 해야 합니다.

### 7.3 UX 보강 규칙

- top frame 의 content script 가 우측 패널을 자동으로 삽입합니다.
- 패널은 지원 사이트의 `main` / `main/` 홈과 `main/player*` 플레이어에 모두 붙지만, 실제 `startCapture()` 는 player 페이지에서만 허용됩니다.
- 기본 상태는 `펼쳐짐` 이고, 접으면 오른쪽의 `자막 보기` 탭만 남습니다.
- popup 의 `OPEN_INPAGE_PANEL` 명령은 접힌 패널을 다시 엽니다.
- popup 은 기존 탭에서 content script 수신자가 없으면 재주입을 시도하고, 실패 시 새로고침 안내로 내려갑니다.
- 패널은 `실시간 내용`과 `수집된 자막` 2단으로 보입니다.
- 패널은 상태에 따라 `수집 시작` 또는 `수집 종료` 중 하나를 직접 제어할 수 있어야 합니다.
- 패널의 기본 파일 내보내기는 `TXT 저장`이며, SRT/VTT/JSON/MD/CSV는 접을 수 있는 선택 영역에 둡니다.
- `수집된 자막` 목록은 현재 active row만 번쩍 보여 주는 뷰가 아니라, live ledger 기준 최근 row가 누적되는 뷰를 유지합니다.
- 본회의 fallback capture에서는 structured row가 비어 있어도 이미 commit된 entry를 `수집된 자막` 목록으로 재구성해 누적 표시합니다.
- 같은 row key 의 갱신은 라이브 목록 DOM 노드를 재사용해 제자리 수정합니다.
- history 복사 포맷은 기본적으로 `[HH:MM:SS] text` 줄단위입니다.
- 페이지 패널과 history 모두 `recentCopyLineCount` 기반 `최근 N줄 복사`를 지원합니다.
- history 페이지는 열린 상태에서도 `recentCopyLineCount`, `filenamePattern` 변경을 `chrome.storage.onChanged` 로 즉시 반영합니다.
- history 의 `전체 삭제` 는 현재 로드된 1000건만이 아니라 저장소 전체를 비워야 하며, 선택 삭제는 부분 성공/실패 요약을 남긴 뒤 항상 refresh 해야 합니다.
- history 는 session-level `즐겨찾기`, `메모`, `즐겨찾기만 보기` 필터를 제공하고, 이 메타데이터는 persistence 및 JSON 백업/복원에서 함께 보존되어야 합니다.
- history 의 즐겨찾기/메모 저장은 전용 `updateSessionMetadata(sessionId, patch)` 경로를 사용해야 하며, stale detail snapshot 이 `entries` / `subtitleCount` / `status` 를 되돌리면 안 됩니다.
- history detail 은 entry 체크박스 기반 `선택한 항목 복사`, 전체/선택/중요 표시만/시간 범위 `TXT/SRT/VTT/JSON/MD/CSV export` 를 제공하며, 선택 export 의 시간 기준은 원본 세션 시작 시각 기준 상대 시간 의미론을 유지해야 합니다.
- entry 편집은 `updateSessionContent(sessionId, patch)` 경로를 사용해야 하며, 첫 텍스트 수정 시 기존 `text`를 `originalText`에 보존합니다. 병합은 화면 순서상 연속 entry에만 허용하고 `sourceEntryIds`, `originalText`, note/labels/highlight를 보존합니다.
- history 상단은 전체 저장소 기준 `JSON 백업` 과 단일 세션/번들 `JSON 가져오기` 를 지원하며, 가져오기는 같은 `id` 충돌 시 더 최신 `updatedAt` 레코드를 유지합니다.
- history 의 전체 JSON 백업 / JSON 가져오기는 현재 단계와 진행량을 표시하고 취소를 지원해야 합니다. JSON import read phase 와 backup package phase 도 abort-aware 여야 하며, 가져오기 취소는 이미 저장된 부분 완료 레코드를 rollback 하지 않습니다.
- history 의 전체 삭제 확인은 전체 세션 preload 가 아니라 `정확한 총 건수 + 최대 3건 preview` 기준으로 보여 줘야 합니다.
- history 의 전체 JSON 백업은 view layer preload 가 아니라 store helper export payload 를 사용해야 합니다.
- history 의 전체 JSON 백업 다운로드는 page Blob URL helper 를 사용해야 하며, 대형 `content` 문자열을 `DOWNLOAD_REQUEST` 로 service worker 에 보내면 안 됩니다.
- `autoScroll` 옵션이 꺼지면 패널의 `실시간 내용` / `수집된 자막` 영역을 강제 스크롤하지 않습니다.
- autosave는 옵션에서 켜고 끌 수 있지만 `Stop` 시 최종 저장은 항상 유지합니다.
- stopped 세션 최종 저장이 실패하면 다음 `수집 시작`/`화면 비우기` 전에 저장을 1회 재시도하고, 재시도도 실패할 때만 폐기 확인을 표시합니다.
- replay queue 조회는 `chrome.storage.local` snapshot과 메모리 snapshot을 merge 해야 하며, 같은 `sessionId` 충돌 시 `record.updatedAt` 우선, 동률이면 `queuedAt`이 더 늦은 쪽을 유지해야 합니다.
- queue write 실패는 메모리 queue를 지우면 안 되며, diagnostics는 `lastQueueWriteError`, `lastReplayError`, `lastCleanupError`, `lastError`로 phase별로 남겨야 합니다.
- capture notice 는 기본 idle 안내만 숨기고, `정상 수집`, `자동 조정 중 수집`, `reset 복구 중`, 수동 클릭 안내, 오류/액션 피드백을 실제 텍스트로 사용자에게 드러내야 하며, fallback/polling 경로에서도 실제 수집이 이어질 때는 과도한 장애 경고 문구를 피해야 합니다.
- 패널과 popup 은 `수집 진단` 화면 진입 버튼을 제공하고, 실제 수집 방식(`structured`/`fallback`/`polling`), observer 활성 여부, selector, frame path, 최근 저장 시각, 저장 복구 상태는 options 페이지의 `수집 진단` 탭에서 표시합니다.
- popup `SAVE_SESSION`은 패널과 같은 `hasPersistableContent` 판정으로만 활성화해야 합니다. 즉 누적 `수집된 자막`이 1건 이상 있을 때만 허용되며, 안정 관측 전 preview-only fallback 은 저장 가능 조건에 포함하지 않습니다. 빈 저장 요청은 패널/popup 모두 `저장할 자막이 아직 없습니다.`로 응답해야 합니다.
- in-page panel `화면 비우기` 는 `hasPersistableContent` 와 별도 gating 을 사용해야 하며, running 상태이거나 preview/notice 가 남아 있을 때도 수동 reset 을 허용해야 합니다.
- 자막 자동 활성화 성공은 `visible && (hasText || controlActive)`를 만족할 때만 인정해야 합니다.
- options 숫자 필드는 canonical number state 와 별도 draft string state 를 유지하고, invalid draft 는 inline field error 로 표시하며 저장을 막아야 합니다.
- 옵션 숫자 설정은 정수만 허용합니다. 사용자 지정 분할 필드의 UI `min`·`max`와 저장 정규화는 `SESSION_SEGMENT_THRESHOLD_LIMITS`를 공유합니다.

## 8. 작업 시 주의사항

- popup 이 닫혀도 수집이 멈추면 안 됩니다.
- Selenium / PyQt 구조를 다시 가져오면 안 됩니다.
- `legacy/` 는 로컬 참조용 아카이브일 수 있지만 Git 추적 대상으로 전제하면 안 됩니다.
- storage 실패, observer 실패, frame 접근 실패, selector 미탐색은 크래시 대신 fallback 으로 내려가야 합니다.
- export 는 `offscreen Blob URL` 우선이며, 실패 시에도 `data:` URL fallback 은 bounded payload 에서만 허용합니다.
- offscreen Blob chunk split 은 surrogate pair 를 깨지 않는 code point 안전 방식이어야 합니다.
- frame forwarding 은 탭 단위 storage-backed nonce 검증을 통과한 메시지만 top frame 에서 수용해야 하며, content script는 주기 재동기화와 mismatch 즉시 resync를 유지해야 합니다.
- 세션 쓰기 잠금 순서는 `lineage:<id>` → 세션 id(`assembly-session-write:<id>`) → 폴백 공용(`assembly-fallback-library-write`) 이며, 삭제 경로도 같은 순서를 사용합니다. `deleteSessionLineage` 는 lineage 잠금 안에서 목록 확정→삭제→잔여 재조회(최대 3회, 잔여 시 오류)를 수행합니다.
- 회의·전체 삭제와 자막 구조 편집은 최근 heartbeat 또는 최근에 갱신된 `running` 기록을 보호합니다. `running`은 heartbeat와 기록 갱신이 모두 5분 넘게 오래됐을 때 고아로 판정합니다. History 진입 시 세션 잠금 안에서 재확인하고 마지막 저장 시각을 유지하며 닫습니다.
- 캡처 소유권 스냅샷은 세션별 heartbeat 맵(`sessions`)을 유지합니다. 같은 중계 origin의 claim·heartbeat·release는 Web Lock을 공유합니다. History 회의 삭제 버튼은 선택 회의의 세그먼트 상태를 확인하며, 선택·전체 삭제는 저장소 가드에서 확인합니다.
- `updateRunningSession`(수집 중 autosave)은 양쪽 백엔드에 기록이 없고 tombstone만 남은 세션을 거부합니다(`DELETED_SESSION_WRITE_ERROR`). 삭제된 기록의 명시적 복원(`saveSession`/import/replay)은 허용하므로 복원 후 이어지는 수집은 막지 않습니다.
- `deleteAllSessions`는 조회로 확정한 ID를 기준으로 IndexedDB·폴백·종료 큐를 정리합니다. 목록 조회가 실패한 저장소는 오류를 보고하며, 정리 후 대상 잔여 기록과 새 `running` 기록을 확인합니다.
- 종료 큐 replay는 연속 3회 실패한 항목을 dead-letter로 고정하고 재시도를 중단합니다(항목 보존, `lastReplayDeadLetterSessionIds` 진단 노출). 같은 세션의 재큐는 기존 실패 카운터를 유지합니다(Round 4). dead-letter 진단 목록은 replay 저장 성공·skip 때 해제하고, replay 시작 시 현재 큐에 없는 id를 정리합니다. Options는 큐에 남은 항목만 표시합니다.
- `updateRunningSession`은 저장본이 `running`이 아니고(stopped/saved) 스냅샷보다 최신이면 쓰지 않습니다. 늦게 재전송된 autosave가 종료 기록을 되돌리고 종료 직전 자막을 잘라내는 것을 막습니다.
- 시작 정리(`closeRunningSessionsOnStartup`)는 세션 잠금 안에서 각 백엔드 사본을 다시 읽고, 정리 시작 시각(`cutoffMs`) 이후 갱신된 `running`(새 브라우저 세션의 수집)은 닫지 않습니다.
- 가져오기 살균은 날짜 문자열을 `toISOString()`(UTC `Z`)으로 정규화합니다. 저장소의 신구 비교는 `src/shared/timestamps.ts`의 `compareIsoTimestamps`(실제 시각 비교)를 사용합니다.
- Offscreen Blob 요청은 15초 타임아웃과 기존 data URL 폴백 규칙을 적용합니다. 타임아웃 이후 도착한 생성 응답의 URL은 즉시 회수합니다.
- 파일명 sanitize(`sanitizeFilenameBasename`)는 금지 문자 외에 제어문자·末尾 마침표/공백까지 제거합니다(Windows 다운로드 거부 방지).

### 8.1 종료 복구 상태 전이

```text
수집 중 --stop--> stopped 스냅샷 --persist 성공--> 저장됨(큐 미사용)
                       \--persist 실패--> 종료 큐 적재
종료 큐 --startup replay--> 저장 성공 시 큐에서 제거
        \--저장 실패--> failedAttempts+1 (3회 미만: 다음 startup 재시도)
        \--3회 연속 실패--> dead-letter 고정(재시도 중단, 항목·진단 보존)
같은 세션 재큐 시 failedAttempts 유지 (스냅샷 내용만 교체)
큐에서 사라진 세션은 다음 replay 때 dead-letter 진단에서 제거
삭제: tombstone 기록 + 양쪽 백엔드·큐 제거. updateRunningSession은
      백엔드 부재+tombstone 조건에서 거부하고, saveSession/import/replay는 허용.
```

- 코드 수정 후 가능하면 `lint`, `typecheck`, `test`, `build` 를 모두 확인합니다.

## 9. 관련 문서

- 메인 설명: `README.md`
- 문서 목록: `docs/README.md`
- 배포 절차: `docs/DEPLOYMENT.md`, 변경 이력: `docs/CHANGELOG.md`
- 스토어 권한 문안: `docs/store/PERMISSION_JUSTIFICATIONS.md`
- 개인정보 처리 초안: `docs/store/PRIVACY_POLICY_DRAFT_KO.md`
- 국회 중계 사이트 실측: `docs/reference/SITE_COMPATIBILITY_REVIEW_2026-09-17.md`
- 데스크톱(`korea-assembly-cc`)과의 수집 알고리즘 정합·2026-10-22 사이트 실측: `docs/reference/DESKTOP_PARITY.md`, 공유 계약 `parity/README.md`
- 실중계 스모크: `docs/testing/LIVE_CAPTURE_SMOKE_CHECKLIST.md`

## Sync Delta (2026-07-13)

When editing this repository, align with the TypeScript toolchain below.

- Default `npm run typecheck` uses TypeScript **7** via `node scripts/run-tsc.mjs 7` (`typescript-7` npm alias to `typescript@^7`).
- ESLint continues to resolve `typescript@^6` for the compiler API; do not force a single `typescript@7` package until `typescript-eslint` peer/API supports it.
- Use `npm run typecheck:ts6` for parity comparison; product sources should pass both 6 and 7 with the same error set.
- `tsc` is typecheck-only (`noEmit`); Vite/esbuild remain the emit/bundle path. Do not switch production emit to `tsc`.
- Keep `src/css-modules.d.ts` and `noUncheckedSideEffectImports: true` for CSS side-effect imports.
- `package.json` overrides: `vite`/`vitest` → `rollup@^4.34`, `@crxjs/vite-plugin` → `rollup@2.80.0` (avoid rollup 2 dedupe breaking Vite `parseAst`).
- Runtime/extension compatibility: tooling-only change; session storage, export formats, and Manifest permissions are unchanged.

## Sync Delta (2026-04-13)

When editing this repository, align with the newly implemented behavior below.

- structured row snapshot 안에 stable/unstable row가 함께 있어도 stable row만 commit 하고, unstable row는 preview-only 로 남깁니다.
- `importSessionRecords()` 는 incoming `running` 상태를 모두 `saved` 로 정규화합니다.
- export filename safety sanitize 는 남아 있는 금지 문자를 첫 1회가 아니라 전체 제거해야 합니다.
- options / storage numeric settings 는 정수만 허용하며, 소수 입력은 저장 불가입니다.
- 기본 회귀 검증은 `npm run check:version`, `npm run check:injected`, `npm run lint`, `npm run typecheck`, `npm run test`, `npm run build` 기준으로 유지합니다.

## Sync Delta (2026-04-28)

When editing this repository, align with the newly implemented behavior below.

- fallback-only text is conservatively materialized: the same normalized raw must be observed at least twice or remain stable for at least 400ms before it becomes a committed entry with `sourceCaptureMode: "fallback"`.
- Structured rows remain preferred. When stable structured rows are present, pending fallback candidates must be cleared, and committed structured entries should carry `sourceCaptureMode: "structured"`.
- 본회의 fallback internal raw is preserved in full for diff/commit recovery, while non-plenary fallback internal raw keeps the 4KB tail cap. UI preview remains short via the `400 chars / 3 lines tail` formatter for both cases.
- Capture diagnostics must include stable/unstable row counts, filtered unconfirmed count, row key source buckets (`attribute`, `class`, `generated`), and fallback commit state.
- Content script bootstrap is idempotent across SPA URL transitions. Capture URL changes must stop/persist the current running session before switching observer/polling/autostart state.
- `ExtensionSettings.segmentPreset` controls segmentation thresholds. Presets are `stability`, `balanced`, `capacity`, and `custom`; direct numeric edits switch to `custom`.
- History list UX is lineage-first. Star/pin/note/delete/export actions apply to all segments in the selected lineage, while segment detail navigation remains available.
- Lineage export over the 8 MiB estimate should expose split download using segment file suffixes such as `segment-001`.
- Release verification includes `check:version` and `check:injected`; `npm run verify` runs those checks before lint/typecheck/test/build. `npm run test:e2e:extension` is the local Chrome extension smoke path.

## Sync Delta (2026-03-23)

When editing this repository, align with the bug fixes below.

- `ensureSubtitleLayerActive` 반환값이 `layer.visible` 단독 → `layer.visible && (layer.hasText || layer.controlActive)` 로 수정되었습니다. 이 조건은 CLAUDE.md 의 subtitle auto activation 성공 판정 기준과 일치합니다.
- `saveCurrentSessionSnapshot` / `exportCurrentSession` 은 in-page panel 의 가시 row window가 아니라 prepared snapshot 의 committed `entries` 전체를 직렬화합니다.
  - committed entry 가 1건 이상 있을 때만 저장 / export payload 가 만들어집니다.
  - fallback `실시간 내용`은 안정 관측 전에는 저장/export 대상으로 승격되지 않으며, 안정 관측 뒤에는 committed fallback entry로 저장/export 대상이 됩니다.
  - committed entry 가 없으면 저장 / export 불가 상태로 남습니다.
- popup 버튼 활성화 조건은 `subtitleCount` / `previewText` 단순 판정이 아니라 `hasPersistableContent` 기준으로 통일됩니다.

## Sync Delta (2026-03-20)

When editing this repository, align with the newly implemented behavior below.

- 본회의(`xcode=10` / `xcgcd=DCM000010...`) container fallback은 commit/diff용 내부 raw 누적 원문을 그대로 유지해야 하며, UI preview는 tail formatter로 짧게 유지해야 합니다.
- 본회의 fallback capture에서는 structured live row가 비어 있어도 commit된 entry를 `수집된 자막` 목록으로 계속 보여 주어야 합니다.
- `로딩중..`, `로딩 중...`, `Loading...` placeholder는 noise filter 토글과 무관하게 commit/persist/export 대상에서 제외되어야 합니다.

## Sync Delta (2026-03-19)

When editing this repository, align with the newly implemented behavior below.

- frame-forward nonce는 탭 단위 `chrome.storage.local` source를 기준으로 유지되며, 탭 `loading` 시 회전하고 탭 제거 시 정리합니다.
- 모든 content script는 bootstrap 시 nonce를 받고 15초마다 재동기화하며, forwarded frame message nonce mismatch는 현재 이벤트를 버리고 즉시 resync 해야 합니다.
- replay queue는 storage와 memory를 merge 해서 읽고, storage write failure 뒤에도 같은 런타임의 memory queue를 보존해야 합니다.
- options `저장 복구 상태`는 queue write / replay / cleanup 오류를 개별 행으로 노출해야 하며 `lastError`는 요약 필드로만 유지합니다.
- popup 저장 버튼은 persistable content가 있을 때만 활성화되며, 빈 저장 요청은 `저장할 자막이 아직 없습니다.` 피드백으로 일관되게 처리해야 합니다.
- subtitle auto activation 성공은 `visible && (hasText || controlActive)` 조건을 충족할 때만 인정하고, 그 외에는 수동 클릭 안내 notice로 내려가야 합니다.

## Sync Delta (2026-03-12)

When editing this repository, align with the newly implemented behavior below.

- Manual save/export must serialize only committed visible `수집된 자막` rows.
- Pagehide/beforeunload/stop snapshots must persist committed entries only and must not materialize preview-only text.
- Failed stopped-session persistence must retry before destructive continuation and require explicit discard confirmation only after the retry fails.
- Session storage reads must merge IndexedDB and fallback records, while successful IndexedDB writes heal stale fallback copies.
- History view must live-sync `recentCopyLineCount` and `filenamePattern` while the page remains open.
- The in-page `수집된 자막` list must accumulate recent live rows and must not jump-scroll on preview-only updates.
- History now persists session favorites/notes, supports partial copy/export, and supports JSON backup/import with freshest-`updatedAt` conflict resolution.
- Panel and popup now expose runtime capture diagnostics (mode, observer, selector, frame path).
- Local polling change-detection work stays test-first; use the regression scaffold before broadening heuristics.

## Sync Delta (2026-03-13)

When editing this repository, align with the newly implemented behavior below.

- page-exit stopped snapshots now enqueue replay records, and startup replays them before stale running cleanup.
- replay / cleanup summaries are persisted as diagnostics and surfaced in options `저장 복구 상태`.
- session import now sanitizes allow-listed fields and rejects unsupported wrapper versions or invalid timestamps.
- history full-delete confirmation now uses count + preview, and full-library JSON backup uses store-level export helpers.
- popup / history async actions must always leave a user-facing error message when they fail.
- popup의 지속 연결 상태는 상태 안내 줄에, 일회성 성공·정보·오류 결과는 별도 피드백으로 표시합니다.
- options는 저장 기준 상태와 현재 값을 비교해 변경됨·저장 중·저장 완료를 표시하며, 변경이 없을 때 저장을 비활성화합니다.
- options numeric settings now use draft-string validation rather than mutating canonical numbers on every keystroke.

## Sync Delta (2026-03-11)

When editing this repository, align with the current implemented behavior below.

- Destructive actions require user confirmation:
  - history delete
  - clear current in-page session
- History export must pass `filenamePattern` from settings.
- Popup connection strategy is auto-reconnect with bounded backoff.
- Accessibility expectation for dynamic UI:
  - live preview/notice use polite live regions
  - live row stream uses log semantics
- Verification gate for meaningful changes:
  - `npm run check:version`
  - `npm run check:injected`
  - `npm run typecheck`
  - `npm run test`
  - `npm run build` (or `npm run verify`)

## Addendum Closure (2026-03-11)

Current closure status:

- Bridge token verification: completed.
- Frame-forward nonce rotation: completed.
- Unconfirmed fallback consistency: completed.
- Fallback probe backoff + cached frame path: completed.
- Invalidated context shutdown path: completed.
- Offscreen duplicate-create tolerance: completed.
- Subtitle row style-cost tuning: completed.
- Focused regression tests added for probe/bridge paths.

## 2026-03-12 Additional Sync Update

- content -> popup messaging now also includes `POPUP_FEEDBACK`.
- popup command feedback must explicitly surface `OPEN_INPAGE_PANEL` results.
- session import summaries now include `failedCount`.
- supported hosts are fixed to both `assembly.webcast.go.kr` and `webcast.assembly.go.kr`.
- options field exposure is now declared in `settings-fields.ts` and covered by regression tests.

## 2026-03-14 Sync Update

When editing this repository, align with the newly implemented behavior below.

- `startCapture()` must not create an empty persisted `running` session.
- If the current session has no persistable content, `stopCapture()` and reset-before-preserve flows must explicitly remove any existing persisted record for that session id.
- `saveSession()` and `updateRunningSession()` must preserve stored `starred`, `pinnedAt`, and `note` metadata. Only `upsertSessionRecord()` is the explicit overwrite path for those fields.
- page-exit stopped persistence must always queue replay state before sending the background persist request.
- `importSessionRecords()` now follows the same transient IndexedDB fallback policy as normal writes.
- History must use store-level paging through `listSessionsPage({ page, pageSize, starredOnly })`; do not reintroduce full-library preload with an arbitrary cap.
- Session-library writes/deletes/imports/startup cleanup now bump `SESSION_LIBRARY_REVISION_STORAGE_KEY`, and the history page must live-refresh off that signal.
- History detail may load a selected session outside the current page, and same-session refreshes must not clobber a dirty note draft.
- `CAPTURE_STATUS` is now a complete lightweight initial snapshot for popup/options hydration and must include `subtitleCount`, `charCount`, `previewText`, and `recentEntries`; export estimate calculation must remain opt-in.

## 2026-03-16 Sync Update

When editing this repository, align with the newly implemented behavior below.

- `listSessionsPage({ page, pageSize, starredOnly })` now uses store-level paging semantics. When fallback records are absent, the primary path is IndexedDB paging/index based; when fallback records exist, merge fallback records with only the required IndexedDB page/id lookups instead of full IndexedDB preload.
- Session ordering semantics remain fixed as `starred first -> pinnedAt || updatedAt desc -> updatedAt desc -> id`.
- `deleteAllSessions()` now attempts IndexedDB and fallback cleanup independently and may report partial-failure detail even when one backend was cleared successfully.
- `filenamePattern` validation is now strict: only `{date}`, `{time}`, `{committee}` placeholders are supported, forbidden filename characters are rejected in options, invalid stored values sanitize back to default, and export filename generation performs a final safety sanitize.
- In-page `최근 N줄 복사` must now match history semantics and copy from the prepared cumulative session snapshot, not temporary live-row timestamps.
- History long-running actions now keep the existing busy lock for 일반 작업 while full-library `JSON 백업` / `JSON 가져오기` expose dedicated progress + cancel state and only lock the JSON task controls.
- History favorite/note writes must use metadata-only updates against the latest stored session record; do not re-save stale detail snapshots through `upsertSessionRecord()`.
- Full-library backup packaging and JSON import file reads must remain cooperative and abort-aware even for large payloads.

## Sync Delta (2026-04-07)

When editing this repository, align with the newly implemented behavior below.

- `수집된 자막` 목록은 bounded live ledger 와 별개로 세션 전체 누적 committed subtitles 를 보여 주는 뷰입니다. `liveLedgerMaxRows = 300` 은 reconciliation cap 일 뿐 저장/export 기준이 아닙니다.
- 수동 저장 / export 와 pagehide/beforeunload/stop 계열 persistence 는 누적 `수집된 자막` 목록만 source of truth 로 사용하며, fallback preview는 안정 관측 뒤에만 materialize 합니다.
- popup / in-page panel 의 저장 가능 조건은 공통 `hasPersistableContent` 판정으로 통일되며, 이는 committed subtitle 존재 여부만 의미합니다.
- structured row snapshot에서는 stable row만 commit 이 일어나고, 같은 snapshot 안의 unstable row는 preview 전용입니다. raw/container fallback은 안정 관측 정책을 통과한 뒤 fallback entry로 commit 합니다.
- 하늘색 등 불투명 배경이나 background-image highlight 가 남아 있는 `인식 중` 자막은 미확정으로 보고 commit/persist/export 대상에서 제외합니다.
- `listQueuedExitPersistRecords()` 는 storage snapshot + memory snapshot 을 freshness 기준으로 in-place merge 하며, 동시 queue insert 를 잃지 않아야 합니다.
- 회의명 파서는 trailing `|` branding 만 제거하고 날짜 / 회차 / 하이픈 텍스트는 유지해야 합니다.
- subtitle visibility 판정은 `display:none`, `visibility:hidden`, `opacity:0`, zero-rect 를 모두 hidden 으로 간주하는 공통 helper 를 사용합니다.
- history full-library `JSON 백업` / `JSON 가져오기` 는 단계별 진행률과 취소를 지원합니다. import cancel 은 partial completion 을 허용하며 rollback 하지 않습니다.
- Options numeric-field tests now query accessible field names instead of concatenated label+unit strings.

## Sync Delta (2026-04-17)

When editing this repository, align with the newly implemented behavior below.

- running autosave는 committed subtitle이 있을 때만 동작해야 하며, preview-only / keepalive-only 상태로 빈 persisted `running` 세션을 만들면 안 됩니다.
- page-exit queue storage write가 content script에서 실패하면 background가 동일 stopped snapshot에 대해 durable queue write를 한 번 더 시도해야 합니다.
- history 에서 저장하지 않은 메모를 가진 채 새로고침 / `즐겨찾기만 보기` 전환을 하면서 폐기를 확인하면, dirty draft는 실제 저장값으로 즉시 되돌아가야 합니다.

## Sync Delta (2026-04-20)

When editing this repository, align with the newly implemented behavior below.

- subtitle layer activation/read state는 접근 가능한 frame 전체의 `#viewSubtit`, 자막 텍스트, visible control active 상태를 함께 집계합니다. 성공 조건 자체는 계속 `visible && (hasText || controlActive)` 입니다.
- capture diagnostics는 `persistabilityState` 와 `persistabilityHint` 를 포함해야 하며, 허용 상태 집합은 `idle`, `persistable`, `preview_only`, `unstable_only`, `filtered`, `duplicate` 입니다.
- panel notice 우선순위는 `오류/액션 feedback -> 자동 조정/수동 클릭/reset 복구 -> preview-only 정보 -> idle` 순서를 유지해야 합니다. options diagnostics 는 `persistabilityHint` 를 그대로 노출해야 합니다.
- in-page `수집된 자막` 렌더는 최신 `liveLedgerMaxRows = 300` committed entry window 로 제한됩니다. full session history, persistence, copy/export, JSON payload 는 여전히 전체 committed entry 목록을 source of truth 로 사용합니다.
- full-library `JSON 백업` 은 전체 preload 대신 page-wise incremental packaging 을 유지해야 하며, full-library backup/import 는 모두 `25 MiB` 를 초과하면 명시적으로 실패해야 합니다.
- download fallback 은 3단계 경계를 유지해야 합니다. Blob URL 생성 실패 또는 Blob download 실패일 때만 `data:` fallback 으로 내려가고, download 성공 뒤 metadata persist 실패만으로는 재다운로드를 트리거하면 안 됩니다.
- popup 은 현재 window active tab 을 기준으로 재연결하고 `tabs.onActivated` / `tabs.onUpdated` / `tabs.onRemoved` 변화에 반응해야 합니다. diagnostics 는 `tabId` 가 있으면 그 탭을 우선 추적하되, 대상이 사라지거나 unsupported 가 되면 다른 supported assembly tab 으로 fallback 해야 합니다.

## Sync Delta (2026-04-21)

When editing this repository, align with the newly implemented behavior below.

- session import sanitize 는 `sourceUrl` 에 대해 `isSupportedAssemblyUrl()` 검증을 강제하며, 미지원 URL은 항상 빈 문자열로 정규화해야 합니다.
- history `원본 페이지 열기`는 단순 non-empty 값이 아니라 supported assembly URL일 때만 활성화/실행해야 하며, 핸들러에서도 같은 검증을 재수행해야 합니다.
- unconfirmed 필터로 container fallback 이 막힌 경우 `blockedByUnconfirmedFilter` 신호를 유지하고, local polling / top fallback / injected observer 모두 `연속 6회` 차단 시 fallback 을 일시 허용하는 동일 로직을 사용해야 합니다. (인식 중인 줄이 있을 때는 2026-12-22 Sync Delta가 우선한다.)
- unconfirmed 차단 streak 는 자막 텍스트를 성공적으로 다시 읽는 즉시 0으로 리셋해야 하며, neutral miss에서는 기존 streak를 보존해야 합니다.
- container fallback 내부 raw는 비교/복원용으로 비본회의는 `4KB tail cap`, 본회의는 full raw로 보존하고, UI preview는 별도 formatter를 통해 `400자/3줄 tail` 의미론으로만 축약 노출해야 합니다.
- 단일 세션 export 하드 제한은 두지 않으며, runtime message 크기 초과/invalid data URL 계열 실패는 사용자 안내 문구로 매핑해야 합니다.
- frame-forward nonce mismatch 는 즉시 nonce resync 요청과 빠른 top fallback probe를 함께 트리거해 단기 드롭 구간 복구를 우선해야 합니다.

## Sync Delta (2026-04-22)

When editing this repository, align with the newly implemented behavior below.

- content script/panel 은 `https://assembly.webcast.go.kr/main`, `https://assembly.webcast.go.kr/main/`, `https://webcast.assembly.go.kr/main`, `https://webcast.assembly.go.kr/main/`, 각 도메인의 `main/player*` 에서 로드됩니다. 홈(`main`/`main/`)에서는 패널/진단 UI만 바로 보이고, 실제 capture start 는 player 페이지에서만 허용됩니다.
- runtime segmentation threshold(`maxEntriesPerSegment`, `maxCharsPerSegment`, `maxSegmentDurationMinutes`) 는 settings 로 저장되며 options 숫자 필드와 storage sanitize 최소값 정책을 공유합니다.
- options `수집 진단`은 `GET_DIAGNOSTICS_STATUS` 로 연결해 현재 segment threshold 사용량과 TXT/SRT/VTT/JSON 예상 export 크기를 계산해 노출합니다. popup/panel 기본 `CAPTURE_STATUS` 에서는 예상 export 크기를 계산하지 않습니다.
- lineage 전체 보기/export 는 history 와 background 조립 경로를 통해 동작하며, single-session / lineage export 모두 대형 본문을 content 쪽 runtime message 로 직접 보내지 않습니다.
- 매우 큰 export 는 offscreen Blob chunk 경로를 우선 사용하고, lineage export 는 segment별 분할 저장 액션을 제공해야 합니다. `data:` fallback 이 비현실적인 크기에서는 명시적 large-export 오류로 중단해야 합니다.

## Sync Delta (2026-04-27)

When editing this repository, align with the newly implemented behavior below.

- JSON single-session export, backup sanitize, and import clone paths preserve `lineageId` and `segmentNumber`; older JSON without those fields remains importable.
- IndexedDB schema `5` adds a `lineageId` index, and migrations must fill lineage defaults for existing records.
- `listSessionLineageSegments()` should query and hydrate only the target lineage records. Fallback-aware page listing should calculate pages from metadata first and hydrate only the current page.
- Full-library JSON backup downloads must be started from the history page Blob URL helper, not via a large `DOWNLOAD_REQUEST.content` runtime message.
- `GET_DIAGNOSTICS_STATUS` is the only status request that should include TXT/SRT/VTT/JSON export estimates. Popup and panel status snapshots stay lightweight.
- `pendingPreviews` must be dropped from prepared session snapshots and must never be materialized into saved/exported entries.
- Offscreen Blob content chunking must remain surrogate-pair safe.
- Supported home URLs include both `/main` and `/main/` for both Assembly webcast hosts.

## Sync Delta (2026-07-28)

When editing this repository, align with the newly implemented behavior below.

- Auto-start after pipeline start must schedule `captureLifecycleLock.run("start", startCaptureUnlocked)` (fire-and-forget on the same queue). Do not call `startCaptureUnlocked()` outside the lock.
- `saveSession` / `updateRunningSession` run `preserveStoredSessionMetadata` + write inside the same `enqueueSessionWrite(sessionId)` critical section. Nested writes already on that queue must pass `writeSessionRecord(..., { enqueue: false })` to avoid deadlock.
- IndexedDB open failure uses a soft disable with TTL (`INDEXED_DB_DISABLE_TTL_MS`, default 30s) and re-enables for retry; permanent disable is only for explicit/test cases.
- `DOWNLOAD_REQUEST` rejects bodies larger than `DOWNLOAD_REQUEST_MAX_BYTES` (2 MiB). Prefer session/lineage export message types for large payloads.
- CSV export must prefix UTF-8 BOM (`\uFEFF`) and use CRLF line endings for Excel on Korean Windows.
- Permanent extension-context invalidation is only for true `Extension context invalidated` errors. `Receiving end does not exist` / message-port closed are **transient**; `sendRuntimeMessage` retries them and must not shut down capture.
- Segment rollover event queue diagnostic threshold is 128; persist 중 실제 폐기는 `SEGMENT_ROLLOVER_EVENT_QUEUE_SAFETY_MAX` (2048) 에서만 일어난다. Overflow drops oldest events and surfaces a panel notice with dropped counts.
- Export supports `SessionExportOptions.timeRange` (`from`/`to` ISO) on single-session and lineage export; History UI exposes datetime-local range controls.
- Fallback `saveFallbackRecord` rolls memory back if `chrome.storage.local` write fails.
- Invalidation user notice is Korean.
- Session record schema version is `"4"` (not `"3"`).
- Page-world observer `postMessage` uses `location.origin` (not `"*"`). Bridge token still lives in page world via config event; threat model assumes a trusted assembly host.
- Unconfirmed confirmation checks prefer text-bearing descendants (sample limit 96, always include last).
- History page Blob download revokes only on complete/interrupted (or a long safety TTL), not on download start.
- Pipeline merge: speaker channel/color change forces a new entry; fallback mode uses a shorter merge gap.
- Soft multi-tab capture ownership warns when another tab claimed capture recently; does not hard-block.
- In-page panel shadow root uses `mode: "closed"`.

## Sync Delta (2026-08-10)

When editing this repository, align with the newly implemented behavior below.

- Settings: `panelSpeakerHighlightEnabled` (default `false`) controls speaker color strip + A/B badge on in-page panel live rows and History entry cards. In-page panel exposes a compact 「발언자 보기」 toggle that persists via `saveSettings`.
- Settings: `txtExportSpeakerEnabled` (default `false`) includes speaker in TXT / SRT / VTT / clipboard copy prefixes as `[발언자 A] `, and fills MD/CSV speaker cells when enabled. In-page panel exposes 「내보내기·복사」 toggle. JSON single-session export always keeps `speakerColor` / `speakerChannel` for restore.
- TXT / copy / SRT / VTT share `formatSpeakerPrefix` bracket style for speaker text.
- `estimateSessionExportBytes(session, timestamps, speaker)` must account for the speaker option (JSON estimate keeps speaker metadata).
- `readObservedSubtitleRows` splits one `.smi_word` into multiple rows when child spans use different speaker colors (`nodeKey` suffix `#spanId`).
- New entries created after a speaker channel/color boundary set `speakerChanged: true`.
- Panel accent colors pass through `sanitizeSpeakerColorForCss` (hex/rgb/rgba whitelist only).
- Shared speaker label helper: `src/core/exporters/speaker-label.ts`.
- Options tab UI groups: 수집 → 화면·발언자 → 복사·파일 이름 → 내보내기 내용 → 고급 → 프리셋. MD/CSV omit speaker column when export speaker option is off.

## Sync Delta (2026-08-12)

When editing this repository, align with the implementation behavior below. 롤오버 persist 중 실제 폐기는 2048(`SEGMENT_ROLLOVER_EVENT_QUEUE_SAFETY_MAX`).

- Capture diagnostics include `segmentRollover` (`inFlight`, `queueSize`, `queueMax`, `droppedTotal`). Options 수집 진단 UI exposes these fields.
- Segment rollover event queue max default is **128**. Starting a rollover must **not** clear the pending queue (events flush after persist).
- (Superseded 2026-09-09/Round 5) `listQueuedExitPersistRecords` scans durable queue/tombstone keys by prefix to find orphans and resyncs `EXIT_PERSIST_INDEX_STORAGE_KEY`. It uses `chrome.storage.local.getKeys()` when available so fallback bodies are not loaded; otherwise `get(null)` filtered by prefix.
- Background `PERSIST_SESSION_RECORD` / `QUEUE_EXIT_PERSIST_RECORD` reject invalid payloads via `isValidPersistSessionRecordPayload` (id, status, updatedAt, entries array, max entries).
- `normalizeSessionRecord` uses `sanitizeSessionId` + `sanitizeQualityStats` (not shallow qualityStats copy).
- Settings sanitize accepts alias `exportSpeakerEnabled` → `txtExportSpeakerEnabled` when the canonical key is absent.
- Prepared snapshots still drop `pendingPreviews` without materializing them (`session-lifecycle` tests cover committed + pending mix).
- Live mid-stream smoke checklist: `docs/testing/LIVE_CAPTURE_SMOKE_CHECKLIST.md`.

## Sync Delta (2026-08-12 · non-functional)

- In-page panel production shadow remains **closed**. E2E uses host light DOM `data-assembly-*` mirrors and `assembly-subtitle-panel-command` CustomEvent (`PANEL_HOST_COMMAND_EVENT`).
- Tab hidden: polling/observer interval uses `resolvePollingIntervalMs` (×4 when `document.visibilityState === "hidden"`).
- History destructive confirms: accessible dialog in production; Vitest keeps `window.confirm` for spies.
- CI: `.github/workflows/ci.yml` 의 `verify` 잡은 `npm run verify` 와 동일 순서로 검증한다 (스텝별 표시용으로 분리 실행).
- Threat model: `SECURITY.md`. `sharp` is a **devDependency** only.
- Coverage thresholds include `src/core/subtitle-pipeline/**` and `extension-context.ts`.

## Sync Delta (2026-08-18)

When editing this repository, align with the newly implemented behavior below.

- Exit-persist 인덱스는 mutate 큐로 직렬화한다. startup replay 전에 `recoverOrphanedExitPersistRecords()` 로 고아 레코드를 인덱스에 병합한다.
- Auto-start 예약 시 시작 URL 을 캡처하고, lock 턴에서 `shouldRunDeferredCaptureStart` 가 현재 URL·수집 페이지와 다를 때 start 를 건너뛴다.
- 롤오버 이벤트 큐는 persist 중 `SEGMENT_ROLLOVER_EVENT_QUEUE_SAFETY_MAX` (2048) 까지 유지한다. 128은 진단 기준이다.
- Persist/QUEUE 페이로드는 id 128자, 8 MiB, entry 5만 개 상한. 빈 세션 id write 큐는 거부한다.
- `searchSessions` 는 metadata-first 후 필요할 때만 hydrate. startup running cleanup 은 `status` 인덱스를 사용한다.
- lineage `mergeSessionSegments` 는 공통 note 를 보존하고, 다르면 가장 앞 세그먼트 note 를 쓴다.
- Host command 는 `data-assembly-e2e="1"` 일 때만 처리한다.
- `unlimitedStorage` 는 page-exit 복구 큐용 로컬 한도 완화이다.

## Sync Delta (2026-08-18 · 비기능)

- light DOM 자막/상태 미러(`data-assembly-preview` 등)는 `data-assembly-e2e="1"` 일 때만 기록한다. 스모크는 host attach 직후 마커를 켠다.
- SW 명령은 `sender.id === chrome.runtime.id` 만 허용한다. sender.id 부재는 거부.
- in-page 파괴 확인은 History 와 같은 accessible dialog (`src/shared/accessible-confirm.ts`). Vitest 는 `window.confirm`.
- invalidation 타이머 정리는 `runInvalidationTimerCleanup` 고정 목록.
- CI: `test:coverage` 임계, `typecheck:ts6`, `npm audit --omit=dev --audit-level=high`.

## Sync Delta (2026-09-09 · data preservation audit remediation)

Use this delta as the current operational baseline.

- **ISSUE-001 (수집 중 사용자 편집 보존 및 구조적 변경 방어):** autosave 가 유입되더라도 History 에서 수정한 텍스트(`originalText` 보존), 행 메모(`entryNote`), 중요 표시(`highlighted`), 라벨, 발언자를 보존 (`mergeCaptureSnapshotWithStoredEdits`). 수집 중인 세션(`status === "running"` 또는 live ownership 보유)에 대한 삭제·병합·분할 시도는 UI disabled 및 `LIVE_CAPTURE_STRUCTURAL_EDIT_ERROR` 예외로 거부.
- **ISSUE-002 (실행 환경 간 쓰기 직렬화 및 원자적 IDB 갱신):** `navigator.locks.request` (Web Locks API)를 도입하여 History 문서, popup, service worker 간 cross-context 쓰기를 직렬화하고, `writeMutatedSessionRecord`로 IDB `readwrite` 트랜잭션 내부에서 최신 레코드를 읽고 쓰는 원자적 read-modify-write 보장.
- **ISSUE-003 (종료 복구 큐의 durable 레코드 발견 보장):** `listQueuedExitPersistRecords()`에서 인덱스 배열에만 의존하지 않고 storage 전체에서 `assembly-subtitle-exit-persist:*` durable record를 스캔하여 동시 enqueue 경쟁이나 인덱스 누락 상황에서도 고아 레코드를 전수 발견·복구하고 인덱스를 자동 재동기화.
- **ISSUE-004 (자동 분할 중 Stop 시 대기 큐 자막 보존):** `stopCaptureUnlocked()` 시 `queuedSegmentRolloverEvents` 대기 큐를 폐기하지 않고 남은 이벤트를 즉시 drain/commit하여 세션 상태에 반영한 뒤 최종 stopped snapshot 생성.
- **ISSUE-005 (삭제된 세션의 종료 복구 큐 부활 방지):** `markSessionDeleted`, `isSessionDeleted` 및 삭제 tombstone(`assembly-subtitle-deleted-session:*`) 도입. 세션 삭제 시 exit persist queue 정리 및 tombstone 기록으로 startup replay 시 삭제된 세션이 되살아나는 문제 방지.
- **검증 기준:** 70개 테스트 파일 / 389개 단위 테스트 통과, `npm run lint`, `npm run build` 완료.

## Sync Delta (2026-09-17 · 국회 중계 사이트 실측)

When editing this repository, align with the live site observation below. Details: `docs/reference/SITE_COMPATIBILITY_REVIEW_2026-09-17.md`.

- 주 호스트 `assembly.webcast.go.kr` 의 생중계 플레이어는 계속 `main/player.asp?xcode=&xcgcd=` 이다. 기자회견은 `main/pressplayer.asp`.
- 2026-09-17 11:19 KST 개의 중 실측 링크: 외통위 `xcode=48&xcgcd=DCM000048224390101`, 복지위 `xcode=33&xcgcd=DCM000033224390201`. 둘 다 AI 자막 `wss://smiai.webcast.go.kr:8091/aistt/…`.
- 본회의는 `xcode=10` / `xcgcd=DCM000010…` 판별을 유지한다. 당일 본회의 `xsami` 는 `wss://smi-dw.webcast.go.kr/10` 이라 **일반 자막 버튼**(`btn_subtit_def`) 분기다. 상임위는 `smiai` → `btn_subtit_ai`.
- 자막 DOM 계약(`#viewSubtit` / `.incont` / `.smi_word.stxt*` / `#cfe5f7` 미확정 / 화자색 `#237c93`·`#1e1e1e`)은 유지. 셀렉터·manifest 수정 없음.
- `xstat==0` 이면 사이트 플레이어가 홈으로 리다이렉트한다. 개의 전 URL로는 수집하지 않는다.
- 위원회 xcode 재편(재경위 65, 기후노동위 62, 성평등가족위 63 등)은 제목 기반 `committeeName` 이라 수집 로직 변경이 없다.
- 보조 호스트 `webcast.assembly.go.kr` 는 이번에도 DNS NXDOMAIN. 목록은 유지한다.

## Sync Delta (2026-12-22 · 수집 시작 직후 중복 저장)

When editing this repository, align with the newly implemented behavior below. 근거는 `docs/reference/DESKTOP_PARITY.md` §5.3을 참고한다.

- 인식 중인 `.smi_word` 줄이 있으면 container fallback 을 `연속 6회` 규칙으로 풀지 않는다. 확정된 줄 없이 60초(`unconfirmedPendingRowsWaitMs`)가 지나야 풀고, 확정된 줄을 읽으면 다시 막는다. 6회 규칙은 줄 없이 하이라이트만 막을 때 쓴다.
- 허용 여부는 읽는 시점의 인식 중 줄 수까지 보고 정한다(`resolveUnconfirmedFallbackAllowance` → `isUnconfirmedFallbackAllowed`). 첫 줄이 뜨기 전에도 배경이 있는 `#viewSubtit`의 `로딩중..` 때문에 차단 횟수가 쌓이기 때문이다.
- 게이트는 local polling·top fallback·injected observer가 각각 갖고, 수집 시작 때 초기화한다. 데스크톱 `core/unconfirmed_fallback.py`와 같은 규칙이며 `parity/`의 `unconfirmedFallbackGate` 벡터로 검증한다.

<!-- SPECKIT-AGENT-GUIDE:START -->

## Sync Delta (2026-10-05 · UI 간소화)

When editing this repository, align with the newly implemented behavior below.

- 수집 제어 라벨은 패널·popup·스모크 모두 `UI_TEXT.startCapture`(`수집 시작`) / `UI_TEXT.stopCapture`(`수집 종료`) 하나로 통일한다. `자막 모으기`/`멈추기` 문구는 더 쓰지 않는다.
- in-page 패널은 폭 400px, 중첩 카드 없는 단일 면이다. `.hero-card` 는 `flex: 1 1 0` 으로 남는 높이만 차지하고 `수집된 자막` 목록이 내부 스크롤되므로, 조작 버튼(수집 시작/종료·지금 저장·최근 N줄 복사·TXT 저장)은 항상 보인다.
- 패널 자막 행 시각은 `formatRowTime`(HH:MM:SS)만 표시한다. `화면 비우기`·`최신 중요 표시`·`중간 저장 후 새 세션`은 `더보기` 안에 두고, 발언자 토글 2종은 자막 목록 바로 위 한 줄(`.option-row`)에 둔다. mode badge 는 `structured` 일 때 숨긴다.
- popup 은 헤더·요약(회의명, 문장/글자 수, 상태 줄)·수집 버튼·저장/패널 열기·화면 이동 링크만 둔다.
- history 상세는 `메모 · 분류 · 발언자 라벨`과 `시간 범위 · 선택 항목만 내보내기`를 접이식(`.detail-fold`)으로 두고, 내보내기 → 복사 → 검색/선택 → 자막 목록 순서로 배치한다. 미저장 초안이 있으면 메모 영역은 열린 상태를 유지한다.
- `enqueueSessionWrite` 는 `navigator.locks.request` 를 반드시 `locks` 객체에서 직접 호출한다. 메서드를 떼어 호출하면 실제 브라우저에서 `Illegal invocation` 으로 모든 세션 쓰기가 실패한다 (`tests/session-write-queue.test.ts` 회귀 테스트).

## Sync Delta (2026-10-11 · CI 커버리지 보정)

When editing this repository, align with the coverage calibration below.

- 2026-10-11 CI 실패(`Unit tests with coverage`)는 제품 회귀가 아니라 vitest 3→5 측정 방식 변경이다. vitest 3 `coverage.all: true` 는 미로드 파일을 함수·브랜치 1/1 로 집계했고, vitest 5 V8 집계는 같은 파일을 0/N 으로 집계한다.
- `src/content/app/runtime/orchestrator/**` 는 jsdom 단위 테스트로 실행할 수 없는 크롬 런타임 통합 배선이므로 커버리지 측정에서 제외한다 (e2e 스모크 영역: `scripts/extension-smoke.mjs`, `tests/e2e-smoke.mjs`).
- 임계는 vitest 5 실측 기준으로 재보정했다: content 브랜치 65→62, storage 4종 75/75/70/80→73/73/65/77. `src/shared/extension-context.ts` 는 임계 유지 + 회귀 테스트 추가(`tests/extension-context.test.ts`), 쿨다운 헬퍼는 신규 테스트(`tests/autostart-cooldown.test.ts`).
- vitest/coverage 메이저 업그레이드 전에는 반드시 `npm run test:coverage` 로 임계를 재보정하고 `COVERAGE_CALIBRATED_VITEST_MAJOR` 를 갱신한다. `npm run check:coverage-calibration` (CI·`verify` 선행 스텝)이 이를 강제한다.
- 현재 CI·로컬 검증 런타임은 Node 26이다(2026-11-05 갱신). coverage calibration 가드가 CI의 `node-version`, 실행 중 Node major, Vitest major를 대조한다.

## Sync Delta (2026-10-22 · 데스크톱 수집 알고리즘 정합)

When editing this repository, align with the cross-repository parity contract below. Details: `docs/reference/DESKTOP_PARITY.md`.

- 형제 저장소 `korea-assembly-cc`(PySide6 + Selenium 데스크톱)와 수집 알고리즘을 같이 유지한다. 코드 공유 대신 `parity/capture-contract.json`(사이트·DOM·상수·의도적 차이)과 `parity/pipeline-vectors.json`(순수 함수 벡터)을 두 저장소에 같은 내용으로 둔다.
- `tests/parity-contract.test.ts` 가 이 저장소 상수/함수를 계약·벡터와 대조한다. 수집 의미론을 바꾸면 `parity/` 를 먼저 고치고 데스크톱 `tests/test_parity_contract.py` 도 통과하게 맞춘 뒤 `node scripts/check-parity-sync.mjs --write` 로 사본을 맞춘다.
- `npm run check:parity` 는 `verify`·CI 에 포함되며, 형제 저장소(`../korea-assembly-cc` 또는 `KOREA_ASSEMBLY_CC_DIR`)가 없으면 건너뛴다.
- 공백 문자 집합은 계약 `whitespace` 를 따른다. 정규화·compact·결합·fallback raw trim 은 `text-normalizer.ts` 의 `trimSubtitleWhitespace*`/`MULTI_SPACE_RE` 를 쓰고, JS 기본 `trim()` 이나 정규식 공백 클래스를 새로 쓰지 않는다.
- 무작위 차등 검증: 데스크톱 저장소에서 `python scripts/parity_differential.py` (이 저장소 `tests/parity-differential.test.ts` 사용, 환경 변수 없으면 no-op).
- entry 병합 판정은 `src/core/subtitle-pipeline/entry-policy.ts` 의 `shouldMergeIntoLastEntry` 하나로 한다: 화자 channel 경계는 양쪽 모두 `primary`/`secondary` 일 때만, structured/화자 신호가 있는 entry 뒤의 fallback 은 새 entry, fallback 경로 merge gap 은 `mergeGapSeconds × fallbackMergeGapFactor(0.4)`.
- keepalive 는 `applyKeepalive(state, now, raw)` 에 현재 preview raw 를 넘기고, compact raw 가 마지막 entry compact 와 같거나 그것으로 끝날 때만 `endTime` 을 연장한다. 연장되지 않으면 autosave 를 예약하지 않는다.
- `applyPreview` 는 soft resync 직후에만 재추출한다(결과 동일).
- 2026-10-22 실측: 일반 자막(본회의 smi-dw) `p.smi_word` 는 stxt 클래스·id 가 없어 unstable 이고 fallback 안정 관측 경로로 commit 된다. `#viewSubtit > #smiLoading .loadingmsg "로딩중.."` 은 placeholder 필터 대상이다. 셀렉터·화자색·미확정 색 계약은 변하지 않았다.

## Sync Delta (2026-12-22 · UI/UX 전면 점검)

When editing this repository, align with the newly implemented behavior below. 점검 문서는 삭제했으며 필요하면 git 이력의 `UI_UX_IMPROVEMENT_PLAN.md`를 본다.

- 자막 목록 따라가기는 사용자의 scroll 이벤트로만 멈춘다(`followingLatest`). 목록 높이가 바뀌면 ResizeObserver가 바닥을 유지한다. 갱신 시점의 스크롤 위치로 다시 판정하지 않는다. 사이드 패널은 `useFollowLatest`로 같은 규칙을 쓴다.
- 패널 행은 제자리에 있으면 다시 붙이지 않는다(글자 선택·`role="log"` 재낭독 방지).
- `stopped` 라벨은 `종료됨`이다. 경과 시간은 `endedAt`에서 고정하고, 수집 중에는 패널 안 1초 타이머가 갱신한다.
- 패널 안 키 입력은 페이지로 전파하지 않는다. 접기·펼치기는 짝이 되는 버튼으로 포커스를 옮긴다. `host.focus()`는 마지막으로 쓴 패널 버튼으로 이어진다(closed shadow에서 확인 창 닫힌 뒤 포커스 복원용).
- 패널 안내는 두 줄까지 표시한다. `이 회의 기록 열기`는 열 수 있을 때만 보인다. 섹션 줄 수 배지는 일부 행만 보일 때만 표시한다.
- 브라우저 사이드 패널은 높이를 창에 고정하고 목록만 스크롤하며, 수집 시작·종료와 TXT 저장을 제공한다. 탭이 바뀌면 이전 스냅샷을 비우고, 지원하지 않는 탭에서는 `국회 의사중계 열기`를 보인다.
- 확장 페이지 CSS에서 옅은 배경 위 글자는 `--ink-strong`을 쓴다. `--navy-800/900`은 버튼 배경용이라 다크에서 글자색으로 쓰면 대비가 깨진다.
- 공통 확인 창(`accessible-confirm.ts`)은 closed Shadow DOM 안에 그린다. 중계 페이지 CSS에 기대지 않는다.
- Options 저장·추가 결과와 오류는 하단 저장 막대에 표시한다(`showResult`). `기본값으로 되돌리기`는 확인을 거친다. 섹션은 카드 중첩 없이 한 면과 구분선으로 구성한다.
- `panelNarrowEnabled`(기본 `false`)를 켜면 in-page 패널이 320px 폭이 된다. 패널 `더보기`와 Options `화면 · 발언자`에서 같은 설정을 바꾼다.
- History 자막 목록의 복사·병합·분할·삭제·전체 선택 해제 버튼은 선택한 항목이 있을 때만 렌더한다.
- 스토어·README 이미지는 `scripts/generate-promo.mjs`로 만든다. 화면이 바뀌면 다시 생성하고, 자막은 지어낸 예시만 쓴다.

## Sync Delta (2026-12-26 · 감사 Round 6)

When editing this repository, align with the newly implemented behavior below. 근거는 `docs/audits/AUDIT_REMEDIATION.md`의 Round 6 대응을 참고한다.

- 청크 digest(`entry-chunks.ts`)는 entry 의 모든 필드를 포함한다. 필드를 골라 넣지 않는다. 빠진 필드는 저장이 조용히 생략된다. 편집 저장 테스트는 반환값이 아니라 다시 읽은 값으로 확인한다.
- `captureRevision`(스냅샷 순번)과 `removedEntryIds`(History 구조 편집에서 없앤 id)는 내부 표식이다. 저장소 정규화에서 보존하고 JSON 내보내기·백업에서는 뺀다. 저장본보다 앞선 순번의 스냅샷은 쓰지 않는다.
- 종료되어 저장까지 끝난 세션은 패널 내보내기 전에 다시 저장하지 않는다. 패널 중요 표시는 `HIGHLIGHT_SESSION_ENTRY`로 해당 entry 만 바꾼다. 삭제한 기록은 `지금 저장`으로만 복원된다.
- 구조화 수집이 이어지는 동안 새 key 의 줄은 빈 baseline 으로 비교한다(별도 발언). 첫 묶음·fallback 직후만 전체 이력과 비교한다. reset 뒤 재관측은 `findReobservedRowEntry`가 기존 entry 에 연결한다.
- `중간 저장 후 새 세션`은 자동 분할과 같은 대기 큐·이력 승계를 쓴다. 전환 중에는 fallback 확정을 미루고, 페이지 이탈 시 대기 큐를 먼저 현재 세션에 반영한다.

## 1.0.22 저장 복구 및 History 계약

- `captureRevision`과 `captureUpdatedAt`은 내부 수집 순서를 나타낸다. 일반 메타데이터 편집 시각 `updatedAt`과 구분하고 JSON 내보내기·백업에는 포함하지 않는다. 복구 재생과 잠금 안의 재확인은 같은 비교 규칙을 사용한다.
- 종료 큐는 같은 세션 안에서도 수집 리비전·스냅샷 시각별 키를 쓴다. 구버전 세션별 키는 계속 읽는다. 정리는 승인 범위의 키만 삭제하며 메타데이터 편집은 수집본을 승인하지 않는다.
- History 필드 편집은 엔트리 ID와 변경 필드를 최신 저장본에 반영한다. 구조 편집 요청은 화면의 기준 배열을 포함한다. 저장 시 전제가 달라졌으면 최신 기록을 확인하도록 안내한다.
- 전체 백업 파트 다운로드가 중단되면 현재 History 탭에서 같은 파트 묶음을 이어갈 수 있다. 대용량 기록 조각은 25 MiB 파일 제한과 100 MiB 선택 합계 제한을 적용한다.

## Spec Kit / Spec-Driven Development (AI 에이전트 필독)

> 이 블록은 GitHub Spec Kit 활성화 및 기능 명세 작업 결과를 AI 에이전트가 바로 쓰도록 정리한 안내입니다.
> 수정 시 마커 주석을 유지하세요. 스크립트/후속 세션이 이 구간을 갱신합니다.

### 이 저장소 상태

- **프로젝트**: `korea-assembly-cc-chrome`
- **현재 체크아웃** · `.specify/`와 활성 `specs/` 명세가 없다. 명시적으로 요청한 경우에만 초기화 여부를 확인한다.

### 에이전트가 먼저 읽을 파일

1. `.specify/` 및 `.grok/skills` / `.claude/skills` / `.agents/skills` 의 `speckit-*`
2. 기능 작업 시작 시 `/speckit-specify` 로 `specs/00N-...` 생성

### 권장 워크플로 (스킬 / 슬래시 커맨드)

| 단계   | 커맨드 (Grok/Claude 등) | 산출                                                                     |
| ------ | ----------------------- | ------------------------------------------------------------------------ |
| 원칙   | `/speckit-constitution` | `.specify/memory/constitution.md`                                        |
| 명세   | `/speckit-specify`      | `specs/<id>/spec.md`                                                     |
| 계획   | `/speckit-plan`         | `plan.md`, `research.md`, `data-model.md`, `contracts/`, `quickstart.md` |
| 작업   | `/speckit-tasks`        | `tasks.md`                                                               |
| 구현   | `/speckit-implement`    | 코드 (tasks 순서)                                                        |
| 갭점검 | `/speckit-converge`     | `tasks.md` 에 Phase Convergence **append-only**                          |

- Codex skills 모드: `$speckit-specify` 형태일 수 있음
- 스킬 파일: `.grok/skills/speckit-*/SKILL.md`, `.claude/skills/speckit-*/SKILL.md`

### 작업 규칙 (에이전트)

1. **사용자가 Spec Kit을 명시적으로 요청한 경우에만** 활성 `spec.md`·`tasks.md`를 읽고, 없으면 specify→plan→tasks 순으로 만든다. 요청이 없으면 이 절의 Spec Kit 흐름을 적용하지 않는다.
2. **구현은 tasks.md 체크리스트**를 따른다. 완료 시 `- [ ]` → `- [x]`.
3. **`/speckit-converge` 는 tasks.md 를 rewrite 하지 않는다** — 잔여 갭만 하단 Phase 로 append.
4. brownfield 프로젝트는 상당 기능이 이미 있을 수 있다. 중복 구현 전에 코드·`[x]` 태스크를 확인한다.
5. 웹/데스크톱 패리티 등 **out-of-scope Assumptions** 는 새 feature 로 분리하는 것을 선호한다.
6. 기본 integration 은 **grok** 이며, 동일 레포에 claude / codex / agy 스킬도 multi-install 되어 있을 수 있다.

### 관련 링크

- Spec Kit: https://github.com/github/spec-kit
- 로컬 CLI: `specify` (uv tool, 버전은 `specify version`)

<!-- SPECKIT-AGENT-GUIDE:END -->
