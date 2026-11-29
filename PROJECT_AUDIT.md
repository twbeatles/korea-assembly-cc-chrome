# Project Audit

감사일: 2026-11-29 (Asia/Seoul) · 기준: `main` · 제품 버전: `1.0.17`

이전 감사([PROJECT_AUDIT.md](PROJECT_AUDIT.md) 수정 전 기록, [PROJECT_AUDIT_ROUND2.md](PROJECT_AUDIT_ROUND2.md), [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md))에서 수정 완료된 저장소 failover·설정 잠금·Blob 정리는 이번 감사에서 재확인했고, 같은 문제를 중복 보고하지 않는다. 이번 감사는 코드 수정 없이 수행했으며 실제 사용자 프로필·production 데이터·새 의존성을 사용하지 않았다. Spec Kit·claude-mem 스킬은 사용하지 않았다.

## 1. Executive Summary

**전체 상태: Acceptable. 전체 위험도: Medium.** 수집·저장·검색·내보내기·복원 핵심 경로와 검증 체계(단위 86개 파일/568개 테스트 통과, TypeScript 7 typecheck 통과, 버전 3곳 일치)는 정상이다. 저장소 물리 손상·전체 라이브러리 파괴·외부 유출 경로는 확인하지 못했다. 남은 문제는 삭제 경로의 동시성 보호 부재 3건이며, 모두 데이터 파괴가 아니라 삭제 의사 위반(기록 부활·부분 삭제) 성격이다.

| 이슈      | 우선순위 | 신뢰도    | 핵심 결과                                                                             |
| --------- | -------- | --------- | ------------------------------------------------------------------------------------- |
| ISSUE-001 | Medium   | Confirmed | 수집 중인 lineage를 History에서 삭제하면 다음 autosave/stop이 기록을 부활시킨다       |
| ISSUE-002 | Medium   | Likely    | `deleteAllSessions`이 전역 직렬화 없이 clear하여 동시 persist와 경합한다              |
| ISSUE-003 | Low      | Likely    | `deleteSessionLineage`가 목록 스냅샷 뒤 삭제하여 삭제 중 rollover된 세그먼트를 놓친다 |

**데이터 손상/유실 가능성:** 직접적인 물리 손상·영구 유실 경로는 없다. ISSUE-001/002는 삭제된 기록이 다시 살아나는 방향이라 원본 파기가 아니라 사용자 삭제 의사가 뒤집히는 문제다. 메모·편집값이 조용히 사라지는 failover 계열 결함은 이전 감사에서 수정되었고, 이번 실행 테스트에서 관련 회귀 테스트가 모두 통과했다.

**가장 먼저 수정할 영역:** 삭제 경로에 수집 중 가드 → bulk 삭제 직렬화 → lineage 삭제 재조회 순서다. 모두 `src/storage/session-store/public-api/deletions.ts`와 History 삭제 핸들러에 모여 있어 수정 범위가 좁다.

## 2. Project Understanding

국회 의사중계 사이트의 AI 자막을 로컬에서 수집·저장·편집하고 TXT/SRT/VTT/JSON/MD/CSV로 내보내는 Manifest V3 Chrome 확장이다. 서버 DB·SQL·외부 API·subprocess가 없으며, 영속 상태는 IndexedDB(우선)·`chrome.storage.local` 폴백·메모리 최후수단이 맡는다.

### 주요 entrypoint·핵심 모듈

| 영역       | 진입점 / 핵심 모듈                                                                                                | 역할                                                     |
| ---------- | ----------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------- |
| Content    | `src/content/content-script.ts` → `app/runtime/orchestrator/runtime-core/lifecycle.ts`                            | bootstrap, 수집·패널·observer/polling 조립               |
| Page world | `src/content/injected-observer.ts` 및 하위 모듈                                                                   | DOM 관찰, 자막 행 읽기, 브리지 이벤트                    |
| 캡처 상태  | `runtime-core/context.ts`, `capture-events.ts`, `session-lifecycle.ts`, `persistence.ts`, `ownership.ts`          | 페이지별 상태, commit, 분할·종료, 소유권 heartbeat       |
| 자막 로직  | `src/core/subtitle-pipeline/*`, `fallback-commit-gate.ts`, `parity/`                                              | reconcile, 안정 관측 fallback commit, 데스크톱 공유 계약 |
| Background | `src/background/service-worker.ts`, `service-worker-commands.ts`, `blob-download-tracker.ts`, `export-content.ts` | 명령 검증, 영속화, 다운로드, startup                     |
| 저장       | `src/storage/session-store/public-api/*`, `idb/*`, `fallback/storage.ts`, `session-write-queue.ts`                | CRUD, 청크, Web Locks+메모리 직렬화                      |
| 복구       | `src/storage/persist-recovery/*`, `startup.ts`                                                                    | 종료 큐, tombstone, replay, running cleanup              |
| UI         | popup/history/options/sidepanel entry                                                                             | 명령·기록 관리·설정                                      |
| 출력       | `export-payload.ts`, `backup-bundle.ts`, `src/core/exporters/*`, offscreen                                        | 선택·시간 범위, 포맷 변환, Blob 다운로드                 |

### 데이터 저장 방식·외부 의존성·공유 상태

- IndexedDB schema 5, session record version 4. 메타데이터와 자막 청크를 같은 readwrite transaction에 저장한다.
- IDB 실패 시 per-session `chrome.storage.local` 폴백, 최후 메모리. 설정·폴백 인덱스·종료 큐·진단·frame nonce도 Chrome storage에 둔다.
- `enqueueSessionWrite`는 세션 id별 Web Locks + 모듈 메모리 큐를 겹쳐 사용한다. SW와 확장 페이지는 같은 extension origin이라 `assembly-session-write:<id>` 잠금을 공유한다. content script는 `PERSIST_SESSION_RECORD`로 SW에 위임한다.
- 입력은 두 의사중계 호스트의 DOM뿐이다. npm 의존성은 React/React DOM, 도구는 Vite·CRXJS·Vitest·Playwright다.

### 핵심 실행 흐름

`content-script → createContentRuntime/bootstrap → observer·polling → handleTopFrameEvent → pipeline commit → committed entries → 패널`
`수집/저장 → PERSIST_SESSION_RECORD(sender·크기 검증) → updateRunningSession/saveSession → 세션 Web Lock → 최신 record와 편집 병합 → IDB transaction/폴백 → revision → 응답`
`History 편집 → updateSessionMetadata/updateSessionContent → running 구조 변경 가드 → transaction → revision → 재조회`
`내보내기 → export payload(전체 committed 기준) → DOWNLOAD_* → SW → Offscreen Blob → downloads → 완료/중단 시 revoke·매핑 정리`
`가져오기 → 25 MiB 검사 → abort-aware 읽기 → allow-list sanitize → running→saved 정규화 → ID별 최신 updatedAt 비교 → 부분 완료/취소 보고`
`이탈·재시작 → stopped 스냅샷 durable 큐 → tombstone 필터 → replay → stale running cleanup → 진단`

## 3. Audit Coverage & Limitations

### CodeGraph 사용 범위

`.codegraph/` 인덱스(309 files, 4201 nodes, 13212 edges)를 먼저 사용했고, 그래프가 생략한 세부 코드만 직접 열람했다. `codegraph explore`로 확인한 호출 관계:

- 수집→영속: `stopCapture/saveSession/updateRunningSession/page-exit snapshot/autosave`, `persistStoppedSession → persistSessionRecord → queueExitPersistRecord`
- 쓰기 잠금: `writeMutatedSessionRecord → enqueueSessionWrite → enqueueNamedWrite(Web Locks + enqueueMemoryQueue)`, `enqueueFallbackLibraryWrite` 잠금 순서(세션 → 폴백 공용)
- 내보내기: `downloadPageBlobExport`, `createBlobDownloadTracker(track/complete/cleanup)`, `downloadExportWithFallback(Blob 우선·bounded data URL 폴백)`
- 삭제: `deleteSession → deleteSessionUnlocked`, `deleteSessionLineage`, `deleteAllSessions`
- 파이프라인: `decideFallbackCommit → observe/commit/flushFallbackCommitCandidate`, commit 게이트(2회 관측 또는 400ms 안정, 최대 2000ms)
- 브리지: `forwardFrameEvent/isForwardedFrameMessage/resolveForwardedFrameNonceAction`, nonce store(탭 단위, loading 회전)
- 가져오기: `importSessionRecords → normalizeImportedSessionStatus → writeMutatedSessionRecord(최신 updatedAt 우선)`

### 실제 실행한 검증

- `npm run test`: **86 files / 568 tests passed** (Windows, 추가 설치 없음).
- `npm run typecheck` (TS7): **통과** (exit 0).
- 버전 일치 확인: `package.json`·`manifest.json`·`package-lock.json` 모두 `1.0.17`.
- `CLAUDE.md` line 30의 `??` 손상은 파일 바이트 직접 확인으로 확정했다(콘솔 인코딩 문제가 아님).
- 삭제 경로 3건은 보호 장치 유무를 역방향으로 확인했다: `updateSessionContent`의 수집 중 구조 변경 가드(`LIVE_CAPTURE_STRUCTURAL_EDIT_ERROR`, `isLiveCapturingSession`)는 있으나 삭제 경로에는 동등 가드가 없고, `queue.ts`의 `isSessionDeleted` 검사는 일반 save/import 경로에 없으며, `deleteAllSessions`에는 어떤 `enqueue*`도 없다.

### 확인하지 못한 환경·한계

- 실제 생중계 장시간 동작, 네트워크 장애, macOS/Linux, OS 강제 종료, 장시간 메모리 사용, Web Store 심사는 실행하지 않았다.
- CodeGraph는 cross-file 동적 연결·런타임 분기를 최선의 추정치로 연결하므로, 반증이 필요한 지점은 타입 검사·테스트·직접 열람으로 보완했다.
- E2E 확장 스모크(`scripts/extension-smoke.mjs`)는 이번에 실행하지 않았으므로 통과를 주장하지 않는다. 단위 테스트 결과만으로 E2E를 대체하지 않는다.

## 4. High-Risk Issues

새 Critical·High 항목은 없다. 아래는 반증되지 않은 Medium 2건과 근거가 강한 Likely Low 1건이다.

### [ISSUE-001] 수집 중인 lineage 삭제가 다음 저장에 부활한다

- **위치:** `src/history/app/hooks/useHistoryLibrary.ts` `handleDelete` / `src/storage/session-store/public-api/deletions.ts` `deleteSessionLineage` / `src/storage/session-store/public-api/mutations.ts` `updateRunningSession`·`updateSessionContent`
- **우선순위:** Medium
- **신뢰도:** Confirmed
- **문제:** History에서 수집 중인 회의의 lineage를 삭제해도 실행 중 세션의 메모리 상태와 소유권 heartbeat는 살아 있어, 다음 running autosave·수집 종료 시 같은 id의 persisted record가 다시 생성된다. 삭제 성공 메시지와 실제 상태가 달라진다.
- **발생 조건:** 탭 A에서 수집 중(autosave 켜짐이 기본값)인 회의의 lineage를 History에서 삭제한다.
- **영향:** 사용자가 지운 기록이 조용히 되살아난다. 민감한 회의록을 삭제했다는 기대가 깨지며, 저장소가 다시 증가한다. 원본 파기가 아니라 부활 방향이므로 영구 유실은 아니다.
- **근거:** 삭제 핸들러는 확인 다이얼로그만 거치고(`confirmDeleteSession`), 수집 중 검사가 없다. 삭제 후 `updateRunningSession`의 mutator는 `latest=null`에서 스냅샷을 그대로 신규 record로 쓰므로 부활이 확정적이다. 같은 코드베이스의 `updateSessionContent`는 `latest.status === "running" || liveByOwnership`일 때 구조 변경을 거부(`LIVE_CAPTURE_STRUCTURAL_EDIT_ERROR`)하는데, 삭제 경로에는 동등한 가드가 없다. 이 비대칭이 결함을 뒷받침한다.
- **반증 확인:** tombstone(`markSessionDeleted`)은 `deleteSessionUnlocked`에서 기록되지만, 일반 save/update 경로는 `isSessionDeleted`를 확인하지 않는다(확인 주체는 `persist-recovery/queue.ts`뿐이다). 소유권 heartbeat는 경고용 soft 소유권이라 차단을 대신하지 못한다. 종료 큐 replay 가드도 실행 중 세션의 신규 쓰기를 막지 못한다.
- **호출/영향 범위:** CodeGraph 기준 `useHistoryLibrary.handleDelete → deleteSessionLineage → deleteSession(id별 잠금) → bumpSessionLibraryRevision`, 이후 `persistence.persistSessionRecord → PERSIST_SESSION_RECORD → updateRunningSession`이 부활 경로다. 영향 모듈은 History 목록·검색·백업(부활 record가 다시 포함됨)이다.
- **권장 수정 방향:** 삭제 전에 `isLiveCapturingSession` 계열로 해당 lineage 세그먼트의 수집 중 여부를 확인하고, 수집 중이면 삭제 대신 "수집 종료 후 삭제" 안내·또는 수집 종료+삭제를 한 번에 수행하는 확인 흐름을 둔다. 또는 삭제 시 tombstone을 save/update 경로에서도 확인하게 한다.
- **필요한 회귀 테스트:** (Unit/Integration) running 세션을 메모리에 유지한 채 `deleteSessionLineage` 호출 뒤 `updateRunningSession` 재호출 시 record가 부활하지 않거나 차단 오류+안내가 반환됨을 확인한다. 기대 결과: 삭제가 거부되거나, 삭제 후 재저장이 tombstone에 막혀 `listSessions`에 나타나지 않는다.

### [ISSUE-002] 전체 삭제가 전역 직렬화 없이 저장소를 비운다

- **위치:** `src/storage/session-store/public-api/deletions.ts` `deleteAllSessions`
- **우선순위:** Medium
- **신뢰도:** Likely
- **문제:** `deleteAllSessions`은 어떤 `enqueueSessionWrite`/`enqueueFallbackLibraryWrite`도 거치지 않고 IDB `clear()`와 폴백 `clearFallbackRecords()`를 직접 수행한다. 동시에 진행 중인 running autosave·종료 저장이 clear 뒤에 커밋되면 삭제된 줄 알았던 기록이 되살아난다.
- **발생 조건:** 다른 탭·SW에서 수집 중 autosave가 도는 동안 History 전체 삭제를 실행한다. 수집이 기본 켜져 있는 제품이라 조건이 현실적이다.
- **영향:** ISSUE-001과 같은 부활 현상이 라이브러리 전체 규모에서 발생한다. 부분 실패 보고(`errors`)는 백엔드별 실패만 다루고 경합 부활은 다루지 않는다.
- **근거:** `deleteSession`·`updateRunningSession`·`updateSessionMetadata` 등 모든 개별 쓰기가 세션 id 잠금을 거치는 반면, `deleteAllSessions` 본문에는 잠금 호출이 없다. 세션별 잠금은 `clear()` 전체와 상호배제되지 않으므로 순서 보장이 없다.
- **반증 확인:** 세션 id 잠금이 전체 clear를 보호하는지 확인했으나, 잠금 이름이 `assembly-session-write:<id>`로 id별이라 clear 연산과 교집합이 없다. 폴백 공용 잠금도 쓰기 경로 전용이라 clear와 공유되지 않는다. startup 정리는 시작 시점에 1회라 동시 실행 가정이 달라 보호 장치가 아니다.
- **호출/영향 범위:** `App.tsx` 전체 삭제 → `deleteAllSessions → (IDB clear, fallback clear, queue 정리, revision bump)`. 영향 모듈은 History 전체 목록·검색·백업·진단이다.
- **권장 수정 방향:** 전체 삭제 전용 전역 잠금(예: `assembly-session-library-write`)을 도입하고, 모든 세션 쓰기 진입 전에 해당 잠금을 공유 잠금 형태로 확인하거나, 최소한 전체 삭제 중에는 running 세션 존재 시 확인 다이얼로그에서 수집 중 경고를 명시한다.
- **필요한 회귀 테스트:** (Concurrency) IDB clear 직후에 resolving되는 지연 autosave와 `deleteAllSessions`를 동시에 실행했을 때 최종 `listSessions`가 비어 있거나, 경합이 감지되어 오류·재시도 안내가 반환됨을 확인한다. 기대 결과: 부활 record 없이 빈 라이브러리 또는 명시적 실패 메시지.

### [ISSUE-003] lineage 삭제가 삭제 중 rollover된 세그먼트를 놓친다

- **위치:** `src/storage/session-store/public-api/deletions.ts` `deleteSessionLineage`
- **우선순위:** Low
- **신뢰도:** Likely
- **문제:** `listSessionLineageSegments`로 id 목록을 먼저 고정하고 `Promise.all(ids.map(deleteSession))`으로 삭제한다. 목록 확정과 삭제 사이에 분할 rollover로 새 세그먼트가 생기면 그 세그먼트는 남고 UI는 삭제 성공으로 보고한다.
- **발생 조건:** 삭제 실행 순간에 분할 임계값(기본 2000 entries/120000 chars/90분)에 도달하는 수집이 같은 lineage에서 진행 중일 때. 임계값이 커서 자주 발생하지는 않는다.
- **영향:** lineage 일부가 남아 목록·검색·백업에 계속 나타나고, lineage 단위 통계가 어긋난다. 데이터 파기가 아니라 삭제 누락이며 재삭제로 해결된다.
- **근거:** 목록 조회와 삭제 사이에 재조회·차단 조건이 없고, 각 `deleteSession`은 id별 잠금이라 새 id와 상호배제되지 않는다. `updateSessionLineageMetadata`는 같은 파일에서 lineage 잠금(`lineage:<id>`)을 사용하는 선례가 있어, 삭제 경로에만 동등 보호가 없다는 비대칭이 확인된다.
- **반증 확인:** rollover가 drain 중에는 시작되지 않는 보호(`session-lifecycle` Stop drain)가 있으나, History 삭제는 Stop 경로가 아니라 외부에서 들어오므로 보호받지 못한다. `listSessionLineageSegments` 자체의 신선도는 이 경합을 해소하지 못한다.
- **호출/영향 범위:** `deleteSessionLineage` 단일 함수와 그 호출자(`handleDelete`, `deleteLineageIds`)에 국한된다. 영향 모듈은 History 목록·lineage 요약이다.
- **권장 수정 방향:** `updateSessionLineageMetadata`와 같은 `lineage:<id>` 잠금으로 목록 확정→삭제를 감싸고, 삭제 후 같은 잠금 안에서 잔여 세그먼트를 재조회해 남아 있으면 추가 삭제·또는 부분 성공 요약을 반환한다.
- **필요한 회귀 테스트:** (Concurrency) `listSessionLineageSegments` 반환 뒤 새 세그먼트를 삽입하는 지연을 주입하고 `deleteSessionLineage`를 실행했을 때 잔여 세그먼트 없이 lineage 전체가 삭제되거나, 잔여분이 결과에 보고됨을 확인한다.

## 5. Potential Functional Gaps

- **Confirmed Gap:** 핵심 런타임 오케스트레이터(`src/content/app/runtime/orchestrator/**`)가 Vitest 커버리지 게이트에서 제외되어 있다(`vitest.config.ts` coverage exclude). 단위 테스트(86 files/568 tests)는 통과하지만, 수집 시작·중지·영속 스케줄 같은 핵심 흐름의 정량 회귀선이 없다.
- **Likely Gap:** 국회 사이트 DOM 구조 변경에 대한 자동 감지가 없다. e2e 스모크는 로컬 fixture 기반이라 실제 중계 페이지 구조가 바뀌면 사용자가 먼저 수집 실패를 겪는다. README도 "HTML 구조가 바뀌면 자막 인식이 달라질 수 있다"고만 안내한다. 수동 스모크 체크리스트가 보완책으로 있으나 자동화되어 있지 않다.
- **추정:** OS 강제 종료·절전 중 수집 복구에는 보장 경계가 있다. 종료 큐·tombstone·startup replay가 있으나 Chrome storage까지 실패하거나 OS가 미저장 상태를 즉시 종료하면 마지막 데이터 복구를 보장할 수 없으며, 이는 기존 문서의 명시적 한계와 일치한다. 현재 버그로 단정하지 않는다.

## 6. Documentation Mismatches

- `CLAUDE.md` Sync Delta(2026-03-11) 항목의 한 불릿에 한글 원문이 `??`로 소실되어 있다. 해당 줄은 "`npm run verify` … (`check:depsync` … `check:parity` …)" 앞부분으로, 검증 명령 나열의 주어·서술어가 `?? ?? ?? ?? ???`로 남아 있다. 파이썬 바이트 판독으로 파일 자체의 `?` 문자임을 확정했다(터미널 인코딩 문제가 아님). 영향은 신규 기여자의 지침 가독성뿐이며, 동작·버전 정보에는 영향이 없다.
- 그 외 불일치는 확인하지 못했다. README의 지원 호스트 2곳·내보내기 6종·25 MiB 상한·Blob/data URL 폴백 설명, 버전 1.0.17 표기, Node 26+ 요구, 권한 요약은 manifest·`package.json`·구현과 일치한다. 루트 `AGENTS.md`도 존재한다.

## 7. Recommended Fix Plan

### Phase 1 — Immediate

삭제 의사 위반이므로 사용자 신뢰와 직결된다. 코드 수정은 `deletions.ts`와 History 삭제 핸들러에 국한한다.

1. ISSUE-001: 수집 중 lineage 삭제 가드(소유권 확인 + 안내·또는 종료 후 삭제 흐름).
2. ISSUE-002: 전체 삭제 전역 직렬화(전용 잠금 도입 또는 수집 중 경고 명시).
3. ISSUE-003: lineage 삭제에 `lineage:<id>` 잠금 + 삭제 후 잔여 재조회.

### Phase 2 — Stability

4. 오케스트레이터 제외(`vitest.config.ts`)를 좁히는 커버리지 회귀선 추가: lifecycle/persistence/session-commands의 핵심 분기부터 임계값에 포함한다.
5. 사이트 DOM 변경 감지: 선택자 미탐색율·폴백 모드 통계를 진단에 누적하고, 임계 초과 시 사용자에게 구조 변경 가능 안내를 노출한다(자동 수집 실패의 조기 인지).
6. Windows 예약 파일명(`CON`·`PRN` 등 극단 케이스)은 현재 파일명 규칙(날짜·위원회·시간)상 도달이 비현실적이므로 대응 우선순위에서 제외한다. 위원회명에 금지 문자만 제거되는 현행 sanitize로 충분하다.

### Phase 3 — Structural

7. 삭제·tombstone 정책 통일: queue 경로만 아는 `isSessionDeleted`를 save/import 경로의 정책 문서에 명시하고, 복원 시나리오(백업 가져오기로 삭제 기록이 돌아오는 것)가 의도된 동작임을 주석·문서로 고정한다.
8. 세션 쓰기 잠금 문서화: `lineage:`·`assembly-session-write:`·폴백 공용 잠금의 순서(세션 → 폴백 공용)를 한 곳에 기록해 향후 잠금 추가 시 교착을 방지한다.

실제 코드는 수정하지 않는다.

## 8. Test Recommendations

- **Unit:** 수집 중 `deleteSessionLineage` 호출 시 차단·안내 반환. 입력: running 상태 세션 + autosave 스냅샷, 기대: 삭제 거부 또는 tombstone에 막힌 재저장.
- **Integration:** History `handleDelete`에서 수집 중 lineage 삭제 시 사용자 메시지 노출. 입력: `isLiveCapturingSession=true` fixture, 기대: 삭제 미수행 + "수집 종료 후 삭제" 안내.
- **Integration:** `deleteAllSessions`와 지연 autosave 동시 실행. 입력: clear 직후 커밋되는 persist 주입, 기대: 최종 목록 비어 있음 또는 명시적 경합 오류.
- **Concurrency:** lineage 삭제 중 rollover 삽입. 입력: 목록 확정 후 새 세그먼트 삽입을 주입, 기대: 잔여 없이 전체 삭제 또는 잔여 보고.
- **Regression:** 기존 저장소 failover 6건 + 설정 동시 변경 + Blob 정리 회귀(`session-store-failover`, `settings-concurrency`, `blob-download-restart`)를 Phase 1 수정 후에도 그대로 통과시킨다.
- **Platform-specific:** Windows 예약 파일명·BOM CSV·시간대(`TZ=Asia/Seoul`/`UTC`) 기존 회귀를 유지하고, 파일명 생성에 ASCII 예약어 입력 케이스(`CON` 위원회명 가정)를 추가해 실패·대체 동작을 고정한다.
- **E2E:** 확장 스모크에 "수집 중 History 삭제 → 부활 없음" 시나리오를 추가한다. 입력: fixture 수집 + 삭제 명령, 기대: 목록에서 제거 유지.

## 9. Final Assessment

| 항목                      | 평가       | 근거                                                                                                            |
| ------------------------- | ---------- | --------------------------------------------------------------------------------------------------------------- |
| Functional Correctness    | Acceptable | 핵심 수집·저장·내보내기·복원 테스트 568개 통과, typecheck 통과. 결함은 삭제 경로에 국한.                        |
| Runtime Stability         | Acceptable | Web Locks+메모리 직렬화, 종료 큐·replay·tombstone이 유지됨. 삭제 경합은 안정성보다 정확성 문제.                 |
| Data Integrity            | Acceptable | 물리 손상 경로 없음. 단 삭제 의사 위반형 부활 2건이 있어 Good은 아님.                                           |
| Error Resilience          | Acceptable | persist/다운로드 폴백·크기 상한·입력 검증이 갖춰짐. 삭제 중 경합의 오류 보고만 부족.                            |
| Cross-platform Robustness | Acceptable | BOM·CRLF·UTC/KST 회귀 존재. macOS/Linux 실측 미실행이므로 Good은 아님.                                          |
| Test Confidence           | Acceptable | 오케스트레이터 회귀 테스트 112건이 게이트에 포함됨(§10). 포트·패널·bootstrap 배선 3개는 e2e 영역으로 제외 유지. |

**실제로 먼저 수정할 문제 3개:**

1. 수집 중인 lineage 삭제가 다음 저장에 부활한다 (ISSUE-001, Medium/Confirmed).
2. 전체 삭제가 전역 직렬화 없이 저장소를 비운다 (ISSUE-002, Medium/Likely).
3. 핵심 오케스트레이터가 커버리지 게이트에서 제외되어 있다 (Confirmed Gap).

## 10. Follow-up (2026-11-29 후속 조치)

본 감사 당일에 위 제안을 구현했다. 코드는 수정했고 아래는 결과 기록이다.

- ISSUE-001/002/003: `src/storage/session-store/public-api/deletions.ts`에 수집 중 가드·lineage 잠금·잔여 재조회(최대 3회)를 적용하고 `tests/session-delete-guards.test.ts`(5건)·`tests/session-lineage-delete-recheck.test.ts`(2건)를 추가했다.
- 구조 변경 조기 감지: `buildCaptureDiagnostics`에 `selectorMissStreak`·`structureWarning`(임계 30, `SELECTOR_MISS_STRUCTURE_WARNING_THRESHOLD`)을 추가하고 `ctx.topFallbackMissStreak`를 연결했으며, Options 수집 진단에 `페이지 구조` 행을 노출했다.
- 커버리지: orchestrator 전체 포함 시 `src/content` 함수 65.17%·브랜치 55.93%로 게이트(80/62) 미달임을 실측했다. 파일별 실측(문장/브랜치/함수 %): ownership 0/0/0, persistence 6.5/2.2/8.3, snapshots 10/14.3/16.7, notices 11.1/16.7/7.1, session-lifecycle 11.3/2.3/4.3, panel-status 28.1/25/30, timers 36/28.6/33.3, helpers 50/50/50, capture-events 54.8/73.3/38.5, fallback-commit 68.4/85/85.7. 기존 회귀 테스트가 있는 `fallback-commit.ts`만 게이트에 포함하고 나머지는 파일 나열로 제외를 유지한다(`vitest.config.ts`). 전체 포함은 별도 테스트 보강 작업으로 남긴다.
- 문서: `CLAUDE.md`의 `??` 손상 불릿을 복원하고, 세션 쓰기 잠금 순서·수집 중 삭제 거부·tombstone 정책(복원 시 되살아남은 의도된 동작)을 §8에 기록했다.

**완료 기록 (2026-11-29 추가 작업)** — §5 Confirmed Gap 해소 결과다.

- orchestrator 회귀 테스트 9개 파일 112건을 추가했다(`tests/runtime-core-timers-notices`·`snapshots-ownership`·`panel-status`·`persistence`·`capture-events`·`session-lifecycle`·`session-commands`·`polling`·`observer-bridge`). 포함 전 실패(보호 부재 5건 등)를 먼저 확인한 뒤 수정·통과시켰다.
- 게이트 포함을 `bindings`·`panel-host`·`lifecycle`(포트·패널 DOM·bootstrap 조립 배선, e2e 영역) 3개 제외로 좁혔다. 포함 직후 실측(문장/브랜치/함수 %): capture-events 91.7/91.7/100, fallback-commit 70.2/85.0/85.7, helpers 100/100/100, notices 91.7/100/100, observer-bridge 94.0/100/100, ownership 64.7/66.7/75.0, panel-status 90.6/100/100, persistence 73.4/88.9/62.5, polling 72.1/93.3/70.0, session-commands 87.1/100/86.7, session-lifecycle 72.0/88.4/56.5, snapshots·timers·context 100.
- E2E 스모크(`EXTENSION_E2E_HEADLESS=1 npm run test:e2e:extension`) 통과: DOM+iframe 수집 → IndexedDB 재조회 → 6종 출력 → 재시작 → JSON·전체 library roundtrip → SW/History 동시 폴백, offscreen 재시작 Blob 유지·취소 정리.
- 최종: 단위 97 files / 689 tests 통과, `npm run verify` exit 0(커버리지 임계·TS7/TS6·lint·parity·build 포함).
- 남은 여지: `session-lifecycle` 함수 56.5%·`persistence` 62.5% 등 추가 보강 가능. Windows 예약 파일명은 파일명 규칙상 도달 불가로 대응 제외를 유지한다.
