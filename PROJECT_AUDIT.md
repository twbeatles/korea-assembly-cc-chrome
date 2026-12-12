# Project Audit — 최근 추가 기능(A1–A8) 구현·런타임 안정성 (Round 4)

> 대상: `korea-assembly-cc-chrome` 1.0.18 (Manifest V3 Chrome 확장), 기준 커밋 `84d0fb5`
> 감사일: 2026-12-12. 범위: 개선 계획 A1–A8 구현분(커밋 `c4a2eb4`) + CI 타임존 수정(`84d0fb5`).
> 이전 감사: 2026-11-05 · 2026-12-02 · Round 3(2026-12-10, 기준 `c0d608f`) 본문은 git 이력에 보존된다.
> 이 문서는 Round 3 이후 새로 들어간 코드에서 **실재하는 문제**만 이슈로 올린다.

## 1. Executive Summary

전체 상태는 **양호 (Acceptable)**, 잔여 위험은 **Medium**이다. Critical 결함(데이터 구조 파괴 경로,
심각한 보안 사고, 핵심 서비스 광범위 장애)은 확인되지 않았다.

실행으로 확인한 문제는 2건이다. 1건은 CI를 빨갛게 만든 타임존 의존 테스트로, 감사 중 수정·양쪽
타임존 검증·푸시까지 끝냈고 CI는 다시 녹색이다. 1건은 replay 저장 경로의 동시성 데이터 손실
기제로, 일회성 프로브로 재현했다(엔트리 유실 + 타임스탬프 후퇴). 발동 조건이 좁아 High/P2로
판정한다.

| ID        | 제목                                                        | 심각도 | 우선순위  | 신뢰도    |
| --------- | ----------------------------------------------------------- | ------ | --------- | --------- |
| ISSUE-001 | replay 저장 시 끼어든 최신 기록이 merge에서 잘려나감        | High   | P2        | Confirmed |
| ISSUE-002 | pagehide 재큐가 dead-letter 카운터를 0으로 되돌림           | Medium | P3        | Likely    |
| ISSUE-003 | 타임존 의존 백업 파일명 테스트가 KST 잡을 깨뜨림 (해결됨)   | Medium | P1 (완료) | Confirmed |
| ISSUE-004 | 분할 백업 파일명에 groupId가 없어 같은 초 생성 시 충돌 가능 | Low    | P3        | Likely    |
| ISSUE-005 | hit 스니펫 `slice(0, 80)`이 서로게이트 쌍을 가를 수 있음    | Low    | P3        | Likely    |
| ISSUE-006 | 목록 경로가 전체 레코드를 읽고 즉시 버림 (I/O·메모리 낭비)  | Low    | P3        | Likely    |
| ISSUE-007 | 복수 JSON 가져오기에 총량 상한이 없음 (파일당은 있음)       | Low    | P3        | Likely    |

**데이터 손상 가능성:** ISSUE-001 경로로만 가능하며, 발동에 동시 쓰기가 필요하다.
그 외 백업·가져오기·삭제·검색 경로는 실패 시 중단·경고·유지 쪽으로 설계되어 있다.

## 2. Project Understanding

- **목적:** 국회 의사중계(`assembly.webcast.go.kr`, 보조 `webcast.assembly.go.kr`) AI 자막을
  실시간 수집해 로컬에 저장·검색·편집하고 TXT/SRT/VTT/JSON/MD/CSV로 내보내는 확장. 서버 전송 없음.
- **구조:** Vite + `@crxjs` + React + TypeScript. 런타임 의존은 `react`/`react-dom`뿐이다.
  - Content script(all frames): `content-script.ts` → `app/runtime/orchestrator/runtime-core/*`.
    상태 bag `ctx` + Web Lock 직렬화.
  - Service worker: `service-worker.ts`, `service-worker-commands.ts`. 명령 분기, persist,
    export, offscreen Blob, startup 복구를 맡는다.
  - UI: in-page 패널(closed shadow), popup, History, Options, sidepanel(실험).
- **이번 감사 범위(A1–A8)의 핵심 실행 흐름**
  - 종료 복구: `queueExitPersistRecord` → startup `replayQueuedExitPersistRecords`
    → `saveSession(preserveTimestamps, clearQueuedUpToUpdatedAt)` → 단계별 정리.
    실패 3회 연속이면 dead-letter, Options에서 수동 재시도(`RETRY_PERSIST_REPLAY`).
  - 검색: History 입력 → 250ms 디바운스 → 진행 중 스캔 공유(coalescer)·조건 변경 시 중단
    → 메타데이터 스캔 후 본문 일치분만 25건 청크 하이드레이션 → lineage 요약 + hit.
    가져오기·삭제가 끝나면 epoch을 올려 진행 중 스캔을 버린다.
  - 백업·복원: 시작 시 ID 집합 고정 → 증분 직렬화(25 MiB 초과 시 파트 묶음, 세션 경계 분할)
    → 파트별 다운로드. 가져오기는 파일당 25 MiB 검사 → 파싱·살균 → 최신 우선 병합.
- **저장 방식:** IndexedDB(schema 5, `sessions` + entry chunk store) 우선, 실패하면
  `chrome.storage.local` 사본, 그 다음 메모리. 종료 큐·tombstone·진단은 `chrome.storage.local`.
- **외부 의존성:** Chrome API(storage, downloads, offscreen, scripting, sidePanel, tabs),
  Web Locks, 의사중계 페이지 DOM. 네트워크 의존(서버 전송)은 없다.

## 3. Audit Coverage & Limitations

**읽은 문서·설정:** README, AGENTS.md, CLAUDE.md, GEMINI.md, `package.json`,
`vitest.config.ts`, `.gitignore`, `manifest.json` 버전 일치(1.0.18), `.github/workflows/ci.yml` 전문.

**직접 읽은 코드(해당 함수 전체 또는 호출 포함 범위)**

- 종료·복구: `public-api/startup.ts`(`replayQueuedExitPersistRecords` 전문),
  `persist-recovery/queue.ts`(`queue`·`record failure`·`clearUpTo` 전문),
  `background/startup-persistence.ts`(chain·guard·limit), `service-worker-commands.ts`
  (`QUEUE_EXIT_PERSIST_RECORD`·`RETRY_PERSIST_REPLAY`·`OPEN_HISTORY_PAGE`),
  `service-worker.ts`(`openHistoryPage`), `mutations.ts`(`saveSession`),
  `mutations-internal.ts`(`clearQueuedUpToUpdatedAt` 처리), `normalize.ts`(merge 3종),
  `import-export.ts`(`importSessionRecords` mutator), `content/.../persistence.ts`,
  `session-lifecycle.ts`(`stopCaptureUnlocked`, target 생명주기), `snapshots.ts`.
- 검색: `search-epoch.ts`(전문), `queries.ts`(검색·목록·백업 함수),
  `search-helpers.ts`(전문), `history/search-request.ts`(전문),
  `useHistoryLibrary.ts`(검색 effect·runBusy 전문), `useHistoryEntries.ts`(최소 길이),
  `SessionDetailPanel.tsx`(포커스 effect), `SessionListPanel.tsx`.
- 백업: `backup-bundle.ts`(전문), `session-backup.ts`(검증·파일명·split),
  `useHistoryTransfer.ts`(가져오기 루프), `options/app/App.tsx`(진단·재시도).
- 기타: `random-token.ts`(전문), `confirm-dialog.ts`, `history-view-state.ts`(deep-link).

**분석 도구**

- CodeGraph CLI v1.6.7(`codegraph explore`)로 호출 관계·영향 범위를 조회했다.
  반환이 현재 디스크 내용과 일치함을 샘플로 대조했고, 판단은 항상 직접 열람으로 확정했다.
  별도 인덱스 생성은 하지 않았다.
- `gh` CLI로 실패한 CI 실행(48937201261)의 로그를 확인하고, 로컬에서 `TZ=Asia/Seoul`
  로 재현한 뒤 수정·양쪽 타임존(KST/UTC) 검증을 했다.

**실행한 검증**

- `npx vitest run` 99파일 751건 통과, `npm run typecheck`(TS7), `npm run lint`(경고 0),
  `npx prettier --check .`, `npm run check:version`, `npm run check:depsync`,
  `npm run bench:history-search`(p50 61.76ms / p95 73.73ms / 통과율 1.0).
- 일회성 프로브(임시 테스트, 실행 후 삭제)로 ISSUE-001 파괴 원시 연산 확인.
- 벤치 파일 쓰기(`bench-results/`)는 gitignore 대상임을 확인했다.

**미확인 영역**

- 실제 방송(본회의·상임위·라이브·다시보기)에서의 수집·검색·복구 동작. 합성 기준선만 있다.
- 데스크톱 앱(`parity/`) 쪽 구현. 계약 불일치 테스트는 통과하나 상대 구현은 보지 않았다.
- Chrome 외 OS·브라우저(Edge 등 Chromium 변종)에서의 Web Lock·IDB 거동 차이.
- 수백 MiB급 라이브러리의 분할 백업 메모리 피크. 합성 한도(25MiB 초과)까지만 검증됐다.

## 4. Findings

### [ISSUE-001] replay 저장이 끼어든 최신 기록을 merge에서 잘라냄

- 위치: `src/storage/session-store/public-api/startup.ts:225`
  (`saveSession` 호출) + `src/storage/session-store/public-api/mutations.ts:188-199`
  (mutator) + `src/storage/session-store/normalize.ts:250-277`
  (`mergeCaptureEntriesWithUserEdits`).
- 심각도 및 우선순위: **High / P2** (데이터 유실 기제이나 발동에 동시 쓰기 필요).
- 신뢰도: **Confirmed**. 일회성 프로브(임시 테스트, 실행 후 삭제)로 원시 연산을 재현했다.
  새 기록(엔트리 A·B, T2)을 저장한 뒤 옛 스냅샷(A만, T1)을 replay와 같은 옵션
  (`preserveTimestamps`, `clearQueuedUpToUpdatedAt`)으로 저장하면, DB는
  `entries=["probe_entry_a"]`, `updatedAt=T1`이 된다. B는 영구 소실되고 타임스탬프도
  후퇴한다. 프로브 출력: `entries=["probe_entry_a"] updatedAt=2026-03-10T09:00:01.000Z`.
- 문제 및 발생 조건: replay는 `loadSession`으로 신구를 판단한 뒤 `saveSession`한다.
  그 사이 같은 id의 최신 저장이 끼면 mutator가 최신본을 `latest`로 받지만
  merge가 스냅샷 엔트리 기준으로만 매핑해 최신에만 있는 엔트리를 버린다.
  타임스탬프도 스냅샷 것으로 보존된다. 이어지는
  `clearQueuedExitPersistRecordsUpTo(..., T1)`는 같거나 오래된 큐 항목을 지우므로
  복구 기회도 함께 사라진다.
- 실제 영향: 자막 엔트리 유실 + `updatedAt` 후퇴. 도달 가능한 겹침은 수동 재시도
  (Options)와 History에서의 엔트리 편집·가져오기가 같은 세션에 수 초 내로 겹칠 때,
  또는 시작 replay가 도는 동안 같은 세션을 건드릴 때다. 통상 저장은 신구 판단이
  mutator 안이 아니라 밖이라 막지 못한다.
- 코드·테스트 근거: 위 3개 파일. 대조군으로 `importSessionRecords`
  (`import-export.ts:246-259`)는 신구 판단을 mutator 안에서 해서 같은 경합에 안전하다.
  기존 회귀 테스트(`session-store.test.ts:2032`)는 역방향(큐에 새 스냅샷)만 다루고
  정방향(DB에 새 기록 후 옛 스냅샷 저장)은 다루지 않는다.
- 반증 검토 및 보호 장치: 통상 흐름(재개 수집은 새 id, 같은 탭 중복 캡처는 소유권으로
  차단, 재시도끼리는 `chainReplay` 직렬화)에서는 발동하지 않는다. 사용자 메타데이터
  편집(별표·메모·태그)은 merge가 기존값을 살리므로 안전하다. 구조 편집(분할·병합)으로
  생긴 새 엔트리 id가 잘려나가는 것이 위험의 본체다.
- 호출 관계 및 영향 범위: `replayQueuedExitPersistRecords` ← startup 정리·수동 재시도
  (둘 다 `chainReplay` 공유). 영향은 큐에 있던 해당 세션 1건으로 한정되나 내용은 복구 불가다.
- 권장 수정 방향: `saveSession` mutator(또는 replay 전용 래퍼)에서
  `latest.updatedAt > snapshot.updatedAt`이면 저장을 건너뛰고 큐만 최신까지 정리한다.
  import 쪽 mutator와 같은 패턴이라 수정이 작다. 성공·스킵 카운트 구분은 기존 유지.
- 회귀 테스트: replay의 `loadSession` 직후 훅(기존 `replayLoadHooks` 패턴)으로 같은 id의
  새 기록(엔트리 추가)을 DB에 저장한 뒤 replay를 돌린다. 기대: DB 엔트리 보존,
  `skippedCount` 증가(또는 replayed지만 내용 동일), 큐 비움, `updatedAt` 후퇴 없음.

### [ISSUE-002] pagehide 재큐가 dead-letter 카운터를 0으로 되돌림

- 위치: `src/storage/persist-recovery/queue.ts:32-50` (`failedAttempts: 0` 고정) +
  `src/content/app/runtime/orchestrator/runtime-core/persistence.ts:282-313` +
  `src/core/subtitle-pipeline/lifecycle.ts:57-77` (`finalizeSession`이 엔트리 유지).
- 심각도 및 우선순위: **Medium / P3** (데이터는 큐에 보존, poison record가 영원히 재시도됨).
- 신뢰도: **Likely**. 양 끝은 코드로 확정했다. 중단 후 `ctx.state`는 `finalizeSession`으로
  끝나고 엔트리를 유지하므로, 이후 탭 종료 시 `persistStoppedSnapshotForPageExit`이 같은
  stopped id를 다시 큐에 넣는다. `queueExitPersistRecord`는 매번 카운터를 0으로 덮는다.
  `recordQueuedReplayFailureForRecord`의 freshness 가드는 카운트 증가만 막을 뿐,
  이미 0으로 덮인 값을 복구하지 못한다. 남은 가정은 "실패한 중단 저장 뒤 탭이 닫힘"으로,
  일반적인 사용자 행동이다.
- 문제 및 발생 조건: 저장 실패 1~2회 → 탭 종료(재큐, 카운터 0) → 시작 replay 실패(1회) →
  탭 종료(0) … 이 반복되면 `QUEUED_EXIT_PERSIST_DEAD_LETTER_AFTER_FAILURES=3`에
  연속 도달하지 못해 dead-letter에 영영 들어가지 않는다.
- 실제 영향: 매 시작마다 실패하는 replay를 반복(시작 비용·로그 소음). Options 진단은
  해당 건을 계속 "대기 중인 복구"로 보여주고 "재시도 중단"으로 넘어가지 않는다.
  기록 자체는 큐에 남아 있어 유실은 아니다.
- 코드·테스트 근거: 위 파일들. 기존 테스트(`persist-recovery.test.ts:299` 전후)는
  재큐 없이 3연속 실패만 검증한다.
- 반증 검토 및 보호 장치: 성공하면 큐가 비워지므로 정상 기록에는 영향이 없다.
  저장소 자체가 죽은 경우(enqueue 자체 실패)에는 재큐가 안 생겨 카운터가 유지된다.
- 호출 관계 및 영향 범위: 종료 저장 실패 → pagehide → 큐 → startup replay·수동 재시도 ·
  Options 진단 표시.
- 권장 수정 방향: enqueue 시 기존 항목이 있으면 `failedAttempts`를
  `max(기존, 0)`으로 유지한다(스냅샷 내용은 새 것으로 교체). 한 줄 수준 수정이다.
- 회귀 테스트: 실패 2회 적립 → 같은 id 재큐 → 카운터 2 유지 확인 → 1회 더 실패 →
  dead-letter 진입 확인.

### [ISSUE-003] 타임존 의존 백업 파일명 테스트가 KST 잡을 깨뜨림 (해결됨)

- 위치: `tests/session-backup.test.ts:147-158` (수정됨, 커밋 `84d0fb5`) +
  `src/storage/session-store/session-backup.ts:413-421` (구현은 손대지 않음).
- 심각도 및 우선순위: **Medium / P1 (완료)**. `main` 푸시의 CI 3축 전부를 빨갛게 했다.
- 신뢰도: **Confirmed**. 실패 로그(실행 48937201261):
  `expected 'assembly_subtitle_backup_20260312_213… to be '..._123…`,
  `TZ: Asia/Seoul`. 로컬에서 `TZ=Asia/Seoul npx vitest run tests/session-backup.test.ts`로
  1건 실패를 재현했고, 수정 뒤 KST·UTC 양쪽에서 11건 통과를 확인했다. CI 재실행
  (48938272862) 녹색 확인.
- 문제 및 발생 조건: `buildSessionBackupFilename`은 로컬 시각 기준인데 신규 테스트가
  UTC 순간(`new Date("2026-03-12T12:30:45.000Z")`)을 고정 기대했다. 개발 머신 TZ=UTC에서만
  passing인 테스트였다.
- 실제 영향: 제품 동작 영향 없음. CI 차단 + 같은 패턴의 신규 테스트가 또 들어올 위험.
- 코드·테스트 근거: 형제 테스트(`builds a timestamped backup filename`, 같은 파일 236행대)는
  로컬 시각 생성자(`new Date(2026, 2, 12, 12, 30, 45)`)를 써서 타임존 독립적이다.
  구현의 로컬 시각 계약은 기존 동작이므로 유지했다.
- 반증 검토 및 보호 장치: `verify` 잡은 TZ=UTC 고정이라 잡히지 않았고, KST 회귀 잡
  (`ci.yml:28-31`)이 잡아냈다. 설계는 옳았고 새 테스트만 설계에서 벗어났다.
- 호출 관계 및 영향 범위: 테스트 1건. 제품·백업 파일 형식 변경 없음.
- 권장 수정 방향: 완료. 수정은 테스트의 날짜 생성자를 로컬 시각으로 바꾼 1줄이다.
- 회귀 테스트: 본 건 자체가 회귀 테스트다. 앞으로 파일명 기대 테스트는 로컬 생성자를
  쓰는 규칙을 유지한다.

### [ISSUE-004] 분할 백업 파일명에 groupId가 없어 같은 초 생성 시 충돌 가능

- 위치: `src/storage/session-store/public-api/queries.ts:233-236`
  (`buildLibraryBackupGroupId`) + `session-backup.ts:423-431` (파일명) +
  `history-view-state.ts` 쪽이 아니라 `useHistoryTransfer.ts:304-339` (순차 다운로드).
- 심각도 및 우선순위: **Low / P3** (가져오기가 groupId로 구분·경고하므로 안전).
- 신뢰도: **Likely**. 파일명 = 타임스탬프 + `_partXXofYY`이고 groupId(타임스탬프+난수 8자)는
  JSON 안에만 있다. 같은 초에 분할 백업을 두 번 만들면 파트 파일명이 겹쳐 브라우저가
  `(1)` 접미로 받는다. 파트가 뒤섞여도 가져오기는 groupId별로 묶고 누락을 경고한다
  (`summarizeBackupSplitGroups`, `complete`는 1..total 연속성 검사).
- 실제 영향: 파일명 혼동(사용자 불편). 데이터 오복원 아님.
- 권장 수정 방향: 파일명에 groupId 뒷부분(예: `_gabcdef12`)을 포함한다. 가져오기 쪽은
  파일명과 무관하므로 호환이 깨지지 않는다. 기존 파일도 계속 읽힌다.
- 회귀 테스트: 같은 exportedAt·다른 groupId의 파트 파일명이 서로 다름을 단언한다.

### [ISSUE-005] hit 스니펫 `slice(0, 80)`이 서로게이트 쌍을 가를 수 있음

- 위치: `src/storage/session-store/public-api/queries.ts` (`snippet: ...slice(0, 80)`).
- 심각도 및 우선순위: **Low / P3** (표시 깨짐, U+FFFD 1자).
- 신뢰도: **Likely**. 자막에 이모지가 80 경계에 걸리면 서로게이트 절반이 잘려 깨진 채
  목록에 표시된다. 기능·저장 영향 없음.
- 권장 수정 방향: `Array.from(text).slice(0, 80).join("")` 또는 잘린 뒤 lone surrogate 제거.
- 회귀 테스트: 경계에 이모지가 있는 자막 hit의 snippet이 깨지지 않음을 단언한다.

### [ISSUE-006] 목록 경로가 전체 레코드를 읽고 즉시 버림

- 위치: `src/storage/session-store/public-api/queries.ts:487-494`
  (`listIndexedDbSessions` 전체 로드 → `toSessionMetadataOnly`).
- 심각도 및 우선순위: **Low / P3** (성능, 정확성 문제 아님).
- 신뢰도: **Likely**. A7에서 검색 경로는 메타데이터 스캔으로 바꿨지만 목록 경로는
  전체 레코드(엔트리 포함)를 읽은 뒤 메타데이터만 뽑는다. 대표 세션 표시도 메타데이터
  기반이므로 하이드레이션은 목록에 쓰이지 않는다. 큰 라이브러리에서 목록·페이지 이동
  때마다 불필요한 I/O·메모리를 쓴다. 250ms 디바운스 안이라 체감은 작다.
- 권장 수정 방향: 메타데이터 전용 조회(`listIndexedDbSessionMetadataRecords`류)로 교체.
  폴백 경로는 이미 메타데이터다. 교체 후 목록·페이지·대표 표시 회귀 테스트 유지.
- 회귀 테스트: 기존 목록 테스트 + 대용량 합성에서 I/O 횟수(또는 소요) 비교. 필수는 아니다.

### [ISSUE-007] 복수 JSON 가져오기에 총량 상한이 없음

- 위치: `src/history/app/hooks/useHistoryTransfer.ts:377-459` (파일 루프).
- 심각도 및 우선순위: **Low / P3** (자기 파일, 로컬 탭만 영향).
- 신뢰도: **Likely**. 파일당은 25 MiB 사전·사후 검사가 있으나 파일 개수·합계 검사가
  없어, 25 MiB 파일 N개가 전부 메모리에 적재된다(`records` 누적 + `importSessionRecords`
  일괄 처리). 수백 MiB 묶음에서 History 탭이 무거워질 수 있다.
- 권장 수정 방향: 누적 바이트(또는 누적 세션 수) 상한을 두고 넘기면 중단·안내한다.
  진행률 UI에 합계 표시를 더하면 사용성이 좋아진다.
- 회귀 테스트: 상한 초과 묶음에서 중단 메시지와 부분 미반영(원자성 정책 명시)을 단언한다.
  현재는 파일 단위가 아니라 전체 일괄이므로, 상한 정책과 함께 원자성도 문서화한다.

## 5. Potential Functional Gaps

**확인된 공백 (동작·테스트로 뒷받침)**

- 정방향 replay 경합 회귀 테스트 없음 (ISSUE-001). 역방향(큐에 새 스냅샷)은 있다.
- History UI 흐름(A3 hit 이동·A4 deep-link·A5 가져오기)의 브라우저 E2E가 없다.
  `extension-e2e`는 수집·영속·재로드·내보내기만 본다.
- KST 타임존 3종 세트를 로컬 `verify`가 돌리지 않는다. CI 잡(`ci.yml:28-31`)에만 있다.
  개발 머신이 UTC라 로컬 전체 통과가 KST 실패를 가리지 못했다(ISSUE-003의 구조적 원인).

**가능성 높은 공백 (코드 근거 강함, 실행 미확인)**

- 수백 MiB급 라이브러리의 분할 백업 메모리 피크. 파트당 25 MiB 상한은 있으나 집계 전체를
  메모리에 모은 뒤 묶는다(`backup-bundle.ts:203-254`). 측정된 적 없다.
- 실방송 비교(A6 후반). 합성 기준선만 있고 실제 방송 자막 분포에서의 p95·메모리·전력·
  복구율은 사용자가 직접 재야 한다. 계획에 남아 있다.

**검증 필요 가설 (Speculative, 이슈 아님)**

- SW 재시작이 replay 중간에 끼면 해당 레코드부터 다시 돈다. 레코드 단위 원자성 덕에
  중복 저장은 무해해 보이나, 재시작 타이밍을 겹치게 한 테스트는 없다.
- OS별 IDB·Web Lock 거동 차이(Edge 등 Chromium 변종). CI는 3 OS에서 돌지만 브라우저
  매트릭스는 Chromium 단일이다.

## 6. Documentation Mismatches

- [x] 해결됨 — README `pressplayer`: A8에서 `main/pressplayer*`를 플레이어 경로에 명시했다.
      manifest(`host_permissions`·content script matches)와 일치한다.
- [x] 해결됨 — README 복구 3상황(History 정리·시작 큐 재생·폴백 시 백업): A8에서 추가했고
      Options 라벨("수집 진단", "대기 중인 복구", "복구 다시 시도")과 일치함을 확인했다.
- 남은 불일치 1: `DEPLOYMENT.md` "다음 묶음" 항목이 "기준 main `cfc84f1` 이후"라고 적고
  있다. 실제 묶음은 `c4a2eb4`로 커밋됐고, 감사 중 CI 수정 `84d0fb5`가 뒤에 붙었다.
  다음 문서 손질 때 기준 해시를 `84d0fb5`로 갱신한다.
- 알려진 이전 불일치(재확인, 이번 범위 밖): CLAUDE.md·GEMINI.md가 `legacy/`를 참조하지만
  체크아웃·Git 추적에 해당 디렉터리가 없다. Round 3·개선 계획에서 이미 지적됐다.

## 7. Recommended Fix Plan

**즉시 (작고 확정적)**

1. ISSUE-001: replay mutator 내 신구 재확인 (예상 1시간 이내, 회귀 테스트 포함).
2. ISSUE-002: enqueue 시 `failedAttempts` 유지 (예상 30분, 회귀 테스트 포함).
3. DEPLOYMENT 기준 해시 갱신 (`84d0fb5`).

**안정성 개선 (다음 묶음)** 4. ISSUE-004: 파트 파일명에 groupId 포함 (호환 유지). 5. ISSUE-007: 가져오기 총량 상한 + 원자성 문서화. 6. KST 3종 세트를 로컬에서 돌리는 방법 문서화 (`package.json` 스크립트 1줄 또는 README 주의).
예: `TZ=Asia/Seoul npx vitest run tests/timeline.test.ts tests/exporters-csv.test.ts tests/session-backup.test.ts`
(Windows PowerShell: `$env:TZ='Asia/Seoul'`).

**구조 개선 (기회 될 때)** 7. ISSUE-006: 목록 경로 메타데이터 조회 전환. 8. ISSUE-005: 스니펫 서로게이트 안전 절단. 9. E2E에 History 검색·deep-link·가져오기 시나리오 추가.

의존 순서: 1·2는 서로 독립. 4·5·7·8은 제품 동작 변경이므로 각각 회귀 테스트와 함께.
6·9는 테스트·문서만 건드린다.

## 8. Test Recommendations

- 단위: ISSUE-001 정방향 경합, ISSUE-002 카운터 유지, ISSUE-004 파일명 유일성,
  ISSUE-005 이모지 경계, `summarizeBackupSplitGroups`의 total 불일치(현재 통과하나 명시 테스트 약함).
- 통합: 수동 재시도 + 가져오기 동시 실행(같은 id), 시작 replay + History 편집 겹치기.
  `replayLoadHooks` 패턴을 재사용한다.
- E2E(Chromium): 수집 종료 → 패널 "이 회의 기록 열기" → deep-link 세그먼트 확인,
  분할 백업 2파트 다운로드 → 가져오기 → 누락 경고까지 한 바퀴.
- 동시성: 멀티탭 소유권 경합(기존 커버 유지), SW 재시작 중 replay(신규).
- 플랫폼: KST 타임존 3종(기존 CI 유지 + 로컬 실행 문서화). 브라우저 매트릭스 확대는 선택.
- 불안정 테스트: History UI 32건은 현재 안정. 과거 1회성 실패 기록이 있어, 재발 시
  격리·재시도 정책보다 디바운스 대기(`원본 페이지 열기` 확인) 패턴 유지를 권장한다.

## 9. Final Assessment

- 기능 정확성: 높음. replay 계약·가져오기 최신 우선·deep-link 생명주기·진단 카운트·
  파일명·라벨을 코드·테스트·실행으로 대조했다. ISSUE-001 하나가 동시성 조건에서 깨진다.
- 안정성: 양호. 재시도 직렬화(`chainReplay`·guard), 취소·실패의 조용한 무시(swallow)와
  사용자 통지 분기, best-effort 정리(`catch` + 다음 기회)가 일관되다.
- 데이터 무결성: 양호하나 ISSUE-001이 유일한 유실 경로다. 백업·가져오기·삭제는 실패 시
  중단·경고·유지를 택하고 있어 파괴 방향이 아니다.
- 오류 복구: 양호. dead-letter·수동 재시도·진단 표시가 닫힌 루프를 이룬다.
  ISSUE-002는 루프의 종료 조건(dead-letter 도달)에만 영향을 준다.
- 호환성: 양호(1.0.18 버전 일치, manifest 경로 문서화). 타임존이 유일한 함정이었고
  테스트 1줄로 막았다. OS·브라우저 매트릭스는 CI 최소 보장 수준이다.
- 테스트 신뢰도: 높음. 751건 전 통과 + 실행 재현(프로브·KST) + CI 녹색.
  다만 동시성·E2E 공백이 있어 위 평가의 상한은 "검증된 범위 내"다.

**가장 먼저 수정할 문제 최대 3개**

1. ISSUE-001 (High/P2) — 유일한 데이터 유실 경로. 수정 작음.
2. ISSUE-002 (Medium/P3) — 복구 루프 종료 조건. 수정 한 줄.
3. 로컬 KST 3종 실행 문서화 (프로세스) — ISSUE-003 재발 방지. 수정 문서 1줄.
