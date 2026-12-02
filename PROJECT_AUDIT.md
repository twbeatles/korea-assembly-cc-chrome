# Project Audit

> 대상: `korea-assembly-cc-chrome` (국회 AI 자막 추출기, Manifest V3), 버전 1.0.17
> 기준: 작업 트리(커밋 `463d946` + 미커밋 수정 7개 파일 포함), 감사일 2026-12-02
> 원칙: 코드 수정 없이 리포트만 작성. 반증되지 않은 문제만 이슈로 남김.

## 1. Executive Summary

전반적으로 저장소 계층(dual-backend + Web Locks 직렬화 + tombstone + 종료 큐 replay)과 캡처 파이프라인(fallback commit 게이트, reset grace, rollover 토큰)이 치밀하게 설계되어 있고, 테스트 692개·타입체크가 모두 통과한다. 데이터 영구 유실로 이어지는 경로는 발견하지 못했다.

다만 발견된 무결성 문제는 **삭제의 방향이 아니라 부활의 방향**이다. 캡처 소유권이 브라우저당 단일 슬롯이어서, 두 탭이 서로 다른 세션을 수집할 때 먼저 수집 시작한 탭의 삭제 가드가 무력화되고, 살아있는 탭의 autosave가 삭제된 기록을 되살린다.

- 전체 위험도: **Acceptable (조건부 양호)** — 단일 탭·정상 사용에서는 안전, 다중 탭 삭제 시나리오에서만 문제
- 가장 중요한 문제 3개
  1. 단일 슬롯 소유권 → 탭 간 삭제 가드 우회 + autosave 부활 (High / Confirmed)
  2. Offscreen Blob 요청 무타임아웃 → 대용량 내보내기 무응답 hang 가능 (Medium / Likely)
  3. `deleteAllSessions`의 fail-open + 락 없는 전체 삭제와 동시 autosave 경합 (Medium / Likely)
- 데이터 손상/유실 가능성: 영구 유실 경로는 확인되지 않음. 반대로 **삭제된 기록이 되살아나는 무결성 문제**가 있음.
- 가장 먼저 수정해야 할 영역: `src/content/runtime/capture-ownership.ts`의 소유권 모델(세션별 추적)과 삭제 가드(`deletions.ts`)의 정합성.

## 2. Project Understanding

### 프로젝트 목적

국회 의사중계(`assembly.webcast.go.kr` / `webcast.assembly.go.kr`)의 AI 자막을 실시간 수집·저장·검색·내보내기(TXT/SRT/VTT/JSON/MD/CSV)하는 Chrome 확장. 수집 데이터는 브라우저 로컬에만 저장되며 외부 전송 없음.

### 주요 entrypoint

| 진입점                                | 파일                                                                                                                                    |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| Content script (all frames)           | [content-script.ts](src/content/content-script.ts) → `src/content/app/runtime/*` (orchestrator)                                         |
| Background SW                         | [service-worker.ts](src/background/service-worker.ts) → `service-worker-commands.ts`                                                    |
| In-page 우측 패널                     | [inpage-panel/](src/content/inpage-panel/) (DOM builder + render + styles)                                                              |
| Popup / History / Options / Sidepanel | [popup/](src/popup/), `history.html` + [history/app/](src/history/app/), [options/app/](src/options/app/), [sidepanel/](src/sidepanel/) |
| Offscreen (Blob 생성)                 | [offscreen/main.ts](src/offscreen/main.ts)                                                                                              |
| 주입 옵저버 (page world)              | [injected-observer/](src/content/injected-observer/) (`MutationObserver`)                                                               |

### 핵심 모듈

- `src/core/subtitle-pipeline/` — 순수 파이프라인: `capture → reconcile → preview gate → noise filter → commit/merge`
- `src/core/live-capture.ts` — `normalizeCaptureEvent` (rows 유무로 structured/fallback 판정), live row ledger
- `src/content/app/runtime/orchestrator/runtime-core/` — 상태 bag(`context.ts`) + 15개 도메인 모듈. 공개 진입은 `createContentRuntime` 하나
- `src/storage/session-store/` — IDB(청크 분할 저장) 우선 + `chrome.storage.local` 폴백 + 메모리 폴백. `session-write-queue.ts`로 Web Locks + 인메모리 2중 직렬화
- `src/storage/persist-recovery/` — 종료 큐(`queue.ts`), tombstone(`tombstones.ts`), 진단, startup replay
- `src/background/blob-download-tracker.ts` — SW 재시작 후에도 Blob URL 매핑 복원·직렬 정리

### 데이터 저장 방식

- 세션 레코드: IndexedDB(`sessions` + `entry chunks`, schema v5, `lineageId` 인덱스) 우선, 실패 시 per-session 폴백 키로 우회. 런타임 전체 중단은 open/capability 실패 때만
- 쓰기 순서: 양 백엔드 최신 레코드 비교 → mutator → IDB 트랜잭션 → 성공 시 폴백 복사 best-effort 정리
- 락 순서: `lineage:<id>` → `assembly-session-write:<id>` → `assembly-fallback-library-write` (역방향 중첩 없음 확인)
- 삭제 표식: `markSessionDeleted` tombstone이 종료 큐 부활을 막음 (단, 아래 ISSUE-001의 부활 경로는 tombstone을 우회)

### 외부 의존성

Chrome APIs (`storage.local`, `downloads`, `offscreen`, `scripting`, `sidePanel`, Web Locks), 의사중계 페이지 DOM(구조 변경 시 인식 저하 — README에 명시). 런타임 npm 의존성은 `react`만. 테스트용 `fake-indexeddb`, `jsdom`.

### 핵심 실행 흐름

`Content script → handleTopFrameEvent → normalizeCaptureEvent → analyzeCaptureCommit → commitLiveRow/applyPreview → scheduleRunningPersist → SW PERSIST_SESSION_RECORD → updateRunningSession`

`Stop → stopCaptureUnlocked → queued rollover drain → finalizeSession → persistStoppedSession → (실패 시 종료 큐 적재) → startup replay/closeRunningSessionsOnStartup`

`Export → history/page → SW DOWNLOAD_SESSION_EXPORT → exportSessionData → downloadExportWithFallback → offscreen Blob URL → chrome.downloads (saveAs, uniquify) → tracker revoke`

## 3. Audit Coverage & Limitations

### 실제 확인한 주요 모듈

- 캡처 수신·커밋: `capture-events.ts`(`handleTopFrameEvent`), `subtitle-event-handler.ts`, `polling.ts`, `fallback-commit.ts`, `core/subtitle-pipeline/commit.ts`, `core/live-capture.ts`
- 중지·세그먼트: `session-lifecycle.ts`(`stopCaptureUnlocked`, `resetRuntimeState`, `rollOverRunningSessionSegment`)
- 영속화: `persistence.ts`, `page-exit-persist.ts`, `session-write-queue.ts`, `mutations.ts`, `mutations-internal.ts`(`writeSessionRecordUnlocked` 전문), `deletions.ts`(전문), `startup.ts`(`closeRunningSessionsOnStartup`, `replayQueuedExitPersistRecords`), `persist-recovery/queue.ts`·`tombstones.ts`(전문)
- 소유권: `content/runtime/capture-ownership.ts`(전문), `runtime-core/ownership.ts`, history `useHistoryDetail.ts` 소유권 구독부
- 백그라운드: `service-worker.ts`(전문), `service-worker-commands.ts`(`handleBackgroundCommand`·`downloadExportWithFallback` 전문), `blob-download-tracker.ts`(전문), `offscreen/main.ts`(전문), `shared/chrome-api.ts`, `shared/filename-pattern.ts`, `core/timeline.ts` 파일명부
- 패널 렌더: `inpage-panel/controller/render.ts`, `styles/live.ts`, `panel-host.ts`(메시지 핸들러)

### CodeGraph로 분석한 호출 관계

`codegraph explore` 4회: (1) entrypoint 38 심볼, (2) 캡처·중지·종료큐 flow (`stopCapture → handleTopFrameEvent → commitLiveRow` 경로 확인), (3) 저장소 락·삭제·마이그레이션 36 심볼 (락 순서 `lineage → session → fallback` 및 중첩 방향 확인), (4) 백그라운드·소유권·설정 67 심볼. `saveSession` 호출자 11곳, `deleteSessionLineageUnlocked` 호출 관계, `isLiveCapturingSession` 호출자 4곳을 blast radius로 추적.

### 실행한 테스트

- `npx vitest run`: **97개 파일·692개 테스트 전부 통과** (소요 약 51초)
- `npm run typecheck` (TS7): 통과. Node v26.14.0 / `.nvmrc` 26 일치
- `npx eslint` (변경 7개 파일): 통과. `prettier --check`: 통과

### 확인하지 못한 환경/외부 서비스

- 실제 국회 중계 페이지 DOM에서의 수집 (방송 시간 외·외부망 미접속), 실제 2개 탭 동시 수집 재현, SW 강제 중단 타이밍, 보조 호스트(`webcast.assembly.go.kr`) 도달성, 데스크톱 저장소(`korea-assembly-cc`, 형제 repo 부재로 parity 비교 미실행)

### CodeGraph·분석상의 한계

- CodeGraph 인덱스 기준일 2026-12-01 — 미커밋 수정(알림 깜빡임 완화 7파일)은 직접 읽기+테스트로 보완
- `chrome.*` API 실제 동작(쓰로틀·할당량)은 문서·코드 추론이며 브라우저 재현 없음
- 반증된 항목은 High-Risk에서 제외하고 아래에 근거와 함께 기록

### 반증되어 제외한 후보

- 단일 `deleteSession`의 수집 중 가드 부재: 호출자가 SW `DELETE_SESSION_RECORD` ← 정지 플로우(`persistStoppedSession`)의 빈 세션 정리뿐이라 사용자 도달 불가. 제외
- `PERSIST_SESSION_RECORD` 8MB 상한 vs `storage.local` 할당량: `unlimitedStorage` 권한 보유로 회피. 제외
- 파일명 `..`/구분자: `sanitizeFilenameBasename`이 `\/:*?"<>|` 제거 + Chrome이 다운로드 경로로 제한. 제외 (단,末尾 마침표·제어문자는 §5 gap)
- Offscreen 중복 생성 경합: `already exists` 오류를 잡아내고, 핸들러가 항상 `sendResponse`하므로 교착 없음. 타임아웃만 §4 ISSUE-002로 남김
- 업데이트 시 `closeRunningSessionsOnStartup`이 수집 중 세션을 닫는 문제: 업데이트 시 content script 컨텍스트가 무효화되어 autosave가 중단되므로 되살아나지 않음. 제외

## 4. High-Risk Issues

### [ISSUE-001] 단일 슬롯 소유권으로 인한 탭 간 삭제 가드 우회 + autosave 부활

- **위치:** `src/content/runtime/capture-ownership.ts` (`claimCaptureOwnership`, `isLiveCaptureOwnershipForSession`), `src/content/app/runtime/orchestrator/runtime-core/ownership.ts` (8초 heartbeat), `src/storage/session-store/public-api/deletions.ts` (`throwIfLineageCapturing`, `hasLiveCaptureActivity`), `src/storage/session-store/mutations-internal.ts` (`writeSessionRecordUnlocked`), `src/history/app/hooks/useHistoryDetail.ts` (300~311행)
- **우선순위:** High
- **신뢰도:** Confirmed (코드 흐름 전 구간 확인. 실제 2탭 브라우저 재현은 미실시)
- **문제:** 캡처 소유권이 브라우저당 단일 키(`assembly-subtitle-capture-owner`) 하나다. 탭 B가 수집을 시작하면 스냅샷의 `sessionId`가 탭 B 세션으로 덮어쓴다(`claimCaptureOwnership` 107~112행, 이전 값 병합 없이 교체). 이후 탭 A 세션에 대한 `isLiveCapturingSession(A)`는 `false`가 되어, history 삭제 가드(`captureInProgress`), `deleteSessionLineage`의 `throwIfLineageCapturing`, `deleteAllSessions`의 `hasLiveCaptureActivity`가 모두 탭 A를 "수집 중이 아님"으로 판단한다. 삭제된 뒤에도 탭 A의 autosave(`updateRunningSession` → `writeMutatedSessionRecord`, tombstone 검사 없음)가 같은 id로 다시 저장하여 삭제된 기록이 부활한다. 동일 id의 새 `updatedAt`이 tombstone보다 새로워 `isSessionDeleted`도 통과한다.
- **발생 조건:** 2개 탭에서 서로 다른 세션 수집 + 나중에 소유권을 가져간 세션이 아닌 쪽의 lineage/전체 삭제. 또는 백그라운드 탭의 heartbeat가 20초(`CAPTURE_OWNERSHIP_STALE_MS`) 이상 지연(Chrome 백그라운드 타이머 쓰로틀)되어 단일 탭에서도 가드가 fail-open되는 경우.
- **영향:** 사용자가 명시적으로 삭제한 기록이 수초~수분 내 다시 나타남. `deleteAllSessions`는 락 없이 전체를 비우므로 경합 시 부활이 더 잦음. 영구 유실은 없음.
- **근거:** `claimCaptureOwnership`이 단일 `sessionId`를 덮어씀(전문 확인). 삭제 가드 3곳이 모두 동일 단일 키를 읽음(호출자 추적). 쓰기 경로(`writeSessionRecordUnlocked` 235~337행)에 tombstone 검사가 없음(전문 확인). heartbeat가 남의 소유권을 덮지 않는(138~141행) 비대칭 때문에 먼저 시작한 탭은 소유권을 영원히 되찾지 못함.
- **반증 확인:** 단일 탭에서는 스냅샷 `sessionId`가 일치하여 가드가 동작함. `updateSessionContent`의 구조 편집 가드는 `liveByOwnership`을 확인하지만 entry 추가 autosave는 막지 못함. Web Locks는 탭 간 쓰기 직렬화만 할 뿐 삭제-수집 경합을 막지 못함. 어느 것도 다중 세션 조건을 막지 못함.
- **호출/영향 범위:** `claimCaptureOwnershipForStart` ← `startCaptureUnlocked` ← 패널/팝업 수집 시작. `isLiveCapturingSession` ← `deletions.ts`(2곳) + `mutations.ts`(`updateSessionContent`) + history UI 가드. 영향 모듈: history 삭제 UX, 종료 큐(`clearQueuedExitPersistRecord`는 삭제 시 정리되나 부활 시 재생성), 세션 라이브러리 revision(부활 시 bump으로 새로고침 루프 가능).
- **권장 수정 방향:** 소유권을 `record<ownerId, {sessionIds[], updatedAt}>` 형태로 다중 세션 추적하거나, 삭제 가드를 소유권이 아닌 persisted `status === "running"` + 활성 heartbeat의 합집합으로 판정. 쓰기 경로에 tombstone 검사를 추가하되 CLAUDE.md에 명시된 "백업 복원은 부활이 의도된 동작"과 구분하기 위해 `updateRunningSession`에만 `isSessionDeleted(id)` 검사를 넣고, 복원 경로(`importSessionRecords`, replay)는 현행 유지.
- **필요한 회귀 테스트:** (a) 탭 A(세션 X)·탭 B(세션 Y) 순서로 claim 후 `isLiveCapturingSession(X) === true` 유지. (b) tombstone 존재 + autosave 재저장 시 `updateRunningSession` 거부. (c) 20초 stale 스냅샷에서 `deleteSessionLineage`가 persisted running 상태를 보고 차단.

### [ISSUE-002] Offscreen Blob 요청 무타임아웃으로 대용량 내보내기가 무응답 상태에 빠질 수 있음

- **위치:** `src/background/service-worker.ts` (`ensureOffscreenDocument`, `requestBlobUrl`, `sendOffscreenMessage`), `src/background/service-worker-commands.ts` (`downloadExportWithFallback` 77~138행)
- **우선순위:** Medium
- **신뢰도:** Likely (타임아웃 부재는 코드로 확정, hang 유발 조건은 좁음)
- **문제:** `requestBlobUrl → sendOffscreenMessage(chrome.runtime.sendMessage 콜백)` 체인에 타임아웃이 전혀 없다. offscreen 문서가 로드되었으나 응답하지 않는 상태(스크립트 import 도중 hang, SW 재시작 직후 일시적 무응답)에서는 promise가 영원히 pending되고, 내보내기 버튼은 에러 없이 멈춘 것처럼 보인다. `downloadExportWithFallback`의 catch 기반 폴백(data URL ≤2MB)은 reject될 때만 동작하므로 hang에는 소용없다.
- **발생 조건:** 대용량 세션 내보내기 중 offscreen 문서 비정상 상태. 정상 상태에서는 발생하지 않음.
- **영향:** 내보내기 실패가 사용자에게 전달되지 않음. 데이터 손상은 없음(원본 세션은 그대로). 재시도하면 대개 성공.
- **근거:** `sendOffscreenMessage`·`downloadByUrl`의 `callbackPromise`에 타이머 없음(전문 확인). offscreen 핸들러는 정상 시 항상 응답하므로 hang 조건은 문서 로드 실패 타이밍으로 한정.
- **반증 확인:** `ensureOffscreenDocument`의 `getContexts` 검사와 `already exists` 허용, offscreen 핸들러의 try/catch 응답 보장은 확인했으나, 응답 자체가 오지 않는 경우를 구제하지 못함. `DATA_URL_FALLBACK_MAX_BYTES` 상한은 대용량에서 폴백을 막으므로 이 경로의 유일한 탈출구가 없음.
- **호출/영향 범위:** `downloadExport` ← `DOWNLOAD_REQUEST`·`DOWNLOAD_SESSION_EXPORT`·`DOWNLOAD_SESSION_LINEAGE_EXPORT` ← 패널/history 내보내기. 영향은 내보내기 UX에 국한.
- **권장 수정 방향:** `sendOffscreenMessage`에 10~15초 타임아웃 + 타임아웃 시 offscreen 문서 재생성 1회 후 재시도, 그래도 실패하면 명시적 오류(`"내보내기 준비 시간이 초과되었습니다. 다시 시도하세요"`) 반환.
- **필요한 회귀 테스트:** (a) offscreen 무응답 stub에서 내보내기가 타임아웃 후 규정 오류로 종료. (b) 2MB 초과 본문 + Blob 실패 시 규정 오류 메시지(현재 동작 유지). (c) 타임아웃 후 재시도 성공 시 Blob URL revoke 확인.

### [ISSUE-003] `deleteAllSessions`의 fail-open 판정 + 무락 전체 삭제와 autosave 경합

- **위치:** `src/storage/session-store/public-api/deletions.ts` (`hasLiveCaptureActivity` 263~297행, `deleteAllSessions` 299~356행)
- **우선순위:** Medium
- **신뢰도:** Likely (경합 윈도우는 좁으나 구조적으로 열려 있음)
- **문제:** 두 가지가 겹친다. (1) `hasLiveCaptureActivity`는 저장소 조회 실패를 모두 catch 후 `false`로 무시하므로, IDB·fallback 조회가 동시에 실패하면 수집 중에도 전체 삭제를 허용한다(fail-open). (2) 전체 삭제는 세션별 락을 잡지 않고 `clear()`하므로, 삭제 직후 살아있는 탭의 autosave(`updateRunningSession`)가 동일 id를 다시 쓴다. ISSUE-001의 소유권 stale 조건과 결합되면 단일 백그라운드 탭에서도 발생한다.
- **발생 조건:** 저장소 일시 장애 + 수집 중 전체 삭제, 또는 heartbeat stale(20초+) 탭의 수집 중 전체 삭제.
- **영향:** 삭제된 세션 일부 부활. 영구 유실 없음.
- **근거:** catch 후 주석 "소유권 조회 실패는 삭제 차단 사유가 아니다"·"저장소 조회 실패는 삭제 차단 사유가 아니다"(전문 확인). `deleteAllSessions` 내 `enqueueSessionWrite` 부재(전문 확인).
- **반증 확인:** 정상 상태에서는 소유권 스냅샷(8초 heartbeat)과 persisted `running` 상태 이중 검사로 차단됨. `deleteSessionLineage`의 3회 재조회 루프는 lineage 경로에만 있고 전체 삭제에는 없음.
- **호출/영향 범위:** history 전체 삭제 UI ← `deleteAllSessions`. 경합 상대는 모든 `updateRunningSession` 호출자(autosave, SW persist).
- **권장 수정 방향:** 전체 삭제 시작 시 `assembly-fallback-library-write` + 전역 삭제 마커를 잡고, 삭제 완료 후 마커 해제 전까지의 autosave를 해당 탭이 감지하면 "삭제 후 새로 수집된 내용"으로 신규 세션 분기. 또는 삭제 범위를 시작한 시점의 id 집합으로 고정하고 완료 후 잔여 running을 보고.
- **필요한 회귀 테스트:** (a) 저장소 조회 실패 주입 시 전체 삭제가 차단 또는 명시 경고. (b) 삭제-autosave 동시 실행 시 부활 없음(신규 분기 또는 차단 중 하나).

## 5. Potential Functional Gaps

- **Likely Gap — 파일명末尾 마침표·제어문자 미제거:** `sanitizeFilenameBasename`은 `\/:*?"<>|`만 제거한다. 위원회명(`document.title` 유래)이 줄바꿈·탭·末尾 마침표로 끝나면 Chrome이 파일명을 변형하거나 다운로드를 거부할 수 있다. 영향은 내보내기 실패 1회에 그치며 재시도·개명으로 회피 가능.
- **Likely Gap — SW 왕복 무타임아웃:** `sendRuntimeMessage`는 재시도(2회·80ms backoff)는 있으나 전체 타임아웃이 없다. startup replay 대량 처리 중 `PERSIST_SESSION_RECORD` 응답이 장시간 지연되면 중지 플로우가 멈춘 것처럼 보인다. 추정 빈도는 낮음.
- **추정 — 영구 실패 종료 큐의 무한 재시도:** `replayQueuedExitPersistRecords`는 실패 항목을 매 startup마다 재시도하고 dead-letter·백오프가 없다. IDB 영구 장애 시 fallback 경로가 성공하므로 실제로 무한 루프에 빠질 조건은 좁다.
- **추정 — 전체 저장소 `get(null)` 스캔 비용:** `listQueuedExitPersistRecords`·`clearFallbackRecords`가 `chrome.storage.local.get(null)` 전체 스캔을 한다. 세션 수백 개 규모에서 startup·전체삭제가 느려질 수 있으나 기능 오류는 아니다.
- **Confirmed Gap — 다중 탭 소유권 경고의 단일 세션 표시:** history는 `liveCaptureSessionId` 하나만 추적하므로(§4 ISSUE-001과 동근), 두 번째 이후 수집 탭의 세션은 "수집 중" 표시·가드에서 누락된다. `deleteSessionLineage`의 out-of-scope 세션은 보호받지 못한다.

## 6. Documentation Mismatches

확인한 범위(버전 표기, 권한표, 저장·삭제·백업·복원 의미론, 락 순서, tombstone 의도 동작)에서는 README/CLAUDE.md와 실제 구현의 불일치를 발견하지 못했다.

- 버전: README·`manifest.json`·`package.json` 모두 1.0.17
- CLAUDE.md §7.2의 "IDB 트랜잭션 안에서 Chrome storage를 await하지 않는다" → `writeSessionRecordUnlocked`가 트랜잭션 전에 fallback을 읽음. 일치
- CLAUDE.md §8의 락 순서 `lineage → session → fallback`, "백업 복원의 부활은 의도된 동작" → 코드와 일치
- README의 "여러 탭 동시 수집 시 기록이 둘로 나뉠 수 있음" → 세션 id가 탭별(`createResetSessionState`)로 분리되므로 기술적으로 정확
- 단, README의 다중 탭 안내가 "기록 분리"만 언급하고 **삭제 가드가 다른 탭 세션에는 동작하지 않는 점**은 언급하지 않는다. ISSUE-001 수정 시 문서도 함께 갱신할 것.

## 7. Recommended Fix Plan

### Phase 1 — Immediate

1. ISSUE-001: 소유권 다중 세션 추적 + `updateRunningSession`의 tombstone 검사 + 삭제 가드 보완. 영향이 삭제 UX·저장소 전반이므로 가장 먼저.
2. ISSUE-003: `deleteAllSessions` 경합 해소 (삭제 범위 고정 또는 삭제 마커). ISSUE-001과 같은 PR에서 처리 권장.

### Phase 2 — Stability

3. ISSUE-002: offscreen/SW 왕복 타임아웃 + 사용자 facing 오류 메시지.
4. 파일명 sanitize 강화 (末尾 마침표·공백, 제어문자 제거) — `sanitizeFilenameBasename` 1곳 수정으로 해결.
5. 종료 큐 dead-letter(예: 3회 실패 시 진단에 고정하고 재시도 중단).

### Phase 3 — Structural

6. history `liveCaptureSessionId` 단일 추적 → 다중 세션 집합으로 확장 (`useHistoryDetail`).
7. `listQueuedExitPersistRecords`·`clearFallbackRecords`의 전체 스캔을 인덱스 기반으로 축소.
8. 종료 큐·tombstone·ownership의 교차 조건을 명시한 상태 전이 다이어그램을 CLAUDE.md에 추가 (지식 소실 방지).

실제 코드는 수정하지 않는다.

## 8. Test Recommendations

- **Unit — 다중 세션 소유권:** 탭 A(X)·탭 B(Y) 순서 claim 후 `isLiveCaptureOwnershipForSession(snapshot, X) === true` 유지. 입력: 두 claim + `now` 고정. 기대: 둘 다 live.
- **Unit — tombstone 쓰기 거부:** `markSessionDeleted(X)` 후 `updateRunningSession(X 레코드)` 호출 시 거부 오류. 기대: `SessionStoreMutationError` 또는 규정 메시지. 단, `saveSession`·import·replay 경로는 부활 허용(의도된 동작)임을 별도 테스트로 고정.
- **Integration — 삭제-autosave 경합:** `deleteSessionLineage(X)`와 `updateRunningSession(X)`를 `Promise.all`로 동시 실행. 기대: 삭제 성공 시 X 부재, 또는 삭제 차단 오류 중 하나 (부활 금지).
- **Integration — 종료 큐 replay 순서:** 오래된 stopped 큐 + 최신 running persisted 상태에서 replay. 기대: `skippedCount 1`, 기존 running 유지, 큐 정리.
- **End-to-End — 내보내기 타임아웃:** offscreen 무응답 stub + 5MB 세션 내보내기. 기대: 타임아웃 내 규정 오류 반환, 원본 세션 무결성.
- **Concurrency — heartbeat stale:** `updatedAt`을 21초 전으로 고정한 스냅샷에서 `deleteAllSessions` 시도. 기대: persisted running 존재 시 차단.
- **Regression — 파일명:** 위원회명 `"제1소위.\n"` 입력 시 `buildExportFilename` 결과가 `..`·개행 없이 유효. 기대: `"..._.txt"` 형태가 아닌 정제된 basename.
- **Platform-specific:** Windows에서末尾 마침표·예약어(`CON`, `PRN`, `AUX`, `NUL`)가 포함된 위원회명의 내보내기. 기대: 실패 없이 정제된 파일명.

단순 "테스트 추가"가 아니라 위 입력·기대 결과를 그대로 테스트로 옮길 수 있다.

## 9. Final Assessment

- **Functional Correctness:** Acceptable — 단일 탭 핵심 흐름(수집→커밋→저장→내보내기→복구)은 견고. 다중 탭 삭제 시나리오에서만 무결성 결함.
- **Runtime Stability:** Good — 폴백 계층(IDB→storage→메모리), Web Locks 직렬화, 종료 큐 replay, SW 재시작 대응이 갖춰져 있음. 무타임아웃 2곳이 유일한 hang 리스크.
- **Data Integrity:** Needs Work — 영구 유실은 없으나 삭제 후 부활(ISSUE-001/003)이 사용자 의도를 깨뜨림. tombstone이 쓰기 경로에서 강제되지 않는 것이 근본 원인.
- **Error Resilience:** Good — 경계 검증(`isValidPersistSessionRecordPayload`, 8MB/2MB 상한), 외부 발신자 거부, 실패 진단(`lastQueueWriteError` 등 phase별 기록)이 충실.
- **Cross-platform Robustness:** Acceptable — CSV BOM·UTF-8 처리 양호. 파일명末尾 마침표·제어문자, Windows 예약어 미대응이 남음.
- **Test Confidence:** Good — 97파일·692테스트 전부 통과, 타입체크·린트 통과. 다중 탭 소유권·삭제 경합에 대한 테스트만 비어 있음.

**실제로 먼저 수정할 문제 3개:**

1. 단일 슬롯 소유권의 다중 세션 추적 + `updateRunningSession` tombstone 검사 (ISSUE-001)
2. `deleteAllSessions` 경합 해소 — ISSUE-001과 같은 PR (ISSUE-003)
3. Offscreen/SW 왕복 타임아웃 + 명시적 내보내기 오류 (ISSUE-002)

## 10. Follow-up (2026-12-02 구현)

위 1~9절의 제안은 감사 이후 모두 구현되었다(인덱스 기반 큐 조회 1건은 기존 테스트와 충돌하여 제외, 사유 아래 참고).

- ISSUE-001: 소유권 스냅샷에 세션별 heartbeat 맵(`sessions`) 추가, heartbeat 병합, 세션 단위 release. history는 `resolveLiveCaptureSessionIds` 집합으로 판정.
- ISSUE-001b: `updateRunningSession`이 백엔드 부재 + tombstone 조건에서 거부. `saveSession`/import/replay 부활은 의도된 동작으로 유지.
- ISSUE-003: `deleteAllSessions` 범위 고정 + 범위 tombstone + 사후 검증(잔여/신규 running 보고).
- ISSUE-002: `withTimeout` + `BLOB_REQUEST_TIMEOUT_MS`(15초)를 Blob 요청·offscreen 메시지에 적용, 기존 data URL 폴백 규칙 유지.
- 파일명 sanitize에 제어문자·末尾 마침표/공백 제거 추가.
- 종료 큐 dead-letter: 3회 연속 실패 시 재시도 중단, 항목 보존, `lastReplayDeadLetterSessionIds` 진단 + 옵션 화면 노출.
- 적용하지 않은 항목: 큐 전체 스캔의 인덱스 기반 축소 — 기존 테스트(공유 인덱스에 없어도 durable 레코드 노출)가 전체 스캔 동작을 명시하므로 현행 유지.
- 문서: README 다중 탭 삭제 안내, CLAUDE.md §8 동작 규칙 + §8.1 상태 전이 추가.
- 검증: 전체 테스트·타입체크·린트·prettier 통과.
