# Project Audit — 기능 구현·런타임 안정성 (Round 5)

> 대상: `korea-assembly-cc-chrome` 1.0.18 (Manifest V3 Chrome 확장), 기준 커밋 `a20c318`
> 감사일: 2026-12-13. 범위: 저장소 전체 핵심 흐름(수집 → 자동 저장 → 종료/복구 → History 편집·내보내기·가져오기).
> Round 4 대응(`a20c318`)이 실제로 닫혔는지 재확인한 뒤, 이전 라운드가 다루지 않은 경로를 중심으로 봤다.
> 이전 감사: 2026-11-05 · 2026-12-02 · Round 3(2026-12-10) · Round 4(2026-12-12, 기준 `84d0fb5`). 본문은 git 이력에 있다.
> 대응 상태(2026-12-13): 아래 지적과 수정 계획은 모두 반영했다. 적용 내용과 검증은 [AUDIT_REMEDIATION.md의 Round 5 대응](AUDIT_REMEDIATION.md#round-5-대응)에 있다.
> 이번 작업에서 제품 코드는 수정하지 않았다. 일회성 프로브 테스트는 실행 후 삭제했다.

## 1. Executive Summary

전체 상태는 **양호 (Acceptable)**, 잔여 위험은 **Medium**이다. Critical 결함(광범위한 데이터 파괴,
심각한 보안 사고, 핵심 수집 기능의 전면 장애)은 확인되지 않았다. 단위 테스트 99파일 756건,
TypeScript 7 typecheck, ESLint가 모두 통과한다.

Round 4 지적 7건의 대응은 코드로 확인했다. replay 신구 재확인(`skipIfStoredNewer`), 재큐 실패
카운터 유지, 파트 파일명 groupId, 스니펫 코드 포인트 절단, 목록 메타데이터 조회, 가져오기 합계
상한이 모두 들어가 있다. 다만 카운터 유지 변경은 CLAUDE.md의 "새 스냅샷이면 카운터 초기화" 서술과
어긋난다(§6).

이번에 새로 확인한 문제는 6건이다. 데이터에 영향을 주는 것은 2건(ISSUE-002, ISSUE-003)으로,
둘 다 발동 조건이 좁다. 가장 넓게 영향을 주는 것은 데이터 손상이 아닌 기능 누락이다.
History 내보내기가 Options의 "내보내기에 메모·중요 표시" 설정을 전달하지 않는다(ISSUE-001).

| ID        | 제목                                                                     | 심각도 | 우선순위 | 신뢰도                           |
| --------- | ------------------------------------------------------------------------ | ------ | -------- | -------------------------------- |
| ISSUE-001 | History 내보내기가 "메모·중요 표시 포함" 설정을 무시함                   | Medium | P2       | Confirmed (실행 경로)            |
| ISSUE-002 | 늦게 도착한 running 자동 저장이 종료 기록을 되돌리고 끝 자막을 잘라냄    | Medium | P2       | Likely (저장 동작은 프로브 확인) |
| ISSUE-003 | 시간대 오프셋 타임스탬프 가져오기가 더 최신 로컬 기록을 덮어씀           | Medium | P3       | Confirmed (프로브)               |
| ISSUE-004 | 내보내기 시간 범위가 세션 전환 뒤에도 남아 전체 내보내기를 조용히 걸러냄 | Low    | P3       | Likely                           |
| ISSUE-005 | dead-letter 진단 목록이 큐 항목 해소 뒤에도 남음                         | Low    | P3       | Confirmed (프로브)               |
| ISSUE-006 | 시작 정리가 잠금·소유권 확인 없이 읽은 시점의 기록으로 덮어씀            | Low    | P3       | Likely (교차 실행은 프로브 확인) |

**데이터 손상 가능성:** 두 경로뿐이다. ISSUE-002는 메시지 재전송 순서가 뒤바뀔 때 종료 직전
수백 ms의 자막과 종료 상태를 잃는다. ISSUE-003은 표준 형식(`toISOString`, UTC `Z`)이 아닌
타임스탬프를 담은 JSON을 가져올 때만 발생한다. 확장이 직접 만든 백업·내보내기 JSON은 항상
UTC `Z` 형식이므로 일반 백업·복원 왕복에서는 발생하지 않는다.

## 2. Project Understanding

- **목적:** 국회 의사중계(`assembly.webcast.go.kr`, 보조 `webcast.assembly.go.kr`)의 AI 자막을
  실시간 수집해 로컬에 저장·검색·편집하고 TXT/SRT/VTT/JSON/MD/CSV로 내보낸다. 서버 전송은 없다.
- **구조:** Vite + `@crxjs` + React + TypeScript. 런타임 의존성은 `react`/`react-dom`뿐이다.
  - Content script(all frames): `content-script.ts` → `app/runtime/orchestrator/runtime-core/*`.
    상태 bag `ctx`가 있고, `captureLifecycleLock`으로 start/stop/save/export를 직렬화한다.
  - Page world: `injected-observer/*`(MutationObserver, 토큰·nonce 검증 브리지).
  - Service worker: `service-worker.ts` + `service-worker-commands.ts`. 명령 분기, persist,
    export(offscreen Blob → data URL 폴백), startup replay·정리를 맡는다.
  - UI: in-page 패널(closed shadow), popup, History, Options, 실험형 sidepanel.
- **핵심 실행 흐름(이번에 추적한 경로)**
  - 수집: observer/polling 이벤트 → `handleTopFrameEvent` → subtitle pipeline commit →
    `scheduleRunningPersist`(타이머) → `PERSIST_SESSION_RECORD` → SW `updateRunningSession`
    → `writeMutatedSessionRecord`(세션 Web Lock → IDB `readwrite` 트랜잭션, 실패 시 폴백).
  - 종료: `stopCaptureUnlocked` → 대기 이벤트 drain → 타이머 해제 → stopped 스냅샷 →
    소유권 해제 → `saveSession`. 실패하면 종료 큐(`queueExitPersistRecord`)와 메모리 guard에 남긴다.
  - 페이지 이탈: `persistStoppedSnapshotForPageExit` → 큐 적재 + 백그라운드 저장(1회 재시도).
  - 시작: `onStartup`/`onInstalled` → `replayQueuedExitPersistRecords` →
    `closeRunningSessionsOnStartup`. History 진입 시에는 잠금 안에서
    `closeOrphanedRunningSessions`를 실행한다.
  - History: 목록·검색 → 상세 편집(`updateSessionContent`/`updateSessionMetadata`) → 내보내기
    (`DOWNLOAD_SESSION_EXPORT` / `DOWNLOAD_SESSION_LINEAGE_EXPORT`) → 가져오기
    (`parseSessionImportPayload` → `importSessionRecords`, 잠금 안 최신 우선).
- **저장 방식:** IndexedDB(schema 5, `sessions` + entry chunk store)를 우선 쓰고, 실패하면
  `chrome.storage.local` 사본, 그다음 메모리를 쓴다. 종료 큐·tombstone·진단·소유권 스냅샷·설정은
  `chrome.storage.local`에 둔다.
- **외부 의존성:** Chrome API(storage, downloads, offscreen, scripting, sidePanel, tabs),
  Web Locks, 의사중계 페이지 DOM. 네트워크 요청(서버 전송)은 없다.

## 3. Audit Coverage & Limitations

**읽은 문서·설정:** README, AGENTS.md, CLAUDE.md, GEMINI.md(관련 절), 이전 `PROJECT_AUDIT.md`
(Round 4), `AUDIT_REMEDIATION.md`, `DEPLOYMENT.md`(다음 묶음 절), `package.json`,
`vitest.config.ts`, Round 4 대응 커밋 `a20c318`의 제품 코드 diff 전체.

**직접 읽은 코드(함수 전체 또는 호출 범위)**

- 종료·복구: `persist-recovery/queue.ts`(전문), `persist-recovery/diagnostics.ts`(dead-letter),
  `public-api/startup.ts`(전문), `background/startup-persistence.ts`(전문),
  `service-worker.ts`(메시지·startup 배선), `service-worker-commands.ts`(전문).
- 저장: `public-api/mutations.ts`(`saveSession`·`updateRunningSession`·`updateSessionContent`),
  `mutations-internal.ts`(전문), `session-write-queue.ts`(전문), `normalize.ts`
  (`normalizeSessionRecord`, `mergeCaptureSnapshotWithStoredEdits`), `idb/records.ts`(상태별 목록).
- 수집 런타임: `runtime-core/persistence.ts`(전문), `session-lifecycle.ts`(전문),
  `session-commands.ts`(전문), `ownership.ts`, `capture-ownership.ts`(가드·고아 판정),
  `shared/chrome-api.ts`(메시지 재시도), `content/autosave.ts`(타이머).
- 내보내기·가져오기: `export-payload.ts`, `export-entry-filter.ts`, `public-api/import-export.ts`
  (`importSessionRecords`, lineage export), `session-backup.ts`(레코드 살균),
  `history/app/hooks/useHistoryTransfer.ts`(내보내기·시간 범위), `history-view-state.ts`,
  `history/app/App.tsx`(훅 배선), `SessionDetailPanel.tsx`(내보내기 UI), `options/app/App.tsx`
  (복구 진단 표시), `options/app/settings-helpers.ts`(토글 문구).

**분석 도구**

- CodeGraph MCP(`codegraph_explore`)로 export 경로(`createSessionExportPayload` →
  `filterEntriesByTimeRange`, 호출자·blast radius)를 조회했다. 프롬프트 제출 시 자동 주입된
  CodeGraph 컨텍스트(History 장기 작업 훅)도 참고했다. 나머지 호출 관계는 `grep`과 직접 열람으로
  추적했고, CodeGraph 결과도 직접 열람으로 대조했다. 인덱스를 새로 만들지는 않았다.
- 일회성 프로브 테스트(`tests/` 임시 파일, 실행 후 삭제, 작업 트리 clean 확인)로 4개 동작을
  재현했다. 결과는 각 이슈에 그대로 적었다.

**실행한 검증**

- `npx vitest run`: **99 files / 756 tests passed**.
- `npm run typecheck`(TS7), `npm run lint`: 통과.
- 프로브 P1–P4: 아래 ISSUE-002·006·005·003에 출력 인용.

**실행하지 않은 검증 (사실로 주장하지 않음)**

- `npm run verify` 전체(TS6, coverage 임계, production audit, build), `npm run test:e2e:extension`,
  `npm run test:timezone`. 이번 감사가 제품 코드를 바꾸지 않았고 Round 4에서 통과가 기록돼 있어
  생략했다. 이번 결론에 이 결과는 쓰지 않았다.
- 실제 방송(본회의·상임위) 수집, 브라우저 재시작·확장 업데이트 시점의 실제 메시지 순서,
  Edge 등 다른 Chromium 브라우저.
- 데스크톱 형제 저장소의 구현(계약 파일만 확인).

## 4. Findings

### [ISSUE-001] History 내보내기가 "메모·중요 표시 포함" 설정을 무시함

- 위치: `src/history/app/hooks/useHistoryTransfer.ts:44-56`(`HistoryTransferDeps`에 필드 없음),
  `:183-203`(두 내보내기 메시지), `src/history/app/App.tsx:53-61`(훅 배선).
  설정이 쓰이는 곳은 `src/storage/session-store/export-payload.ts:46,88`이다.
- 심각도 및 우선순위: **Medium / P2**. 문서화된 기능이 주 사용처에서 동작하지 않는다.
  데이터 손상은 없다.
- 신뢰도: **Confirmed** (실행 경로 추적).
- 문제 및 발생 조건: Options의 "내보내기에 메모·중요 표시" 토글(`settings-helpers.ts:125-129`:
  "TXT에 중요 표시와 메모를 함께 넣습니다.")을 켜고 History에서 TXT로 내보내면 메모·중요
  표시가 빠진다. History 설정에는 `txtExportEntryNotesEnabled`가 읽혀 있다
  (`history-view-state.ts:80`). 그러나 `useHistoryTransfer`는 이 값을 받지 않는다.
  `DOWNLOAD_SESSION_EXPORT`/`DOWNLOAD_SESSION_LINEAGE_EXPORT` 메시지에도 넣지 않는다.
  SW(`service-worker-commands.ts:379,400`)는 `undefined`를 그대로 넘기고,
  `createSessionExportPayload`의 기본값 `false`가 적용된다.
- 실제 영향: entry 메모·중요 표시를 만들고 편집하는 곳은 History뿐이다. 그 History에서
  메모 포함 TXT를 받을 방법이 없다. in-page 패널 TXT 내보내기(`session-commands.ts:240`)는
  설정을 전달하지만, 패널에서는 메모를 편집할 수 없다. 분할 저장(`handleSplitLineageExport`)도
  같은 필드를 빠뜨린다.
- 코드·테스트 근거: 위 위치. `tests/history-view-state.test.ts`는 설정 추출만 검증한다.
  History 내보내기 메시지에 이 필드가 실리는지 검증하는 테스트는 없다.
- 반증 검토 및 보호 장치: SW가 요청에 값이 없을 때 저장된 설정을 읽는 경로는 없다
  (`handleBackgroundCommand`는 message 필드만 사용한다). 의도적으로 제외했다는 주석·문서도 없다.
  CLAUDE.md §7.1은 TXT가 설정에 따라 메모·중요 표시를 포함할 수 있다고 적는다.
- 호출 관계 및 영향 범위: `App` → `useHistoryTransfer.handleExport`/`handleSplitLineageExport`
  → SW → `exportSessionData`/`exportSessionLineageData` → `createSessionExportPayload` →
  `exportTxt`. TXT만 영향을 받는다(다른 형식은 이 옵션을 쓰지 않는다).
- 권장 수정 방향: `HistoryTransferDeps`에 `txtExportEntryNotesEnabled`를 추가한다. App에서
  `detail`(또는 history settings) 값을 넘기고, 세 메시지(일반·lineage·분할)에 모두 싣는다.
  수정 범위는 훅·App 두 파일이다.
- 회귀 테스트: 설정 `txtExportEntryNotesEnabled: true` 상태에서 History TXT·선택 TXT·lineage TXT
  버튼을 누르면 `sendRuntimeMessage`가 받는 메시지에 `txtExportEntryNotesEnabled: true`가
  있어야 한다. `false`이면 `false`여야 한다.

### [ISSUE-002] 늦게 도착한 running 자동 저장이 종료 기록을 되돌리고 끝 자막을 잘라냄

- 위치: `src/storage/session-store/public-api/mutations.ts:225-267`(`updateRunningSession`),
  `normalize.ts:299-314`(`mergeCaptureSnapshotWithStoredEdits`), 트리거
  `src/shared/chrome-api.ts:42-66`(일시 오류 재전송, 80/160ms 지연).
- 심각도 및 우선순위: **Medium / P2**. 결과는 데이터 유실과 상태 불일치이지만 발동 조건이 좁다.
- 신뢰도: **Likely**. 저장 계층 동작은 프로브 P1로 **Confirmed**했다. 실제 확장에서 메시지
  순서가 뒤바뀌는 상황은 재현하지 않았다.
- 문제 및 발생 조건: `updateRunningSession`은 저장본의 상태·시각을 확인하지 않는다.
  저장본이 이미 `stopped`이고 더 최신이어도, 들어온 running 스냅샷을 기준으로 병합하고
  `status: "running"`, `endedAt: null`로 덮는다. 병합은 스냅샷 entry를 기준으로 하므로
  저장본에만 있는 entry(종료 직전 commit분)는 버린다. Round 4가 replay 경로에 넣은
  `skipIfStoredNewer` 보호가 이 경로에는 없다.
  - 프로브 P1(실행 후 삭제): running(`a`) 저장 → stopped(`a`,`b`) 저장 → 같은 running(`a`)
    재도착. 출력: `afterStop: {status:"stopped", n:2}` → `after: {status:"running",
endedAt:null, n:["a"]}`.
- 도달 경로: 메시지가 순서대로 도착하면 안전하다. SW 핸들러가 동기적으로 Web Lock을 요청하므로
  도착 순서대로 직렬화된다(`session-write-queue.ts:61-71`). 문제는 `sendRuntimeMessage`가
  `Receiving end does not exist`·`message port closed`류 일시 오류를 받고 80ms·160ms 뒤
  **같은(이전) 스냅샷**을 다시 보낼 때다. 그사이 사용자가 수집 종료를 눌러 stopped 저장이 먼저
  끝나면 재전송본이 뒤에 도착한다. `persistSessionRecordInBackground`의 즉시 1회 재시도도
  같은 성질이다(`persistence.ts:136-143`).
- 실제 영향: History에서 종료한 회의가 "수집 중"으로 보인다. 그동안 삭제·구조 편집이 막힌다
  (heartbeat는 해제됐으므로 5분 뒤 고아 판정으로 닫힌다). 종료 직전 수백 ms 사이에 commit된
  자막은 영구 유실된다. 종료 큐는 stopped 저장 성공 시 이미 정리됐으므로 복구 기회가 없다.
- 코드·테스트 근거: 위 위치. 기존 테스트는 running 갱신(`session-store.test.ts`
  "updates running sessions in place")과 tombstone 거부만 다루고, stopped 위의 running 쓰기는
  다루지 않는다.
- 반증 검토 및 보호 장치:
  - `stopCaptureUnlocked`는 저장 전에 `clearRunningPersistTimer`를 호출하므로 새 타이머는
    발사되지 않는다(`session-lifecycle.ts:428`). 문제가 되는 것은 이미 전송 중인 요청의 재전송뿐이다.
  - 일시 메시징 오류는 MV3에서 드물다(SW 기동·종료 경계). 그래서 우선순위를 P2로 낮게 둔다.
  - 이후 자동 저장이 다시 오지 않으므로(수집 종료 상태) 스스로 복구되지 않는다.
- 호출 관계 및 영향 범위: content `scheduleRunningPersist`/`persistSessionRecordInBackground`
  → SW `PERSIST_SESSION_RECORD`(running) → `updateRunningSession`. 내보내기 중 running 저장
  (`exportCurrentSessionUnlocked`)도 같은 함수를 쓴다.
- 권장 수정 방향: `updateRunningSession` mutator에서 `latest`가 `running`이 아니고
  `latest.updatedAt`이 스냅샷 `session.updatedAt`보다 최신이면 쓰지 않고 `latest`를 반환한다
  (`saveSession`의 `skipIfStoredNewer`와 같은 패턴). 스냅샷 `updatedAt`은 content의
  `state.updatedAt`(`subtitle-models.ts:255`)이고, stopped 저장은 SW 현재 시각으로 찍히므로
  비교가 성립한다. ISSUE-006(시작 정리가 live 기록을 닫는 경우)과 함께 고쳐야, 정상적으로
  다시 열려야 할 기록이 막히지 않는다. 시작 정리를 heartbeat 인식으로 바꾸는 것이 선행이다.
- 회귀 테스트: running(T1, `a`) 저장 → stopped(T2, `a`,`b`) 저장 → running(T1, `a`) 재도착.
  기대: `status === "stopped"`, entry `a`,`b` 유지, `endedAt` 유지. 대조군: stopped(T1) 위에
  running(T2>T1)이 오면 기존처럼 running으로 갱신된다.

### [ISSUE-003] 시간대 오프셋 타임스탬프 가져오기가 더 최신 로컬 기록을 덮어씀

- 위치: `src/storage/session-backup.ts:41-47`(`isValidDateString`: `Date.parse`만 확인),
  `:268-270`(값을 그대로 보존), `normalize.ts:159-164`(`preserveTimestamps` 시 그대로 사용),
  `public-api/import-export.ts:185,253`(`localeCompare` 문자열 비교로 신구 판정).
- 심각도 및 우선순위: **Medium / P3**. 데이터 유실이지만 비표준 JSON에서만 발생한다.
- 신뢰도: **Confirmed** (프로브 P4).
- 문제 및 발생 조건: 가져오기는 `Date.parse`가 성공하는 모든 문자열을 `updatedAt`으로
  받아들이고 정규화하지 않는다. 그 뒤 신구 판정은 문자열 사전순이다.
  `"2026-03-10T18:00:00+09:00"`(UTC 09:00)과 로컬 `"2026-03-10T10:00:00.000Z"`(UTC 10:00)를
  비교하면 `"18" > "10"`이므로 실제로는 1시간 오래된 가져오기본이 "최신"으로 판정된다.
  - 프로브 P4 출력: `summary: {updatedCount:1}`, 저장본 `updatedAt: "2026-03-10T18:00:00+09:00"`,
    entry `["a"]`(로컬에만 있던 `b` 유실). `olderMs: 1773133200000 < localMs: 1773136800000`.
- 실제 영향: 로컬 편집(분할·병합으로 생긴 entry, 교정 텍스트)이 사라진다. 비표준 문자열은
  저장소에 남아, 이후 IDB·폴백 조정(`selectLatestBackendRecord`), tombstone 비교, 종료 큐
  freshness에서도 같은 오판을 반복할 수 있다.
- 코드·테스트 근거: 위 위치. 가져오기 테스트는 모두 `toISOString` 형식 타임스탬프를 쓴다.
- 반증 검토 및 보호 장치: 확장이 만든 백업·내보내기 JSON은 항상 `toISOString()`(UTC `Z`)
  형식이다. 따라서 이 확장끼리의 백업·복원 왕복에서는 발생하지 않는다. 발동하려면 손으로
  고친 JSON이나 외부 도구가 만든 JSON(예: Python `isoformat()`의 `+09:00`)이 필요하다.
  invalid timestamp 거부 규칙(CLAUDE.md §7.2)은 파싱 불가만 막고 형식 통일은 하지 않는다.
- 호출 관계 및 영향 범위: History 가져오기 → `parseSessionImportPayload` →
  `sanitizeStoredSessionRecord` → `importSessionRecords` → `writeMutatedSessionRecord`.
  `startedAt`·`createdAt`·`endedAt`·`pinnedAt`·entry 시각도 같은 방식으로 보존되어 정렬에 영향을 준다.
- 권장 수정 방향: 살균 단계에서 유효한 날짜 문자열을 `new Date(value).toISOString()`으로
  정규화한다. 비교 지점들은 이미 같은 형식을 전제하므로 입구 한 곳만 고치면 된다.
  이미 저장된 비표준 값은 다음 쓰기에서 자연히 갱신되지만, 필요하면 읽기 정규화로 보완한다.
- 회귀 테스트: P4와 같은 입력에서 `keptCount === 1`, 로컬 entry 유지. 오프셋 시각이
  실제로 더 최신이면 `updatedCount === 1`이고, 저장된 `updatedAt`은 `Z` 형식이어야 한다.

### [ISSUE-004] 내보내기 시간 범위가 세션 전환 뒤에도 남아 전체 내보내기를 조용히 걸러냄

- 위치: `src/history/app/hooks/useHistoryTransfer.ts:86-88`(앱 수명 동안 유지되는 state),
  `:142-159`(`resolveExportTimeRange`를 모든 내보내기에 적용), `SessionDetailPanel.tsx:592-630`
  (접이식 `details` 안의 입력).
- 심각도 및 우선순위: **Low / P3**. 사용자가 보는 결과물이 틀릴 수 있으나 다시 받으면 된다.
- 신뢰도: **Likely** (코드 경로 확정, 브라우저 UI로는 실행하지 않음).
- 문제 및 발생 조건: 시간 범위 state를 초기화하는 곳은 "시간 범위 지우기" 버튼뿐이다.
  회의 A에서 범위를 넣고 회의 B를 열어 기본 `TXT` 버튼을 누르면 A의 절대 시각 범위가 B에
  적용된다. 범위가 겹치지 않으면 entry 0건 파일이 만들어진다. `createSessionExportPayload`에는
  0건 가드가 없다. 그래도 성공 메시지("TXT 파일 저장을 시작했습니다.")가 나오고, 범위 적용
  사실은 표시되지 않는다.
- 실제 영향: 빈 파일 또는 일부만 담긴 파일을 받고도 전체 파일로 오인할 수 있다.
  저장 데이터는 바뀌지 않는다.
- 반증 검토 및 보호 장치: 안내 문구("비워 두면 전체 구간을 내보냅니다.")는 범위가 기본 버튼에도
  적용된다는 설계를 보여 준다. 접이식 영역이 열린 채로 남아 있으면 사용자가 볼 수도 있다.
  결함은 설계가 아니라 세션 전환 시 유지와 무음 0건 처리다. 분할 저장은 범위를 적용하지 않아
  같은 화면 안에서도 동작이 다르다.
- 권장 수정 방향: 선택 세션·lineage가 바뀌면 범위를 비운다(또는 세션 id별로 보관한다).
  범위 적용 결과가 0건이면 다운로드 대신 안내한다. 성공 메시지에 범위 적용 여부를 표시한다.
- 회귀 테스트: 세션 A에서 범위 입력 → 세션 B 선택 → 범위 입력값이 비어 있고 메시지에
  `timeRange`가 없어야 한다. 범위 결과 0건이면 `sendRuntimeMessage`를 호출하지 않고 안내 문구를 표시해야 한다.

### [ISSUE-005] dead-letter 진단 목록이 큐 항목 해소 뒤에도 남음

- 위치: `src/storage/persist-recovery/diagnostics.ts:68-98`(추가·해제),
  `public-api/startup.ts:209-249`(해제는 replay 저장 성공 시에만), 표시
  `src/options/app/App.tsx:947-967`.
- 심각도 및 우선순위: **Low / P3**. 진단 표시만 틀린다. 데이터 영향은 없다.
- 신뢰도: **Confirmed** (프로브 P3).
- 문제 및 발생 조건: `lastReplayDeadLetterSessionIds`에서 id를 지우는 경로는 replay의
  `saveSession` 성공 직후 하나뿐이다. 아래 경로로 큐 항목이 사라지면 id가 남는다.
  - 수동 재시도에서 저장본이 더 최신이라 skip된 경우(큐는 정리됨).
  - 세션 삭제(큐·tombstone 정리).
  - 같은 탭에서 실패 guard 재시도(`ensureFailedStoppedSessionResolved`)나 정상 저장이 성공해
    `clearQueuedExitPersistRecordsUpTo`가 큐를 비운 경우.
  - 프로브 P3 출력: `summaryA: {skippedCount:1}`, `queue: []`, `deadLetter: ["p3a","p3b"]`.
- 실제 영향: Options에 "대기 중인 복구 0건"과 "재시도 중단된 복구 2건"이 함께 표시된다.
  사용자는 "복구 다시 시도"를 눌러도 해소되지 않는 항목을 보게 된다. 목록 상한은 100개이고
  `slice(0, 100)`이 앞쪽을 남긴다. 낡은 id가 100개 쌓이면 새 dead-letter 등록이 무시되고,
  해당 항목은 startup마다 재시도된다. 다만 100개 누적은 비현실적이라 영향으로 세지 않는다.
- 반증 검토 및 보호 장치: dead-letter 판정 자체(`failedAttempts`)는 큐 레코드에 있어
  큐가 비면 함께 사라진다. 목록만 낡는다.
- 권장 수정 방향: replay 시작 시 dead-letter 목록을 현재 큐 id와 교집합으로 정리한다
  (`listQueuedExitPersistRecords` 결과를 이미 읽고 있다). skip 경로에서도 해제를 호출한다.
- 회귀 테스트: P3 시나리오에서 replay 뒤 `readPersistReplayDeadLetterSessionIds()`가 `[]`이어야 한다.

### [ISSUE-006] 시작 정리가 잠금·소유권 확인 없이 읽은 시점의 기록으로 덮어씀

- 위치: `src/storage/session-store/public-api/startup.ts:276-392`
  (`closeRunningSessionsOnStartup`), 호출 `src/background/service-worker.ts:586-592`
  (`onStartup`·`onInstalled`).
- 심각도 및 우선순위: **Low / P3**. 대부분 다음 자동 저장으로 스스로 복구된다.
- 신뢰도: **Likely**. 교차 실행 동작은 프로브 P2로 **Confirmed**했다(목록 조회 직후 훅으로
  자동 저장을 끼워 넣음). 실제 브라우저 기동 순서는 재현하지 않았다.
- 문제 및 발생 조건: 이 함수는 running 기록을 한 트랜잭션에서 읽는다. 그 뒤 세션 Web Lock 없이
  별도 트랜잭션에서 그 시점 내용으로 `stopped`를 쓴다. heartbeat·최근 갱신 확인도 없다.
  History 쪽 `closeOrphanedRunningSessions`(같은 파일 402-472, 잠금 안 재확인 + 소유권 확인)와
  대조된다. `autoStartEnabled` 기본값이 `true`(`shared/constants.ts:86`)이므로, 브라우저가 의사중계
  탭을 복원하면서 수집이 자동 시작될 수 있다. 그 수집의 자동 저장이 replay가 도는 동안 끼어들면
  다음 둘이 가능하다. (a) 살아 있는 수집 기록이 `stopped`로 닫힌다. (b) 목록 조회와 쓰기
  사이에 들어온 최신 entry를 낡은 내용으로 덮는다.
  - 프로브 P2 출력: 조회 뒤 `a,b,c` 자동 저장 → 정리 결과 `status:"stopped"`, entry `["a"]`.
- 실제 영향: 수집이 계속되면 다음 자동 저장이 전체 스냅샷으로 다시 쓰므로 entry·상태가
  복구된다. 영구 유실은 그 짧은 창 안에 사용자가 수집을 종료해 stopped 저장까지 끼어든 경우에만
  생긴다. ISSUE-002를 고칠 때 이 함수가 live 기록을 닫으면, 정상적인 재개 쓰기와 충돌할 수 있다.
- 반증 검토 및 보호 장치: 확장 업데이트(`onInstalled`)에서는 기존 content script가 무효화되므로
  live 수집이 없다. 이 경우 무조건 닫는 동작이 맞다. 위험 창은 브라우저 기동 + 자동 시작 +
  첫 commit의 겹침으로 좁다.
- 권장 수정 방향: 기록별로 `writeMutatedSessionRecord`(세션 잠금 + 잠금 안 재확인)를 쓰고,
  `isOrphanedRunningRecord`와 같은 heartbeat 인식 판정을 적용한다. 업데이트 직후처럼 무조건 닫아야
  하는 경우는 `onInstalled`의 `reason`으로 구분한다. 즉, 구현을 `closeOrphanedRunningSessions`로
  수렴시키고, startup 전용 차이만 옵션으로 남긴다.
- 회귀 테스트: P2처럼 조회 직후 자동 저장을 끼워 넣으면 결과는 최신 entry(`a,b,c`)여야 하고,
  heartbeat가 살아 있으면 상태는 `running`으로 유지되어야 한다.

## 5. Potential Functional Gaps

**확인된 공백 (코드·테스트로 뒷받침)**

- History 내보내기 메시지 내용(옵션 필드)을 검증하는 테스트가 없다(ISSUE-001이 통과한 이유).
- `updateRunningSession`이 stopped/saved 저장본 위에 쓰이는 경우의 테스트가 없다(ISSUE-002).
- 가져오기 테스트가 UTC `Z` 형식 타임스탬프만 쓴다(ISSUE-003).
- dead-letter 목록 해제는 replay 성공 경로에서만 검증된다(ISSUE-005).

**가능성 높은 공백 (코드 근거 강함, 실행 미확인)**

- 선택 내보내기는 SW에서 `message.entryIds?.includes(entry.id)`로 거른다
  (`service-worker-commands.ts:367-370`, `import-export.ts:323-326`). 선택 수 × entry 수만큼
  비교한다. lineage 전체 선택(수만 건)에서는 SW 이벤트 루프가 수 초 막혀 그동안 다른 탭의 자동
  저장 응답이 늦어질 수 있다. `Set`으로 바꾸면 해소된다. 측정은 하지 않았다.
- `listQueuedExitPersistRecords`와 `recoverOrphanedExitPersistRecords`가 각각
  `chrome.storage.local.get(null)`로 저장소 전체를 읽는다. replay 1회에 최소 2번이다.
  IDB 장애로 폴백 본문이 `chrome.storage.local`에 크게 쌓인 환경(`unlimitedStorage`)에서는
  시작·Options 진입 비용이 커진다. 정확성 문제는 아니다.

**검증 필요 가설 (Speculative, 이슈 아님)**

- SW가 replay 도중 종료되면 다음 startup에서 같은 레코드부터 다시 돈다. 레코드 단위 원자성과
  `skipIfStoredNewer` 덕에 중복 저장은 무해해 보이나, 그 시점을 겹친 테스트는 없다.
- Round 4 이후 dead-letter 판정은 재큐에도 유지된다. 이미 dead-letter인 세션에 같은 탭에서
  새 종료 스냅샷이 들어오면 startup replay는 이를 계속 건너뛴다(수동 재시도만 처리).
  의도된 트레이드오프로 보이지만, 문서와 다르므로 §6에 적었다.

## 6. Documentation Mismatches

- `CLAUDE.md:301`("새 종료 스냅샷이 들어오면 카운터가 초기화됩니다")과 `CLAUDE.md:313`
  (§8.1 "새 종료 스냅샷 enqueue 시 failedAttempts 초기화")은 Round 4 ISSUE-002 대응 뒤 코드와
  반대다. `queue.ts:70-79`는 기존 카운터를 유지한다. dead-letter 목록도 재큐로 풀리지 않는다.
- `CLAUDE.md:602`("`listQueuedExitPersistRecords`는 인덱스와 keyed read, `get(null)`은
  재구성 때만")와 `persist-recovery/keys.ts:4` 주석은 현재 코드(`queue.ts:123`, 항상 전체
  스캔)와 다르다. 2026-09-09 delta(ISSUE-003, 전체 스캔 도입)가 이를 대체했지만 앞 서술이 남아
  있어 CLAUDE.md 안에서 서로 모순된다.
- Options 토글 문구 "TXT에 중요 표시와 메모를 함께 넣습니다."(`settings-helpers.ts:127-128`)와
  CLAUDE.md §7.1은 History 내보내기에서 사실이 아니다(ISSUE-001).
- `AUDIT_REMEDIATION.md:3`은 "최신 감사와 후속 수정은 Round 3 감사"라고 적는다. 같은 문서에
  Round 4 대응 절이 이미 있으므로 머리말이 낡았다.
- `src/storage/types.ts:283-289`의 `SessionStoreApi.saveSession` 옵션 선언에
  `skipIfStoredNewer`가 없다. 구현(`mutations.ts:179-185`)과 인터페이스가 다르다. 런타임 영향은
  없고 타입 계약만 어긋난다.
- 알려진 이전 불일치(재확인): CLAUDE.md·GEMINI.md가 `legacy/`를 언급하지만 체크아웃에 해당
  디렉터리가 없다. CLAUDE.md:291이 "Git 추적 대상으로 전제하면 안 됩니다"라고 단서를 달고 있어
  결함은 아니다.

## 7. Recommended Fix Plan

**즉시 수정 (작고 확정적)**

1. ISSUE-001: History 내보내기 3경로에 `txtExportEntryNotesEnabled` 전달. 난이도 하(30분, 테스트 포함).
2. ISSUE-003: 가져오기 살균에서 날짜 문자열을 `toISOString()`으로 정규화. 난이도 하(1시간,
   오프셋·날짜 전용 입력 테스트 포함).
3. 문서: CLAUDE.md:301·313·602, `keys.ts` 주석, `AUDIT_REMEDIATION.md` 머리말, `types.ts` 옵션 선언.
   난이도 하.

**안정성 개선 (의존 순서 있음)**

4. ISSUE-006 → ISSUE-002 순서. 먼저 시작 정리를 잠금 + heartbeat 인식으로 바꿔
   (`closeOrphanedRunningSessions`로 수렴, `onInstalled` reason 분기) live 기록을 닫지 않게 한다.
   그다음 `updateRunningSession`에 "저장본이 종료 상태이고 더 최신이면 건너뜀" 가드를 넣는다.
   순서를 바꾸면, 시작 정리가 닫은 live 기록을 다음 자동 저장이 다시 여는 기존 자가 복구가
   가드에 막힐 수 있다. 난이도 중(반나절, 교차 실행 테스트 포함).
5. ISSUE-005: replay 시작 시 dead-letter 목록을 현재 큐와 교집합으로 정리하고, skip 경로에서도
   해제한다. 난이도 하.
6. ISSUE-004: 세션 전환 시 범위 초기화 + 0건 안내 + 성공 메시지에 범위 표시. 난이도 하.

**구조 개선 (기회 될 때)**

7. 선택 내보내기 필터를 `Set` 기반으로 바꾼다(§5).
8. 종료 큐 조회를 인덱스 + keyed read로 되돌리고, 전체 스캔은 고아 복구 주기에만 쓴다(§5, 문서 정합 포함).
9. freshness 비교를 `localeCompare` 문자열 비교에서 `Date.parse` 기반 공용 헬퍼로 모은다.
   ISSUE-003의 입구 정규화가 1차 방어이고, 이것은 2차 방어다.

## 8. Test Recommendations

- **단위**
  - ISSUE-002: stopped 위 running 재도착(유지), 오래된 stopped 위 최신 running(갱신) 쌍.
  - ISSUE-003: `+09:00` 오프셋·날짜 전용(`2026-03-10`) 입력의 정규화와 최신 판정.
  - ISSUE-005: skip·삭제·정상 저장 경로 뒤 dead-letter 목록 비움.
- **컴포넌트(History, jsdom)**
  - ISSUE-001: 설정별 내보내기 메시지 필드 단언(일반·선택·lineage·분할).
  - ISSUE-004: 세션 전환 후 범위 초기화, 0건 결과 안내.
- **통합·동시성**
  - ISSUE-006: 목록 조회 직후 자동 저장 끼워 넣기(P2 패턴, `vi.mock`으로 records 래핑).
    heartbeat가 살아 있으면 닫지 않는다.
  - content 측: `sendRuntimeMessage` 첫 시도가 일시 오류로 실패하는 동안 stop을 실행하는
    시나리오(fake timer). 최종 저장 상태가 `stopped`여야 한다.
- **E2E(Chromium, `scripts/extension-smoke.mjs`)**
  - History에서 메모 포함 TXT 내보내기 내용 확인(ISSUE-001 회귀).
  - 백업 JSON의 `updatedAt`을 오프셋 형식으로 바꿔 가져오기 → 로컬 최신본 유지 확인.
- **플랫폼**
  - 기존 KST 3종(`npm run test:timezone`)을 유지한다. ISSUE-003 테스트는 TZ와 무관하게
    고정 오프셋 문자열을 쓰므로 KST/UTC 양쪽에서 같은 결과여야 한다.
- **불안정 테스트:** 이번 실행(756건)에서 실패·재시도는 없었다. stderr의 오류 로그는 실패
  시나리오 테스트의 의도된 출력이다.

## 9. Final Assessment

- **기능 정확성: 높음, 단 1건 기능 누락.** 수집·저장·종료·복구·검색·백업의 핵심 계약은 코드와
  테스트로 일관되게 지켜진다. History의 메모 포함 내보내기만 설정이 전달되지 않는다(ISSUE-001).
- **안정성: 양호.** 세션 단위 Web Lock, IDB 트랜잭션 내 read-modify-write, 폴백·큐·guard의
  다중 방어가 일관된다. 남은 위험은 잠금 밖에서 판단하는 두 지점(시작 정리, running 쓰기의
  신구 미확인)이다.
- **데이터 무결성: 양호, 좁은 조건의 유실 경로 2개.** ISSUE-002(메시지 재전송 역전)와
  ISSUE-003(비표준 타임스탬프 가져오기)이다. 둘 다 수정이 작고 국소적이다. 확장 자체 백업 왕복과
  정상 순서의 저장에서는 유실을 찾지 못했다.
- **오류 복구: 양호.** 종료 큐·dead-letter·수동 재시도·고아 정리가 닫힌 루프를 이룬다.
  진단 표시의 낡은 목록(ISSUE-005)만 루프 바깥에 남는다.
- **호환성: 양호.** 버전 1.0.18 일치, 타임존 회귀 스크립트가 있다. 타임스탬프 형식 정규화
  부재(ISSUE-003)가 시간대 관련 잔여 위험이다. 다른 Chromium 브라우저는 검증 범위 밖이다.
- **테스트 신뢰도: 높음(검증된 범위 내).** 756건 전부 통과하고 프로브 4건이 문제 동작을 재현했다.
  다만 UI가 SW에 보내는 메시지 필드와 메시지 순서 역전 같은 경계는 테스트 공백이다.

**가장 먼저 수정할 문제 (최대 3개)**

1. **ISSUE-001** (Medium/P2): 사용자에게 보이는 기능 누락이고, 수정이 가장 작다.
2. **ISSUE-002** (+ 선행 ISSUE-006): 유일하게 정상 사용 중 생길 수 있는 유실·상태 불일치 경로.
   시작 정리를 heartbeat 인식으로 바꾼 뒤 가드를 넣는다.
3. **ISSUE-003** (Medium/P3): 가져오기 입구 한 곳의 정규화로 비교 지점 전체의 오판을 막는다.
