# Project Audit — 기능 구현 · 런타임 안정성 (Round 3)

> 대상: `korea-assembly-cc-chrome` 1.0.18 (Manifest V3 Chrome 확장), 기준 커밋 `c0d608f`
> 감사일: 2026-12-10 (Asia/Seoul). 아래 발견 사항과 검증 수치는 수정 전 기준 커밋을 설명한다. 후속 구현과 검증 결과는 [Round 3 대응 기록](AUDIT_REMEDIATION.md#round-3-대응)에서 확인할 수 있다.
> 이전 감사: 2026-11-05 · 2026-12-02 감사 본문은 git 이력에 보존되어 있다(`git show c0d608f:PROJECT_AUDIT.md`). 그 결과 수정 내역은 [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md)와 [PROJECT_AUDIT_ROUND2.md](PROJECT_AUDIT_ROUND2.md)에 있다. 이 문서는 1.0.18에서 **새로 확인했거나 아직 남은 문제**만 이슈로 다룬다.

## 1. Executive Summary

전체 상태는 **양호 (Acceptable)**, 잔여 위험도는 **Medium**이다. Critical 결함과 사용자가 모르게 데이터를 잃는 경로는 확인하지 못했다. 단위 테스트 705개, 타입체크(TS7), ESLint, Prettier가 모두 통과했다.

1.0.18의 삭제 가드·tombstone·타임아웃 수정 자체는 의도대로 동작한다. 다만 수정 과정에서 생긴 결함 1건과 가드의 빈틈 3건을 확인했다.

| ID        | 제목                                                                                                    | 심각도 | 우선순위 | 신뢰도                                       |
| --------- | ------------------------------------------------------------------------------------------------------- | ------ | -------- | -------------------------------------------- |
| ISSUE-001 | 새 running 세션의 첫 autosave가 IDB 트랜잭션 안에서 Chrome storage를 await해 항상 폴백 저장소로 우회    | Low    | P1       | Confirmed                                    |
| ISSUE-002 | 회의(lineage) 삭제 가드가 persisted `running`을 보지 않아, heartbeat가 지연되면 수집 중인 회의가 삭제됨 | Medium | P1       | Confirmed (가드 경로) · 트리거 빈도는 미측정 |
| ISSUE-003 | 비정상 종료로 남은 `running` 기록이 브라우저 재시작 전까지 전체 삭제·구조 편집을 막음                   | Medium | P2       | Likely                                       |
| ISSUE-004 | 사용자 지정 분할 임계값에 상한이 없어, SW 저장 상한(8 MiB·5만 entry)을 넘으면 모든 저장이 거부됨        | Low    | P3       | Likely                                       |
| ISSUE-005 | `deleteAllSessions`가 범위 고정 이후 생긴 기록까지 `clear()`로 지움 (주석·사후 검증과 불일치)           | Low    | P3       | Likely                                       |

**데이터 손상 가능성:** 레코드 구조가 깨지는 경로는 확인하지 못했다. 현실적인 위험은 ISSUE-002다. 수집 중인 회의를 사용자가 확인 대화상자를 거쳐 삭제할 수 있고, 그러면 이전 세그먼트는 영구 삭제되며 진행 중 세그먼트는 수집 종료 시 단독 기록으로 되살아난다. 의도와 다른 부분 상태가 남는 셈이다. ISSUE-001은 데이터 유실 없이 다음 autosave에서 자동 복구된다.

## 2. Project Understanding

- **목적:** 국회 의사중계(`assembly.webcast.go.kr`, 보조 `webcast.assembly.go.kr`)의 AI 자막을 실시간으로 수집하고, 로컬에 저장·검색·편집하며 TXT/SRT/VTT/JSON/MD/CSV로 내보낸다. 외부 서버로 전송하지 않는다.
- **구조:** Vite + `@crxjs` + React + TypeScript. 런타임 npm 의존성은 `react`/`react-dom`뿐이다.
  - Content script(all frames): `content-script.ts` → `app/runtime/orchestrator/runtime-core/*`. 상태 bag `ctx`와 15개 도메인 모듈로 구성된다.
  - Page world observer: `injected-observer/*`. `MutationObserver`가 토큰이 붙은 `postMessage`로 content script에 이벤트를 넘긴다.
  - Service worker: `service-worker.ts`, `service-worker-commands.ts`. 명령 분기, persist, export, offscreen Blob, startup 복구를 맡는다.
  - UI: in-page 패널(closed shadow), popup, history, options, sidepanel.
- **핵심 실행 흐름 (확인한 경로)**
  - 수집: `observer/polling → bindBridgeMessages(token·nonce 검증) → handleTopFrameEvent → normalizeCaptureEvent → structured commit 또는 fallback commit gate → ctx.state → scheduleRunningPersist → SW PERSIST_SESSION_RECORD(isValidPersistSessionRecordPayload) → updateRunningSession → writeMutatedSessionRecord(Web Lock) → IDB 트랜잭션 / 실패 시 chrome.storage 폴백`
  - 종료: `stopCaptureUnlocked → 대기 이벤트 drain → finalizeSession → releaseCaptureOwnership → persistStoppedSession(saveSession) → 실패 시 failed guard + 종료 큐 → startup replay(dead-letter 3회)`
  - 분할: `commit → resolveRuntimeSessionSegmentationReason → rollOverRunningSessionSegment(token) → saved persist → 새 세그먼트 상태`. 진행 중 도착한 이벤트는 큐(최대 2048)에 쌓였다가 flush된다.
  - 삭제: `history → deleteSessionLineage(lineage 락 → 세션 락) / deleteAllSessions(가드 → 범위 고정 → clear → tombstone → 사후 검증)`
  - 내보내기: `history/패널 → DOWNLOAD_SESSION(_LINEAGE)_EXPORT → exportSessionData → offscreen Blob URL(15초 타임아웃) → chrome.downloads(saveAs) → blob tracker revoke`. 실패하면 2 MiB 이하만 data URL로 내보낸다.
- **저장 방식:** IndexedDB(schema 5, `sessions` + entry chunk store, `lineageId`·`status` 인덱스)를 우선 쓰고, 실패하면 `chrome.storage.local`의 세션별 폴백 키, 그다음 메모리로 내려간다. 잠금 순서는 `lineage:<id>` → `assembly-session-write:<id>` → `assembly-fallback-library-write`이고 Web Locks와 인메모리 큐를 함께 쓴다. 종료 큐·tombstone·소유권 스냅샷·설정은 모두 `chrome.storage.local`에 둔다.
- **외부 의존성:** Chrome API(storage, downloads, offscreen, scripting, sidePanel, tabs), Web Locks, 의사중계 페이지 DOM(`#viewSubtit` 계약), 형제 저장소 `korea-assembly-cc`(parity 계약, 선택 사항).

## 3. Audit Coverage & Limitations

**읽은 문서·설정:** README, AGENTS.md, CLAUDE.md, 이전 감사 3종, `package.json`, `vitest.config.ts`, `.gitignore`, `manifest.json` 버전 필드. GEMINI.md는 CLAUDE.md와 같은 계열의 에이전트 컨텍스트로 보고 개요만 확인했다.

**직접 검토한 코드 (전문 또는 해당 함수 전체)**

- 저장소: `public-api/deletions.ts`(전문), `public-api/mutations.ts`(`saveSession`·`updateRunningSession`·구조 편집 가드), `mutations-internal.ts`(`writeSessionRecordUnlocked`·`writeFallbackWithMutator`), `idb/database.ts`(`withSessionStoresTransaction`·`tryIndexedDb`), `public-api/startup.ts`(`replayQueuedExitPersistRecords`·`closeRunningSessionsOnStartup`), `persist-recovery/tombstones.ts`, `fallback/storage.ts`(`clearFallbackRecords`), `public-api/import-export.ts`(`importSessionRecords` 앞부분)
- 소유권: `content/runtime/capture-ownership.ts`(전문), `runtime-core/ownership.ts`(전문)
- 캡처·생명주기: `runtime-core/session-lifecycle.ts`(90–509행), `runtime-core/persistence.ts`, `runtime-core/fallback-commit.ts`(`commitFallbackCandidate`), `runtime-core/capture-events.ts`(`handleTopFrameEvent` 앞부분, 큐/flush), `runtime-core/bindings.ts`(`bindBridgeMessages`), `frame-coordinator.ts`, `segment-rollover.ts`, `subtitle-pipeline/lifecycle.ts`
- 백그라운드: `service-worker-commands.ts`(전문), `service-worker.ts`(offscreen·download·startup 부분), `blob-download-tracker.ts`
- 설정: `settings-store.ts`(`sanitizeInteger`·`resolveSegmentThresholds`), `options/app/settings-helpers.ts`(`getFieldMin`), `segmentation-policy.ts`
- History: `useHistoryDetail.ts`(`captureInProgress`), `useHistoryLibrary.ts`(`handleDelete`·`handleDeleteChecked`), `SessionDetailPanel.tsx`(삭제 버튼 gating)

**분석 도구**

- CodeGraph MCP `codegraph_explore` 5회. 확인한 대상은 startup 복구 흐름, `writeMutatedSessionRecord → writeSessionRecordUnlocked → withSessionStoresTransaction` 호출 경로와 blast radius(`writeMutatedSessionRecord` 호출자 9곳, `isSessionDeleted` 7곳), autosave 스케줄, 분할·fallback commit 경로다.
- **한계:** 인덱스가 이전 추출 엔진(CodeGraph v1.6.4, extraction 29)으로 만들어져 실행 엔진(v1.6.7)보다 오래됐다. 반환 소스는 디스크에서 다시 읽은 현재 코드지만, 일부 심볼(`runStartupRecovery` 등 질의어)은 인덱스에 없었다. 누락분은 `grep`/`sed` 직접 열람으로 보완했다. 인덱스는 재생성하지 않았다.

**실행한 검증**

| 명령                                          | 결과                                                                                                      |
| --------------------------------------------- | --------------------------------------------------------------------------------------------------------- |
| `npx vitest run`                              | **97 files / 705 tests 통과** (41.6초). stderr는 장애 주입 테스트의 예상 로그뿐이고 unhandled rejection 0 |
| `npm run typecheck` (TS7)                     | 통과                                                                                                      |
| `npx eslint .`                                | 통과                                                                                                      |
| `npx prettier --check .`                      | 통과                                                                                                      |
| 임시 재현 테스트 (`tests/` 아래 작성 후 삭제) | ISSUE-001·002·003 재현 (§4 근거 참조). 실행 후 파일을 삭제했고 작업 트리는 clean으로 복귀                 |

**실행하지 않은 검증:** `npm run test:coverage`, `typecheck:ts6`, `npm audit`, `npm run build`, 확장 E2E 스모크(`verify:e2e`, `test:e2e:extension`), 형제 저장소 parity 검사. 실제 국회 중계 페이지, 실제 Chrome의 백그라운드 타이머 쓰로틀링, 렌더러 크래시, macOS·Linux도 확인하지 않았다. 재현 테스트는 jsdom + `fake-indexeddb` + Chrome storage mock 환경이며 실제 브라우저 실행이 아니다.

**반증되어 제외한 후보**

- _분할 중 fallback 타이머 commit 유실:_ `commitFallbackCandidate`는 `segmentRolloverInFlight`를 확인하지 않는다. 하지만 기존 세그먼트가 여전히 임계값을 넘으므로 새 commit은 새 토큰으로 두 번째 롤오버를 일으키고, 첫 롤오버는 토큰 불일치로 상태를 바꾸지 않는다. 그 entry는 두 번째 saved snapshot에 포함되므로 유실이 없다.
- _offscreen 15초 타임아웃이 대용량 export를 오판:_ 전체 본문을 메시지 1건으로 보내며, 64 MiB 메시지 한도와 오류 매핑은 이미 문서화되어 있다. 현실적인 크기에서 15초를 넘는 근거를 찾지 못했다.
- _외부 페이지의 SW 명령 위조:_ `isMessageFromOwnExtension`이 `sender.id`를 확인하고 `externally_connectable`도 없다. 프레임 전달은 nonce와 동일 origin `postMessage`를 쓴다. 페이지 world 토큰 노출은 `SECURITY.md`의 위협 모델(신뢰 호스트)대로다.
- _HTML 주입:_ `src`에 `innerHTML`·`dangerouslySetInnerHTML`·`eval` 사용이 없다.
- _import의 running 부활, `sourceUrl` 주입:_ `normalizeImportedSessionStatus`와 allow-list sanitize로 처리된다 (기존 테스트 존재).

## 4. Findings

### [ISSUE-001] 새 running 세션의 첫 autosave가 IDB 트랜잭션 안에서 Chrome storage를 await해 폴백 저장소로 우회된다

- **위치:** [mutations.ts:198-228](src/storage/session-store/public-api/mutations.ts#L198-L228) `updateRunningSession`의 mutator(212–214행 `await isSessionDeleted(sessionId)`), [mutations-internal.ts:262-286](src/storage/session-store/mutations-internal.ts#L262-L286) `writeSessionRecordUnlocked`(277행 `await mutate(latest)`가 `readwrite` 트랜잭션 안에서 실행됨), [tombstones.ts:36-75](src/storage/persist-recovery/tombstones.ts#L36-L75)(60행 `chrome.storage.local.get`)
- **심각도 및 우선순위:** Low / **P1**. 영향은 작지만 모든 수집 세션의 hot path이고 문서화된 불변식을 어긴다. 수정도 간단하다.
- **신뢰도:** Confirmed (재현 테스트)
- **문제 및 발생 조건:** 1.0.18에서 autosave 부활 방지를 위해 넣은 tombstone 검사가 IDB 트랜잭션 콜백 **안**에서 실행된다. `latest`가 없을 때, 즉 **새 세션이나 새 세그먼트의 첫 autosave마다** `isSessionDeleted`가 메모리 tombstone을 못 찾고 `chrome.storage.local.get`을 await한다. 그동안 IDB 요청이 없으므로 트랜잭션이 auto-commit되고, 이어지는 `put`이 실패한다(`IndexedDB transaction failed`). `tryIndexedDb`는 이 오류를 일시 실패로 처리해 `writeFallbackWithMutator`로 넘기고, 기록은 `chrome.storage.local` 폴백 키에 저장된다.
- **실제 영향:**
  - 데이터 유실은 없다. 다음 autosave에서 `latest`가 존재하므로 await 없이 IDB에 저장되고 폴백 복사본은 정리된다. 첫 autosave 직후 수집을 종료해도 `saveSession` 경로가 IDB에 저장한다.
  - 대신 매 세션·세그먼트마다 불필요한 폴백 저장이 1회 일어난다. 이 저장은 공용 폴백 Web Lock과 인덱스·metadata 재작성을 동반한다. SW 콘솔에도 `[session-store] IndexedDB operation failed, falling back` 경고가 남는다. 수집 진단이나 장애 분석 때 실제 IDB 장애와 구분되지 않는다는 점이 운영상 비용이다. 폴백 인덱스 재작성 비용은 계측하지 않았다.
- **코드·테스트 근거:**
  - [mutations-internal.ts:256-258](src/storage/session-store/mutations-internal.ts#L256-L258)의 주석 자체가 이 위험을 경고한다("awaiting another storage API inside an IDB transaction can let that transaction auto-close"). CLAUDE.md 운영 기준도 "IDB transaction 내부에서는 Chrome storage를 await하지 않는다"고 명시한다.
  - 재현 테스트: `chrome.storage.local.get/set/remove`가 실제 IPC처럼 macrotask(`setTimeout 0`) 뒤에 resolve되도록 mock했다.
    - `updateRunningSession(새 id)` → 폴백 키 `assembly-subtitle-session-fallback:record:<id>`가 생성되고 위 경고가 기록됨
    - 같은 id 두 번째 호출 → 폴백 키 없음, 경고 0
    - 대조군 `saveSession(새 id)`(mutator에 await 없음) → 폴백 키 없음, 경고 0
  - 따라서 원인은 mutator 안의 await로 특정된다.
- **반증 검토 및 보호 장치:**
  - 기존 테스트가 이를 놓친 이유가 있다. 모든 테스트의 `chrome.storage` mock이 `async` 함수로 즉시 반환해 microtask 안에서 끝나므로, `fake-indexeddb` 트랜잭션이 살아 있다.
  - `tryIndexedDb`는 이 오류로 IDB 런타임을 비활성화하지 않는다(open 실패만 TTL disable). 그래서 영향은 해당 연산 1회로 한정된다.
  - `writeFallbackWithMutator`가 `idbReadCompleted=true`로 호출되므로 `unreconciledFallback` 표식은 붙지 않는다.
  - 실제 Chrome에서는 IDB auto-commit이 더 엄격하므로 같은 결과가 나올 것으로 보이지만, 실제 브라우저로 실행하지는 않았다.
- **호출 관계 및 영향 범위:** `scheduleRunningPersist`/`persistRunningSnapshotForVisibilityChange` → SW `PERSIST_SESSION_RECORD`(status `running`) → `updateRunningSession` → `writeMutatedSessionRecord`. 수집 시작 후 첫 commit, 그리고 `rollOverRunningSessionSegment` 직후 새 세그먼트의 첫 autosave가 모두 해당한다. `isSessionDeleted`의 다른 호출자(종료 큐 경로)는 트랜잭션 밖이라 영향이 없다.
- **권장 수정 방향:** tombstone 조회를 트랜잭션 밖으로 옮긴다. 예를 들어 `writeSessionRecordUnlocked`에 `preflight` 훅을 추가해, 트랜잭션을 열기 전에 `loadFallbackRecord`와 함께 세션 락 안에서 `isSessionDeleted(sessionId)`를 미리 읽고, mutator는 그 결과(boolean)만 동기적으로 사용하게 한다. 일반 원칙으로는 "mutator는 IDB 외 비동기 I/O를 하지 않는다"를 `SessionRecordMutator` 타입 주석과 CLAUDE.md에 못박는다.
- **회귀 테스트:** macrotask로 resolve하는 `chrome.storage` mock에서 `updateRunningSession(새 id)` 실행 → 기대: IDB에 레코드 존재, 폴백 키 없음, `console.warn` 미호출. tombstone이 있는 id → 기대: `DELETED_SESSION_WRITE_ERROR`, IDB·폴백 모두 미생성.

### [ISSUE-002] 회의(lineage) 삭제 가드가 persisted `running`을 확인하지 않아, heartbeat가 늦으면 수집 중인 회의를 삭제한다

- **위치:** [deletions.ts:218-261](src/storage/session-store/public-api/deletions.ts#L218-L261) (`throwIfLineageCapturing`은 `isLiveCapturingSession`만 확인), [ownership.ts:14-31](src/content/app/runtime/orchestrator/runtime-core/ownership.ts#L14-L31) (8초 `setInterval` heartbeat), [capture-ownership.ts:236-277](src/content/runtime/capture-ownership.ts#L236-L277) (heartbeat read-modify-write), [SessionDetailPanel.tsx:268-282](src/history/app/sections/SessionDetailPanel.tsx#L268-L282) (삭제 버튼이 `captureInProgress`와 무관), [useHistoryLibrary.ts:222-262](src/history/app/hooks/useHistoryLibrary.ts#L222-L262)
- **심각도 및 우선순위:** Medium / **P1**
- **신뢰도:** Confirmed (가드 경로 재현). 다만 실제 Chrome에서 heartbeat가 20초를 넘는 빈도는 측정하지 않았다.
- **문제 및 발생 조건:**
  - 삭제 가드가 비대칭이다. `deleteAllSessions`는 소유권 스냅샷과 persisted `status === "running"`을 **둘 다** 확인한다. 구조 편집 가드([mutations.ts:313-326](src/storage/session-store/public-api/mutations.ts#L313-L326))도 `latest.status === "running" || liveByOwnership`을 본다. 그런데 `deleteSessionLineage`는 소유권 heartbeat(20초 fresh)**만** 본다. History의 단건·선택 삭제 버튼도 `captureInProgress`(running 표시)를 가드에 쓰지 않는다.
  - 그래서 수집 탭의 heartbeat가 20초 넘게 갱신되지 않으면 수집 중인 회의 삭제가 통과한다. 가능한 원인은 두 가지다.
    1. 소리 없는(음소거) 숨김 탭에서 Chrome의 intensive timer throttling이 interval을 분 단위로 정렬하는 경우. heartbeat는 `window.setInterval` 8초다.
    2. 두 탭의 `claim`/`heartbeat`가 겹쳐 read-modify-write lost update로 상대 세션 항목이 최대 1 heartbeat 동안 사라지는 경우.
- **실제 영향:**
  - 사용자가 확인 대화상자를 거쳐 삭제한다. 결과는 다음과 같다.
    - 이전 세그먼트들은 영구 삭제된다.
    - 진행 중 세그먼트의 autosave는 `DELETED_SESSION_WRITE_ERROR`로 계속 거부되어 패널에 오류가 반복 표시된다.
    - 수집을 종료하면 `saveSession`이 진행 중 세그먼트만 `stopped` 단독 기록으로 되살린다.
  - CLAUDE.md가 약속한 "live capture가 있으면 삭제 거부"가 깨지고, 회의 일부만 남는 불일치가 생긴다.
- **코드·테스트 근거:**
  - 재현 테스트(같은 mock): 세그먼트 1(`saved`)과 세그먼트 2(`running`, `updateRunningSession`)를 같은 lineage로 저장하고, 소유권 스냅샷을 30초 전으로 설정했다.
    - `deleteSessionLineage` → 오류 없음, 남은 세그먼트 0
    - 이어서 `updateRunningSession(seg2)` → `"삭제된 기록에는 수집 내용을 다시 저장할 수 없습니다."`
    - `saveSession(seg2, stopped)` → lineage 조회 결과 `["lin_seg2:stopped"]`(세그먼트 1 없음)
  - 기존 테스트 `session-delete-guards.test.ts`의 "allows lineage deletion once the ownership snapshot is stale"는 `saved` 기록만 쓰므로 이 조합을 다루지 않는다.
- **반증 검토 및 보호 장치:**
  - 단일 탭, 보이는 탭, 소리가 나는 탭에서는 heartbeat가 8초마다 갱신되어 가드가 동작한다.
  - Web Locks는 쓰기 직렬화만 보장할 뿐 이 판정에는 관여하지 않는다.
  - tombstone은 autosave 부활을 막지만, 이미 삭제된 이전 세그먼트를 보호하지는 못한다.
  - 수집 종료 시 부활은 CLAUDE.md상 "명시적 저장은 허용"이라는 의도된 정책이지만, 그 결과 lineage가 일부만 남는다.
- **호출 관계 및 영향 범위:** History `handleDelete`/`handleDeleteChecked` → `deleteSessionLineage` → `throwIfLineageCapturing` → `isLiveCapturingSession` → `readCaptureOwnership`. 영향을 받는 것은 lineage 단위 삭제(단건·선택)이며, 전체 삭제는 해당하지 않는다.
- **권장 수정 방향:**
  1. `throwIfLineageCapturing`에 persisted `status === "running"` 검사를 추가한다. 이때 ISSUE-003의 고아 running 때문에 영구 차단되지 않도록, `updatedAt`이 최근(예: autosave 간격 × N 또는 수 분 이내)인지도 함께 보거나 고아 정리 경로를 같이 도입한다.
  2. History 삭제 버튼과 선택 삭제 대상에서 running 상태의 lineage를 비활성화하고 안내한다.
  3. 소유권 쓰기를 page-origin Web Lock으로 감싸 lost update를 막는다. 소유권 기록자는 같은 사이트 origin의 content script뿐이다.
- **회귀 테스트:** (a) 세그먼트 1 `saved` + 세그먼트 2 `running`(최근 `updatedAt`) + 30초 전 소유권 → `deleteSessionLineage`가 `LIVE_CAPTURE_LINEAGE_DELETE_ERROR`로 거부되고 두 세그먼트가 모두 보존. (b) 같은 조건에서 `running`의 `updatedAt`이 오래된 고아 → ISSUE-003의 정책대로(정리 후 삭제 허용 또는 명시 안내). (c) 탭 A heartbeat와 탭 B claim을 교차 실행 → 양쪽 세션 항목이 보존.

### [ISSUE-003] 비정상 종료로 남은 `running` 기록이 브라우저를 재시작할 때까지 전체 삭제·구조 편집을 막는다

- **위치:** [service-worker.ts:539-545](src/background/service-worker.ts#L539-L545) (`closeRunningSessionsOnStartup`은 `onStartup`/`onInstalled`에서만 실행), [deletions.ts:263-301](src/storage/session-store/public-api/deletions.ts#L263-L301) (`hasLiveCaptureActivity`가 persisted `running`을 수집 중으로 판정), [mutations.ts:313-326](src/storage/session-store/public-api/mutations.ts#L313-L326), [useHistoryDetail.ts:139-142](src/history/app/hooks/useHistoryDetail.ts#L139-L142), [persistence.ts:72-106](src/content/app/runtime/orchestrator/runtime-core/persistence.ts#L72-L106)
- **심각도 및 우선순위:** Medium / P2
- **신뢰도:** Likely. 차단 동작은 재현했고, 고아 `running`이 생기는 계기(렌더러 크래시 등)는 실제로 재현하지 않았다.
- **문제 및 발생 조건:** 수집 중 autosave로 `running` 기록이 저장된 뒤, 정상 종료 저장이 이뤄지지 않으면 그 기록은 다음 브라우저 시작이나 확장 설치·업데이트까지 `running`으로 남는다. 해당하는 경우는 다음과 같다.
  - 탭 렌더러 크래시처럼 `pagehide`가 오지 않는 종료
  - 종료 저장 실패(`persistStoppedSession` 실패 → 종료 큐에만 적재되고, replay는 startup에서만 실행됨). ISSUE-004 조건도 여기에 포함된다.
  - 실패한 종료 세션을 "버리고 계속"으로 폐기한 경우
- **실제 영향:**
  - 그동안 `deleteAllSessions`는 "수집 중인 세션이 있어 전체 삭제를 할 수 없습니다"로 계속 실패한다. 실제로는 수집 중인 탭이 없으므로 안내가 사실과 다르다.
  - 해당 기록의 자막 삭제·병합·분할이 거부되고, History에는 수집 중으로 표시된다.
  - 앱 안에서 이 상태를 해소할 방법이 없고, 사용자는 브라우저 재시작이 해결책이라는 것을 알 길이 없다. 데이터 손실은 없다.
- **코드·테스트 근거:**
  - 재현: `updateRunningSession`으로 `running` 기록만 남기고 소유권 스냅샷은 두지 않음 → `deleteAllSessions`가 `LIVE_CAPTURE_DELETE_ALL_ERROR` 발생.
  - SW에서 `closeRunningSessionsOnStartup`을 호출하는 곳은 `runStartupSessionCleanup`뿐이고, 그 트리거는 `onStartup`/`onInstalled`뿐이다(CodeGraph 호출 관계와 직접 열람으로 확인).
- **반증 검토 및 보호 장치:**
  - 정상 탭 닫기는 `pagehide` → 종료 큐 적재 + SW 저장으로 `stopped`가 되므로 해당하지 않는다.
  - 브라우저 전체 종료는 다음 `onStartup`에서 정리된다.
  - 확장 업데이트·재로드는 `onInstalled`에서 정리된다.
  - 기존 테스트 "refuses delete-all while a persisted running session exists"는 이 차단을 **의도된 동작**으로 고정한다. 따라서 문제는 차단 자체가 아니라 고아 판별·해소 경로가 없다는 점이다.
- **호출 관계 및 영향 범위:** `hasLiveCaptureActivity` ← `deleteAllSessions` ← History 전체 삭제. `updateSessionContent`의 구조 편집 가드 ← History entry 삭제·병합·분할. ISSUE-002를 고치면서 lineage 삭제에도 persisted `running` 검사를 넣으면, 이 문제가 lineage 삭제로도 번진다. **두 이슈는 반드시 함께 고쳐야 한다.**
- **권장 수정 방향:** `running`인데 활성 소유권 항목이 없고 `updatedAt`이 일정 시간(예: 5분 또는 autosave 간격 × 여러 배) 이상 지난 기록을 "고아"로 판정한다. 고아는 다음 중 한 방식으로 처리한다.
  1. History 진입 시나 삭제 시도 시 SW가 `stopRunningRecord`로 닫는다. 기존 `closeRunningSessionsOnStartup`의 세션별 로직을 재사용하되 세션 락을 거친다.
  2. History에 "수집 종료로 표시" 액션을 제공한다.
  - 이때 종료 큐 replay도 startup 외 시점(예: SW wake 후 첫 History 연결)에 1회 시도하도록 검토한다.
- **회귀 테스트:** (a) `running` 기록 + 소유권 없음 + `updatedAt` 10분 전 → 정리 후 `deleteAllSessions` 성공, 기록은 `saved`로 보존되거나 삭제됨(정책에 따라). (b) `running` + `updatedAt` 10초 전 + 소유권 없음 → 여전히 차단(throttled 탭 보호). (c) 고아 정리와 동시에 도착한 `updateRunningSession` → 같은 세션 락 안에서 직렬화되어 최신 entries가 보존됨.

### [ISSUE-004] 사용자 지정 분할 임계값에 상한이 없어, SW 저장 상한을 넘는 세그먼트는 모든 저장이 거부된다

- **위치:** [settings-store.ts:85-150](src/storage/settings-store.ts#L85-L150) (`sanitizeInteger`·`resolveSegmentThresholds`에 최소값만 있음), [settings-helpers.ts:217-238](src/options/app/settings-helpers.ts#L217-L238) (`getFieldMin`만 있고 max 없음), [service-worker-commands.ts:47-99](src/background/service-worker-commands.ts#L47-L99) (`PERSIST_SESSION_RECORD_MAX_ENTRIES = 50_000`, `MAX_BYTES = 8 MiB`), [service-worker-commands.ts:314-320](src/background/service-worker-commands.ts#L314-L320)
- **심각도 및 우선순위:** Low / P3
- **신뢰도:** Likely (코드 경로 확인, 대용량 실측은 하지 않음)
- **문제 및 발생 조건:** 분할 프리셋 `custom`에서 `maxEntriesPerSegment`, `maxCharsPerSegment`, `maxSegmentDurationMinutes`를 아주 크게 설정할 수 있다. 이 경우 한 세그먼트의 직렬화 크기가 8 MiB나 5만 entry를 넘을 수 있다. 그러면 SW 경계 검증 `isValidPersistSessionRecordPayload`가 autosave, "지금 저장", 분할 저장, 종료 저장을 모두 `세션 저장 페이로드가 올바르지 않습니다.`로 거부한다. 기본(`balanced`: 2,000문장·12만 자)과 최대 프리셋(`capacity`: 4,000문장·24만 자)으로는 도달하지 않는다.
- **실제 영향:** 수집은 계속되지만 저장은 계속 실패한다. 종료 시 종료 큐(content script에서 `chrome.storage.local`에 직접 적재, 크기 검사 없음)에만 남고, 다음 브라우저 시작 때 replay(`saveSession`을 직접 호출해 상한 미적용)로 복구된다. 그전까지는 ISSUE-003의 고아 `running` 상태가 된다. 종료 큐 적재마저 실패하면 탭 메모리에만 남는다.
- **코드·테스트 근거:** `sanitizeInteger(value, fallback, minimum)`에는 상한 인자가 없다. Options UI도 `getFieldMin`만 쓴다. SW 상한은 메시지 경계 방어용으로 별도 정의되어 있다. 설정 상한과 저장 상한을 연결하는 테스트는 없다.
- **반증 검토 및 보호 장치:** 사용자가 극단적인 값을 직접 입력해야 한다. 데이터는 종료 큐와 startup replay로 결국 복구된다.
- **호출 관계 및 영향 범위:** Options `handleSave` → `saveSettings` → content `resolveRuntimeSessionSegmentationThresholds` → 분할하지 않음 → 세그먼트가 커짐 → `persistSessionRecord` → SW 거부.
- **권장 수정 방향:** 세 필드에 상한을 둔다(예: 문장 2만, 글자 100만 이하). SW 8 MiB/5만 상한보다 충분히 아래로 잡고, sanitize와 UI `max`, inline error에 같은 값을 쓴다. 또는 분할 판정에 "직렬화 예상 크기 ≥ 상한의 N%"를 추가 사유로 넣는다.
- **회귀 테스트:** (a) `maxEntriesPerSegment: 1_000_000` 저장 → sanitize 결과가 상한으로 제한되거나 Options가 저장을 막음. (b) 상한 직전 크기의 running 세그먼트 → 분할이 먼저 일어나 SW 거부 없음.

### [ISSUE-005] `deleteAllSessions`가 범위 고정 이후 생긴 기록까지 지운다 (주석·사후 검증과 불일치)

- **위치:** [deletions.ts:299-417](src/storage/session-store/public-api/deletions.ts#L299-L417) (304–305행 주석, 326–337행 `sessionStore.clear()`/`chunkStore.clear()`, 350행 `clearFallbackRecords`), [fallback/storage.ts:529-547](src/storage/session-store/fallback/storage.ts#L529-L547)
- **심각도 및 우선순위:** Low / P3
- **신뢰도:** Likely (경합 창이 좁고 인터리빙 재현은 하지 않음)
- **문제 및 발생 조건:** 주석은 "삭제 범위를 시작 시점의 id 집합으로 고정한다. 삭제 중 새로 생긴 기록은 건드리지 않고"라고 하지만, 실제 구현은 IDB 두 store를 `clear()`하고 폴백 키도 전부 제거한다. `hasLiveCaptureActivity` 통과 후 `clear()` 사이에 생긴 기록(다른 탭의 수집 시작 직후 첫 autosave, 다른 탭의 종료 저장, 동시 import)은 tombstone 없이 삭제된다. 사후 검증은 "남은 기록"만 보므로 이 삭제를 감지하지 못한다.
- **실제 영향:**
  - 새 running 기록은 tombstone이 없으므로 다음 autosave가 다시 만든다(자가 복구).
  - 같은 찰나에 저장된 **종료 기록**은 삭제 확인 화면(총 건수 + 미리보기)에 포함되지 않았는데도 영구 삭제된다.
  - 다른 탭에 수집 중 세션이 있었다면 `hasLiveCaptureActivity`가 대부분 먼저 차단하므로 발생 창은 짧다.
- **코드·테스트 근거:** 전문을 확인했다. `targetIds`는 tombstone과 사후 검증에만 쓰이고 삭제 범위에는 쓰이지 않는다.
- **반증 검토 및 보호 장치:** 소유권과 persisted running 가드가 대부분의 경합을 막는다. 전체 삭제는 사용자가 확인한 파괴 동작이다.
- **호출 관계 및 영향 범위:** History 전체 삭제 → `deleteAllSessions`. 경합 상대는 모든 `writeMutatedSessionRecord` 호출자다.
- **권장 수정 방향:** 주석대로 동작하게 하려면 `targetIds`를 세션 락을 거쳐 id별로 삭제한다(`deleteSession` 재사용, 비용 증가 감수). 현재의 `clear()` 동작을 유지한다면 주석과 CLAUDE.md를 "시작 이후 생긴 기록도 삭제될 수 있음"으로 고치고, 확인 화면의 건수와 실제 삭제 건수를 비교해 다르면 결과 메시지로 알린다.
- **회귀 테스트:** `deleteAllSessions` 실행 중 `listIndexedDbSessionIds` 직후 훅에서 `saveSession(new_stopped)` 주입 → 기대: (선택한 정책에 따라) `new_stopped` 보존, 또는 결과에 "예상보다 1건 더 삭제" 보고.

## 5. Potential Functional Gaps

**확인된 공백**

- **고아 `running` 정리 경로 부재:** ISSUE-003 참조. 종료 큐 replay와 running 정리가 모두 startup·install 시점에만 실행된다.
- **History의 running lineage 삭제 버튼 활성:** 단건·선택 삭제 모두 `captureInProgress`와 무관하게 활성이다(ISSUE-002). 반면 entry 구조 편집 버튼은 비활성화된다.

**가능성 높은 공백 (Likely)**

- **타임아웃 이후 생성된 Blob URL 미회수:** `withTimeout`은 대기만 끊을 뿐 offscreen 요청은 취소하지 않는다. 15초 뒤에 생성된 Blob URL은 아무도 revoke하지 않아, offscreen 문서가 살아 있는 동안 메모리에 남는다. 타임아웃이 드물어 영향이 작다. 수정 방향: 요청에 id를 붙이고, 타임아웃된 id의 늦은 응답을 받으면 즉시 revoke한다.
- **소유권 스냅샷의 탭 간 lost update:** ISSUE-002의 두 번째 트리거다. 단독으로는 최대 1 heartbeat(8초, 쓰로틀 시 더 길게) 동안의 일시적 판정 누락이다.

**검증 필요 가설 (Speculative)**

- **cross-origin iframe 자막 전달:** `forwardFrameEvent`는 `targetOrigin`을 하위 프레임 자신의 origin으로 고정한다. 하위 프레임과 top의 origin이 다르면 전달이 조용히 버려진다. 2026-09-17·10-22 실측 기준으로 자막 DOM은 top 문서에 있으므로 현재 결함은 아니다. 사이트 구조가 바뀌면 진단에 "프레임 전달 실패"가 드러나는지 확인이 필요하다.
- **장시간 수집의 렌더러 메모리:** 고아 `running`의 주된 원인으로 렌더러 크래시를 가정했지만, 장시간 실중계에서 실제 발생 빈도는 측정하지 않았다.

## 6. Documentation Mismatches

| 문서 / 위치                                                                                                                          | 문서 내용                                               | 실제 코드                                                                               |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| CLAUDE.md §8 ("`deleteSessionLineage`·`deleteAllSessions` 는 live capture(소유권 heartbeat 또는 persisted `running`)가 있으면 거부") | 두 경로 모두 heartbeat 또는 persisted running이면 거부  | `deleteSessionLineage`는 heartbeat만 확인 (ISSUE-002)                                   |
| CLAUDE.md 운영 기준 ("IDB transaction 내부에서는 Chrome storage를 await하지 않는다")                                                 | 불변식                                                  | `updateRunningSession` mutator가 트랜잭션 안에서 `isSessionDeleted`를 await (ISSUE-001) |
| `deletions.ts` 304–305행 주석                                                                                                        | "삭제 중 새로 생긴 기록은 건드리지 않고"                | `clear()`로 전부 삭제 (ISSUE-005)                                                       |
| README "알려진 제한" 225행                                                                                                           | "우회 삭제된 경우에도 해당 탭의 자동 저장은 거부됩니다" | 맞지만, 수집 종료 시 `saveSession`이 진행 중 세그먼트를 다시 저장한다는 점이 빠져 있음  |
| `capture-ownership.ts` 1–4행 파일 주석                                                                                               | "강제 차단이 아니라 경고 notice 용도"                   | 1.0.18부터 lineage·전체 삭제와 구조 편집 가드의 판정 근거로 쓰임                        |
| README 23행·CLAUDE.md 링크                                                                                                           | 1.0.18 감사 근거로 `PROJECT_AUDIT.md`를 가리킴          | 이 문서로 교체됨. 1.0.18 근거 본문은 `git show c0d608f:PROJECT_AUDIT.md`                |

버전(`package.json`·`manifest.json`·README 모두 1.0.18)과 Node 26/Vitest 5 툴체인 표기는 일치한다.

## 7. Recommended Fix Plan

| 단계                      | 항목                                                                                                                             | 의존 관계                              | 예상 난이도   |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------- | ------------- |
| **Phase 1 — 즉시 수정**   | ISSUE-001: tombstone 조회를 트랜잭션 전 preflight로 이동하고, macrotask storage mock 회귀 테스트 추가                            | 없음                                   | 낮음 (반나절) |
|                           | ISSUE-002 + ISSUE-003 (함께): lineage 가드에 "최근 `running`" 판정 추가, 고아 `running` 판정·정리 경로, History 삭제 버튼 gating | 두 이슈를 같은 PR에서 처리             | 중간 (1–2일)  |
| **Phase 2 — 안정성 개선** | ISSUE-004: 분할 임계값 상한 (sanitize·UI·테스트)                                                                                 | 없음                                   | 낮음          |
|                           | ISSUE-005: id별 삭제로 전환하거나 주석·결과 메시지 정정                                                                          | ISSUE-002/003 이후 (가드 정책 확정 뒤) | 낮음–중간     |
|                           | 타임아웃 후 Blob URL 늦은 응답 revoke                                                                                            | 없음                                   | 낮음          |
| **Phase 3 — 구조 개선**   | 소유권 스냅샷 쓰기를 page-origin Web Lock으로 직렬화                                                                             | ISSUE-002 이후                         | 중간          |
|                           | `SessionRecordMutator` 계약("IDB 외 비동기 I/O 금지")을 타입 주석·린트 규칙·CLAUDE.md에 명시                                     | ISSUE-001 이후                         | 낮음          |
|                           | 종료 큐 replay·고아 정리를 startup 외 안전한 시점(첫 History 연결 등)에도 실행                                                   | ISSUE-003 이후                         | 중간          |

## 8. Test Recommendations

- **테스트 인프라 (가장 중요):** 현재 모든 `chrome.storage` mock은 microtask 안에서 즉시 resolve한다. 그래서 "IDB 트랜잭션 중 외부 await" 같은 auto-commit 결함을 **구조적으로 검출할 수 없다**. ISSUE-001이 705개 테스트를 통과한 이유가 이것이다. macrotask 지연 mock을 공용 fixture로 만들고, 최소한 `session-store*.test.ts`와 `session-delete-guards.test.ts`를 그 위에서도 실행한다.
- **단위:**
  - `updateRunningSession(새 id)` → IDB 저장, 폴백 키 없음 (ISSUE-001)
  - `sanitizeSettings({segmentPreset:"custom", maxEntriesPerSegment:1e6})` → 상한 적용 (ISSUE-004)
- **통합:**
  - lineage(`saved` + `running` 최근) + stale 소유권 → `deleteSessionLineage` 거부, 세그먼트 보존 (ISSUE-002)
  - 고아 `running`(소유권 없음, 10분 경과) → 정리 후 전체 삭제 가능 / 최근 `running` → 차단 유지 (ISSUE-003)
- **동시성:**
  - `deleteAllSessions`의 id 목록 조회 직후 `saveSession` 주입 → 정책대로 보존 또는 결과 보고 (ISSUE-005)
  - 두 탭의 `claimCaptureOwnership`와 `heartbeatCaptureOwnership`를 교차 실행 → 양쪽 세션 항목 보존
- **E2E (실제 Chromium):**
  - 수집 탭을 음소거·숨김 상태로 6분 이상 둔 뒤 소유권 `updatedAt` 간격 측정 → ISSUE-002 트리거 빈도 확인
  - `chrome://crash`로 수집 탭 렌더러를 크래시시킨 뒤 History 전체 삭제 → ISSUE-003 재현
- **플랫폼별:** 이번에는 Windows에서만 실행했다. CI matrix(Windows·Linux·macOS)에서 위 통합 테스트가 TZ=UTC/Asia/Seoul 모두 통과하는지 확인한다.
- **불안정 테스트:** 이번 실행에서 flaky 테스트는 관찰하지 않았다(1회 실행). E2E 스모크는 실행하지 않아 안정성을 평가하지 못했다.

## 9. Final Assessment

| 항목          | 평가                    | 근거                                                                                                                               |
| ------------- | ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| 기능 정확성   | Good                    | 수집·분할·종료·내보내기 주 경로에서 결함을 찾지 못함. 분할 중 commit 경합은 토큰 재롤오버로 안전함을 확인                          |
| 런타임 안정성 | Acceptable              | 폴백 계층, 타임아웃, dead-letter가 갖춰져 있음. ISSUE-001은 매 세션 불필요한 폴백 우회와 경고를 발생시킴                           |
| 데이터 무결성 | Acceptable (Needs Work) | 구조 손상 경로는 없음. 다만 삭제 가드 비대칭(ISSUE-002) 때문에 수집 중인 회의가 일부만 남는 상태가 생길 수 있음                    |
| 오류 복구     | Acceptable              | 종료 큐와 replay는 견고하지만 startup에서만 실행되어, 고아 `running`이 세션 내내 남음(ISSUE-003)                                   |
| 호환성        | Acceptable              | Windows 단위 테스트 통과. macOS·Linux와 실제 Chrome 쓰로틀링·크래시 시나리오는 미확인                                              |
| 테스트 신뢰도 | Acceptable              | 705개 통과, 정적 검사 통과. 단, 즉시 resolve하는 storage mock이 IDB 트랜잭션 수명 결함을 가림. coverage·E2E는 이번에 실행하지 않음 |

**가장 먼저 고칠 문제 3개**

1. **ISSUE-002 + ISSUE-003 (함께):** lineage 삭제 가드에 최근 persisted `running` 판정을 추가하고, 고아 `running` 정리 경로를 만든다. 사용자 데이터 상태에 영향을 주는 유일한 잔여 문제다.
2. **ISSUE-001:** tombstone 조회를 IDB 트랜잭션 밖으로 옮기고, macrotask storage mock 회귀 테스트를 추가한다. 모든 세션의 hot path이고 수정 비용이 가장 낮다.
3. **ISSUE-004:** 분할 임계값 상한을 SW 저장 상한과 정합시킨다.
