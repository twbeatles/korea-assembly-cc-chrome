# Project Audit · 기능 구현 및 런타임 안정성

감사일 2026-12-26 · Chrome 확장 1.0.21 · 기준 커밋 `5be778b030a538d5e852ef372fb44e1cf579bde9`

이 보고서는 1.0.21의 감사 당시 상태를 기록한다. 1.0.22 수정 및 검증은 [감사 대응 이력](docs/audits/AUDIT_REMEDIATION.md#1022-후속-대응)을 참고한다.

## 1. Executive Summary

**전체 위험도는 높음이다.** 정상 수집, 저장본 재조회, 6종 내보내기, JSON 복원, 서비스 워커 재시작 후 다운로드 자원 정리는 로컬 Chromium에서 통과했다. 실패는 종료 복구와 편집의 경계에 집중된다. 세 이슈 모두 합성 데이터로 재현했다.

| 이슈      | 심각도 | 수정 우선순위 | 확인된 영향                                                                                              |
| --------- | ------ | ------------- | -------------------------------------------------------------------------------------------------------- |
| ISSUE-001 | High   | P1 · 1순위    | History 메타데이터 저장 또는 재생의 시각 비교로 아직 저장되지 않은 마지막 자막이 복구 대상에서 사라진다. |
| ISSUE-002 | High   | P1 · 2순위    | 이전 복구본의 정리와 최신 복구본의 등록이 겹치면 최신 내구 사본이 삭제된다.                              |
| ISSUE-003 | High   | P1 · 3순위    | 오래된 History 화면에서 독립된 자막을 편집해도 앞서 저장한 변경을 되돌릴 수 있다.                        |

영향은 충돌한 세션에 한정된다. ISSUE-001과 ISSUE-002는 기존 DB 저장 이후 새로 수집한 자막이 큐에만 있을 때 해당 자막의 유실로 이어질 수 있다. ISSUE-003은 저장된 편집을 조용히 덮어쓰며, 구조 편집은 같은 교체 경로를 사용한다. 전체 라이브러리 손상이나 광범위 장애에 해당하는 Critical 이슈는 이번 조사에서 확인되지 않았다.

## 2. Project Understanding

Manifest V3 확장이 국회 의사중계 사이트의 AI 자막 DOM을 읽어 확정 자막을 수집한다. 주 호스트는 `assembly.webcast.go.kr`, 보조 호스트는 `webcast.assembly.go.kr`이다. React로 팝업·사이드 패널·History·Options를 렌더링하고, 별도 content script가 페이지 내 패널을 표시한다. 서비스 워커는 확장 메시지·저장·다운로드를 중계하고 offscreen 문서는 Blob URL을 관리한다. TypeScript·Vite·CRXJS로 패키징하며 런타임 외부 의존성은 중계 DOM과 Chrome API다. 앱 자체의 자막 전송 API, 서버 DB, SQL, 제품 런타임 subprocess 경로는 소스에서 발견되지 않았다. [manifest.json](manifest.json) · [package.json](package.json) · [vite.config.ts](vite.config.ts)

| 흐름                   | 입력부터 결과·오류까지                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 수집 시작·확정         | manifest의 호스트/경로에서 content script가 부트스트랩하고 설정과 frame nonce를 로드한다. 페이지 world의 DOM observer와 로컬 polling이 후보를 보내면 브리지 및 프레임 검증을 거쳐 상위 프레임이 구조화 행 또는 fallback을 처리한다. 미확정·로딩 문구와 중복을 걸러 미리보기와 확정 목록을 구분하고, 확정분은 상태·패널·저장 예약에 반영한다. observer 연결과 자막 레이어 활성화에 실패하면 polling 및 안내 경로가 있다. [부트스트랩](src/content/app/runtime/orchestrator/runtime-core/lifecycle.ts#L43) · [프레임 전달](src/content/frame-coordinator.ts) · [수집 이벤트](src/content/app/runtime/orchestrator/runtime-core/capture-events.ts#L357)                                                                                                                                                                  |
| 수집 저장·분할·종료    | 스냅샷에 `captureRevision`을 붙여 서비스 워커에 보낸다. 명령 핸들러가 발신자·데이터를 확인한 뒤 running 저장 또는 최종 저장으로 분기한다. 탭 내부 생명주기 큐, 세션별 Web Lock, IndexedDB 트랜잭션은 서로 다른 범위를 보호한다. 분할 저장 중에는 수집 이벤트를 대기시키고, 페이지 이탈 시 대기분을 반영한 종료본을 큐에 등록하고 백그라운드 저장을 시도한다. SW 시작·수동 재시도에서 재생하며 반복 실패는 진단과 dead-letter에 남긴다. [스냅샷](src/content/app/runtime/orchestrator/runtime-core/snapshots.ts#L72) · [분할](src/content/app/runtime/orchestrator/runtime-core/session-lifecycle.ts#L433) · [종료 저장](src/content/app/runtime/orchestrator/runtime-core/persistence.ts#L283) · [SW 저장 분기](src/background/service-worker.ts#L467) · [재생](src/storage/session-store/public-api/startup.ts#L177) |
| History 조회·편집·삭제 | 목록·검색은 저장소 쿼리를 사용한다. UI가 이전 검색을 취소하고 세션 상세를 불러온다. 메타데이터는 패치로 저장하며 자막 편집은 화면의 전체 배열을 보낸다. 저장소는 최신 레코드를 다시 읽어 정규화하고, 구조 변경은 수집 상태를 확인한다. 삭제는 수집 여부와 대상 범위를 확인한 뒤 레코드·청크·폴백·큐를 처리하고 삭제 표식을 남긴다. [검색 UI](src/history/app/hooks/useHistoryLibrary.ts#L182) · [검색 쿼리](src/storage/session-store/public-api/queries.ts#L514) · [자막 편집](src/history/app/hooks/useHistoryEntries.ts#L85) · [삭제](src/storage/session-store/public-api/deletions.ts#L247)                                                                                                                                                                                                                      |
| 내보내기·복원          | 세션·라인리지·선택 범위를 읽어 TXT/SRT/VTT/JSON/MD/CSV로 변환하고 안전한 파일명으로 다운로드한다. SW는 Blob 경로를 우선 사용하고 오류 시 크기 제한이 있는 data URL 폴백을 적용한다. History 복원은 파일·묶음 크기 확인, UTF-8 디코딩, JSON 검증·정규화, ID 중복 정리, 잠금 내부의 최신 저장본 비교를 거친다. 여러 기록의 쓰기 결과는 추가·갱신·유지·실패 건수로 집계한다. [다운로드](src/background/service-worker.ts#L351) · [복원 UI](src/history/app/hooks/useHistoryTransfer.ts#L410) · [파싱](src/storage/session-backup.ts#L516) · [저장](src/storage/session-store/public-api/import-export.ts#L240)                                                                                                                                                                                                           |
| 설정·탭 연결           | Options가 입력을 검증하고 저장소가 기본값·범위·preset을 정규화한다. 변경은 `chrome.storage.local`을 거쳐 content runtime에 전달된다. 팝업과 사이드 패널은 같은 컴포넌트를 사용하며 활성 탭 변경 시 포트와 스냅샷을 갱신한다. 탭 연결이나 메시지 수신이 실패하면 재주입 또는 제한된 재시도 경로가 있다. [설정 저장](src/storage/settings-store.ts#L249) · [설정 적용](src/content/app/runtime/orchestrator/runtime-core/bindings.ts#L40) · [탭 연결](src/popup/app/App.tsx#L326) · [메시지 재시도](src/shared/chrome-api.ts#L46)                                                                                                                                                                                                                                                                                       |

IndexedDB 스키마는 v5이며 세션 메타데이터와 자막 청크를 분리한다. 저장은 두 스토어를 한 트랜잭션에 묶는다. 런타임의 IDB 실패 처리는 확장 저장소 폴백을 사용하고, 두 사본은 조회·쓰기 시 대조한다. 종료 큐·삭제 표식·설정은 `chrome.storage.local`에 있다. 인메모리 상태의 수명은 실행 컨텍스트에 한정된다. IDB 트랜잭션은 Chrome 저장소의 별도 작업까지 원자적으로 묶지 않는다. [DB 상수](src/shared/constants.ts#L6) · [초기화 및 마이그레이션](src/storage/session-store/idb/database.ts#L332) · [저장 구현](src/storage/session-store/mutations-internal.ts#L240)

## 3. Audit Coverage & Limitations

- **문서와 구성** · README, AGENTS, CLAUDE, GEMINI, SECURITY, 배포·실중계·parity 문서, 이전 감사와 대응 이력, manifest·npm lockfile·Node 설정·TypeScript·Vite·Vitest·GitHub Actions를 대조했다. 1.0.21의 이전 감사 재발 방지 테스트를 새 발견과 구분했다. [이전 감사](docs/audits/PROJECT_AUDIT.md) · [대응 이력](docs/audits/AUDIT_REMEDIATION.md)
- **CodeGraph** · 기존 `.codegraph/`에서 MCP를 우선 사용해 메시지 타입, 프레임 전달, 수집 생명주기, `persistSessionRecord`/ `saveSession`의 호출자, 저장소 조정, History 훅과 팝업·사이드 패널의 공유 컴포넌트를 파악했다. 일부 핵심 파일에서 인덱스 차이 경고가 나와 현재 소스가 생략됐다. 해당 경로는 `rg -n`과 직접 열람으로 따라가고 테스트로 교차 확인했다. 새 인덱스는 생성하지 않았다.
- **신뢰 경계와 입력 처리** · 두 호스트의 콘텐츠 범위, 내부 메시지 발신자 검사, frame nonce, DOM 텍스트 렌더링, JSON 허용 필드, CSV 수식 완화, 파일명 정리를 확인했다. 브리지의 동일 페이지 신뢰 전제와 로컬 브라우저 프로필 보호는 프로젝트의 위협 모델을 따랐다. 개발용 패키징 subprocess는 별도 경로다. [메시지 검사](src/background/service-worker-commands.ts#L252) · [파일명](src/shared/filename-pattern.ts#L62) · [CSV](src/core/exporters/csv.ts#L14) · [신뢰 모델](SECURITY.md)

| 실행                                                                                                     | 결과                                                                                                                                                                                                             |
| -------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm run test:coverage`                                                                                  | 102개 파일, 829개 테스트 통과. 구문 82.20%, 분기 74.07%, 함수 83.62%, 줄 82.33%. 단위 테스트용 jsdom·fake-indexeddb와 제외된 배선 파일은 [설정](vitest.config.ts)을 따른다.                                      |
| `npm run test:timezone`                                                                                  | KST 회귀 3개 파일, 18개 테스트 통과.                                                                                                                                                                             |
| `npm run check:depsync`, `check:version`, `check:injected`, `check:coverage-calibration`, `check:parity` | 통과. parity는 로컬 형제 저장소의 계약 동기화 검사 결과다.                                                                                                                                                       |
| `npm run format`, `npm run lint`, `npm run typecheck`, `npm run typecheck:ts6`                           | 통과.                                                                                                                                                                                                            |
| `EXTENSION_E2E_HEADLESS=1`로 `npm run test:e2e:extension` 실행                                           | 프로덕션 빌드 통과. 첫 스모크는 패널 호스트 연결 대기 10초를 넘겨 실패했다. 당시 수집된 페이지 예외는 없었다.                                                                                                    |
| 같은 빌드로 `node scripts/extension-smoke.mjs` 재실행                                                    | 같은 headless 설정으로 통과. DOM/iframe, IDB 재조회, 6종 출력, SW 중단 후 Blob 해제, JSON·라이브러리 왕복, 검색·딥링크, 분할 파트 경고와 SW/History 동시 폴백을 검증했다. 첫 실패 원인과 재발 빈도는 미확인이다. |
| 감사용 임시 Vitest 재현                                                                                  | 두 번 실행해 총 5개 의도적 실패를 관찰했다. ISSUE-001의 초기 재현과 두 순서별 정밀 재현, ISSUE-002·003의 각 재현을 포함한다. 모두 아래 기대값과 실제값 차이를 확인했으며 임시 테스트는 제거했다.                 |

Windows 로컬에서 Node 26.15.1 및 npm 12.2.3으로 실행했다. 브라우저 스모크는 실제 확장과 임시 프로필에서 중계 응답을 fixture로 대체한다. 실중계 두 호스트의 가용성·DOM 변동, 구버전 운영 프로필에서의 실제 업그레이드, macOS/Linux·구버전 Chrome의 브라우저 동작, Excel·미디어 플레이어의 직접 열기, 강제 종료·디스크 장애는 별도 실측하지 않았다. CI의 OS 매트릭스는 구성만 확인했다. 새 패키지 설치·운영 데이터 변경·원격 의존성 감사 및 전체 `npm run verify` 실행은 이번 범위에 포함하지 않았다. [CI](.github/workflows/ci.yml) · [스모크](scripts/extension-smoke.mjs#L61)

## 4. Findings

### [ISSUE-001] History 메타데이터 변경이 미저장 종료 자막을 복구 대상에서 제거함

- **위치** · `writeSessionRecordUnlocked`의 [IDB 성공 분기](src/storage/session-store/mutations-internal.ts#L303)와 [폴백 성공 분기](src/storage/session-store/mutations-internal.ts#L333), `replayQueuedExitPersistRecords`의 [건너뛰기 판정](src/storage/session-store/public-api/startup.ts#L218), `saveSession`의 [쓰기 직전 판정](src/storage/session-store/public-api/mutations.ts#L202).
- **심각도 및 우선순위** · High / P1 · 1순위. 단일 세션의 미저장 자막을 잃을 수 있으며 동시 실행 없이도 발생한다.
- **신뢰도** · Confirmed.
- **문제 및 발생 조건** · 본 저장소에는 자막 A가 있는 수집 리비전 1, 종료 큐에는 A·B가 있는 리비전 2가 있다. 종료 저장이 아직 성공하지 않은 동안 History에서 세션 분류·발언자·메모 등을 저장하면, 수집 내용은 그대로인데 세션의 `updatedAt`이 갱신된다. 큐가 먼저 있었으면 공통 저장 후처리가 큐를 정리한다. 종료본 등록이 메타데이터 저장보다 늦게 완료되어도 큐의 스냅샷 시각이 이전이면 재생이 그 항목을 건너뛴다.
- **실제 영향** · UI에는 메타데이터 저장이 성공하고 기존 A가 남는다. B를 담은 사본이 큐에만 있었다면 이후 자동·수동 복구에서도 B를 되찾을 수 없다.
- **코드·테스트 근거** · `updateSessionMetadata`는 최신 레코드에 패치를 적용하되 메타데이터 저장 시각을 부여한다. 공통 후처리는 기본값으로 그 시각까지 큐를 제거한다. 재생의 사전 비교와 잠금 내 `skipIfStoredNewer` 분기도 이 시각을 본다. 임시 테스트에서 큐 등록 후 편집하면 리비전 2가 없어지고 DB는 1로 남았다. 등록 순서를 뒤집으면 초기에는 큐에 2가 있었으나 재생은 `skippedCount=1`을 반환하고 저장본은 A만 남았다. 두 경우 모두 편집한 메모는 유지됐다. [메타데이터 쓰기](src/storage/session-store/public-api/mutations.ts#L303) · [큐 정리](src/storage/persist-recovery/queue.ts#L337)
- **반증 검토 및 보호 장치** · 상위 History 입력 검사와 실패 표시는 정상 쓰기가 잘못된 큐 정리를 수행하는 경우를 막지 못한다. 세션 락과 IDB 트랜잭션은 메타데이터 쓰기를 직렬화한다. 저장본 `captureRevision`과 편집 보존 병합이 있으나, 재생이 사전 비교에서 탈락하면 그 병합에 도달하지 않는다. 기존 테스트는 더 최신 DB 사본 및 늦은 수집 스냅샷을 다루며, 최신 메타데이터와 최신 수집 내용의 순서가 엇갈리는 이 조합은 별개다. [기존 복구 회귀](tests/session-store-round5-regressions.test.ts#L174) · [수집 리비전 회귀](tests/audit-round6-regressions.test.ts#L519)
- **호출 관계 및 영향 범위** · History `handleSaveSessionMetadata` → `updateSessionMetadata` → 공통 쓰기 → 큐 정리. 재생은 서비스 워커 시작·수동 재시도 양쪽에서 같은 로직을 사용한다. [History 호출자](src/history/app/hooks/useHistoryDetail.ts#L391) · [유지보수 진입점](src/background/service-worker.ts#L480)
- **권장 수정 방향** · 영속 저장한 수집본의 버전과 일반 수정 시각을 별도로 판정한다. 메타데이터 변경은 큐의 수집본을 승인하지 않도록 하고, 재생의 사전 검사와 잠금 내부 검사가 같은 수집 순서 규칙을 사용하도록 한다. 리비전 없는 기존 자료의 비교, 삭제 표식 및 사용자 편집 보존도 함께 검증한다.
- **회귀 테스트** · DB에 A(리비전 1), 큐에 A·B(리비전 2)를 넣고 메모 편집→재생을 실행한다. 큐 등록 전후로 편집 순서를 바꿔도 DB에는 A·B와 메모가 남고 성공 후에만 큐가 비워져야 한다. 더 오래된 큐를 재생할 때는 최신 수집본이 유지돼야 한다.

### [ISSUE-002] 이전 종료 복구본의 정리가 새 영속 복구본을 삭제할 수 있음

- **위치** · [queueExitPersistRecord](src/storage/persist-recovery/queue.ts#L61)와 [clearQueuedExitPersistRecordsUpTo](src/storage/persist-recovery/queue.ts#L337)의 저장소 읽기·삭제 구간.
- **심각도 및 우선순위** · High / P1 · 2순위. 특정 작업 순서가 필요하며 실패 시 종료 직전 자막을 잃을 수 있다.
- **신뢰도** · Confirmed.
- **문제 및 발생 조건** · 정리가 같은 세션의 큐 키에서 이전 종료본을 읽은 뒤, 정리의 `remove` 전에 더 최신 종료본이 같은 키에 등록된다. 정리는 읽었던 이전 사본의 시각으로 판단한 후 현재 키를 삭제한다.
- **실제 영향** · 최신 종료본이 정상 DB 쓰기에도 실패하면 재시작 후 복구할 영속 사본이 없다. 살아 있는 컨텍스트의 메모리 사본이 한동안 문제를 가릴 수 있다.
- **코드·테스트 근거** · 임시 테스트의 Chrome 저장소 모형에서 이전 키 읽기 응답을 멈춘 다음 최신본의 큐 등록을 완료했다. 이후 이전 정리를 재개하고 재시작을 모사해 메모리를 비우니, 최신본 하나가 있어야 할 큐가 비었다. 모형은 실제 키 단위 저장·삭제를 재현했고 Chromium에서 정해진 순서로 브라우저를 중단하는 실험은 수행하지 않았다. [정리의 읽기·삭제](src/storage/persist-recovery/queue.ts#L357)
- **반증 검토 및 보호 장치** · 상위 재생은 자신이 처리한 시각까지만 삭제를 요청한다. 그러나 `get`/ `remove` 사이에 비교와 삭제를 묶는 조건이 없다. 인덱스의 변경 큐는 본문 키에 적용되지 않으며, 세션 IDB 쓰기 락도 content script의 직접 복구 큐 쓰기를 보호하지 않는다. orphan 스캔은 본문 키가 남은 경우에만 복구한다. 기존 테스트는 최신본이 정리의 읽기 전에 들어온 경우와 실패 횟수 갱신 경합을 다룬다. [인덱스 보호](src/storage/persist-recovery/index-store.ts#L35) · [기존 정리 테스트](tests/persist-recovery.test.ts#L379)
- **호출 관계 및 영향 범위** · content의 페이지 종료 경로는 직접 큐에 쓰며 SW에도 등록을 요청할 수 있다. SW 저장 후처리 또는 재생이 같은 키를 정리한다. 동일 세션의 새 종료본이 이전 작업과 겹치는 경우가 대상이다. [종료 저장 호출](src/content/app/runtime/orchestrator/runtime-core/persistence.ts#L305) · [재생 정리](src/storage/session-store/public-api/startup.ts#L226)
- **권장 수정 방향** · 큐 항목을 세션과 스냅샷 버전으로 식별해 승인한 항목만 제거하거나, 모든 실행 컨텍스트가 동일 큐 항목의 비교·갱신·삭제를 직렬화하도록 한다. 인덱스·tombstone·실패 횟수 처리와 구버전 큐 키의 이행도 검증한다.
- **회귀 테스트** · 이전 큐 키의 읽기와 삭제 사이에 최신 종료본을 등록하고 메모리를 초기화한다. 새 컨텍스트에서 최신본을 읽어 재생할 수 있어야 한다. 동일본 중복 등록, 오래된 응답의 역순 도착, 재생 실패 집계도 같은 테스트 계열에서 검증한다.

### [ISSUE-003] 오래된 History 화면의 자막 편집이 다른 편집을 되돌림

- **위치** · [persistSelectedEntries 및 중요 표시](src/history/app/hooks/useHistoryEntries.ts#L85), [본문·메모 편집](src/history/app/hooks/useHistoryEntries.ts#L130), [updateSessionContent](src/storage/session-store/public-api/mutations.ts#L361), [applySessionContentPatch](src/storage/session-store/normalize.ts#L449).
- **심각도 및 우선순위** · High / P1 · 3순위. 같은 기록을 겹쳐 편집할 때 이미 성공한 변경이 조용히 사라진다.
- **신뢰도** · Confirmed.
- **문제 및 발생 조건** · History 화면 두 곳이 동일한 기간의 스냅샷을 가지고 있다. 화면 A가 첫 자막의 메모를 쓰고, 화면 B가 갱신되기 전에 둘째 자막의 중요 표시를 바꾼다. B는 자신의 오래된 전체 배열을 전송한다. 빠른 연속 동작이나 확인 대화 상자를 기다리는 구조 편집도 같은 배열 교체 경로를 탄다.
- **실제 영향** · 두 번째 동작은 성공하지만 첫 번째 메모가 없어질 수 있다. 삭제·병합·분할 역시 다른 엔트리를 보존할 수 있는 기준 버전 없이 전체 배열을 보낸다. 이 감사에서 재현한 것은 메모와 중요 표시의 독립 편집이다.
- **코드·테스트 근거** · 실제 세션 저장 API와 fake-indexeddb로 A·B의 저장 전 스냅샷 두 개를 읽었다. 두 변경을 순차 적용하고 다시 조회하니 둘째 중요 표시만 남고 첫째 메모 `A`는 `undefined`였다. 저장소는 최신 세션을 불러오지만 `patch.entries`로 배열 전체를 교체한다. [읽기·변경 트랜잭션](src/storage/session-store/mutations-internal.ts#L273) · [배열 교체](src/storage/session-store/normalize.ts#L454)
- **반증 검토 및 보호 장치** · UI의 빈 본문 검사와 구조 편집 확인창, 저장소의 활성 수집 가드, React 새로고침, 락과 DB 트랜잭션은 이미 만들어진 요청의 기준 버전을 검사하지 않는다. 1.0.21의 청크 digest 수정은 변경분을 제대로 저장한다. 이 경우에는 오래된 입력도 그대로 영속화한다. 패널의 단일 엔트리 중요 표시와 세션 메타데이터 필드별 패치는 더 좁은 갱신 경로다. 기존 동시 쓰기 회귀는 주로 세션 메타데이터와 autosave 조합을 검증한다. [활성 가드](src/storage/session-store/public-api/mutations.ts#L381) · [패널 중요 표시](src/storage/session-store/public-api/mutations.ts#L407) · [기존 동시성 테스트](tests/session-store-concurrency.test.ts#L54)
- **호출 관계 및 영향 범위** · History `SessionDetailPanel` → `useHistoryEntries` → `updateSessionContent` → 같은 세션의 IDB·폴백 저장. 정상 편집 결과를 다시 표시하는 처리까지 같은 경로에서 성공한다. [History UI 배선](src/history/app/App.tsx#L375)
- **권장 수정 방향** · 필드 편집에는 엔트리 ID와 의도한 필드만 전달해 잠금 안에서 최신본에 적용한다. 구조 편집은 대상 ID와 기대 구조 버전을 보내고, 전제 불일치 시 최신본을 보여주고 재확인을 받는다.
- **회귀 테스트** · 두 History 창이 같은 기록을 연 뒤 서로 다른 자막의 메모와 중요 표시를 바꾸면 양쪽 변경이 남아야 한다. 한 창에서 자막을 병합한 동안 다른 창이 같은 대상의 삭제를 확인하면 충돌을 알리고 완료된 병합을 보존해야 한다.

## 5. Potential Functional Gaps

| 판단             | 내용                                                                                                                                                                                                                                                                                                                                                                                      |
| ---------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 확인된 공백      | 전체 백업은 여러 파일로 나눌 수 있지만 기록 하나를 복원 가능한 여러 조각으로 분할하지 않는다. 단일 레코드가 상한을 넘으면 파트 생성이 실패하며 같은 ID로 조각을 가져와도 합쳐지지 않는다. README에도 명시된 현재 제한이다. [백업 파트 분할](src/storage/session-store/backup-bundle.ts#L186) · [복원 정책](src/storage/session-store/public-api/import-export.ts#L250)                    |
| 가능성 높은 공백 | 보관 한도를 넘는 라이브러리의 다중 파일 백업은 각 다운로드를 순차로 요청한다. 일부 파트만 내려받으면 누락 경고를 볼 수 있지만, 이어서 빠진 파트만 다시 생성하는 경로는 확인되지 않았다. 백업 완성도와 재개 요구는 실제 사용 빈도에 맞춰 판단할 수 있다. [파트 다운로드](src/history/app/hooks/useHistoryTransfer.ts#L345) · [누락 안내](src/history/app/hooks/useHistoryTransfer.ts#L516) |
| 검증 필요 가설   | 같은 시기 중계 방식이 달라지는 일반·보도·특별위 페이지, 보조 호스트, 장시간 숨김 탭·절전·재개에서 DOM 수집과 heartbeat가 얼마나 유지되는지는 로컬 fixture로 판단할 수 없다. 첫 스모크의 패널 대기 실패도 재현 빈도와 원인을 추가 관찰할 필요가 있다. [실중계 체크리스트](docs/testing/LIVE_CAPTURE_SMOKE_CHECKLIST.md)                                                                    |

브라우저 없는 수집과 HWP/HWPX/DOCX는 README가 별도 데스크톱 제품 기능으로 설명한다. 이 확장의 누락된 기능 집계에는 포함하지 않았다.

## 6. Documentation Mismatches

- **전체 JSON 백업 용량 안내** · README는 전체 JSON 백업 25 MiB 제한과 개별 세그먼트 저장을 주된 경로로 안내한다. 실제 History의 전체 백업 버튼은 세션 단위로 여러 파일을 자동 생성하고 파트 다운로드를 시작한다. 25 MiB가 단일 파트·가져오기 파일 기준임을 설명하고, 단일 레코드 제한과 여러 파트 복원 절차를 함께 적는 편이 정확하다. [README](README.md#L175) · [History 구현](src/history/app/hooks/useHistoryTransfer.ts#L322) · [브라우저 테스트](scripts/extension-smoke.mjs)
- **복구 설명의 보장 범위** · 재생이 언제 시도되는지와 큐의 새 수집분이 언제 보존되는지는 별개다. README와 CLAUDE의 복구 설명은 ISSUE-001·002의 현재 경로에서 성립하지 않는다. 수정 뒤 복구가 확인된 시점과 수동 재시도의 범위를 문서에 명시할 수 있다. [README](README.md#L179) · [종료 복구 상태 전이](CLAUDE.md#L308)
- **저장소 안내** · CLAUDE의 Spec Kit 초기화 안내와 달리 현재 체크아웃에 `.specify/`가 없다. AGENTS와 CLAUDE의 명시 요청 시에만 사용한다는 규칙을 적용했다. 문서 목록의 루트 허용 파일 열거에는 실제 추적되는 `GEMINI.md`가 빠져 있다. 이번 보고서의 루트 위치는 사용자의 명시 요구에 따른다. [CLAUDE](CLAUDE.md#L744) · [문서 목록](docs/README.md)

## 7. Recommended Fix Plan

| 단계        | 작업 및 의존 관계                                                                                                                                                            | 난이도 |
| ----------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------ |
| 즉시 수정   | ISSUE-001 재현을 회귀 테스트로 고정하고, 최신 수집 내용을 표현하는 판정과 큐 승인 조건을 정한다. 재생 사전 확인과 잠금 내 비교에 함께 적용한다.                              | 중상   |
| 즉시 수정   | ISSUE-002에 스냅샷별 승인·삭제를 구현한다. ISSUE-001의 버전 의미를 먼저 정하고, 역순 등록·이전 큐 호환성·새 컨텍스트 재생을 검증한다.                                        | 중상   |
| 즉시 수정   | ISSUE-003의 엔트리별 변경과 구조 편집 충돌 검사를 구현한다. 복구 정책 작업과 독립 착수할 수 있으며 완료 시 재생과 History 편집의 교차 회귀를 추가한다.                       | 중     |
| 안정성 개선 | 스모크 첫 대기 실패를 분류할 수 있게 fixture 응답, 확장 등록, content bootstrap 단계별 관측을 보강한다. 승인 시점 전후 SW 종료와 브라우저 재시작을 통합 시나리오로 고정한다. | 중     |
| 구조 개선   | 복구·편집 변경 검증 뒤 저장소 간 승인 규약과 오류 정책을 문서에 반영한다. 분할 백업 재개는 실제 사용 빈도와 비용을 확인해 별도 범위로 판단한다.                              | 하~중  |

## 8. Test Recommendations

- **단위** · 수집 리비전과 수정 시각 순서 역전, 리비전 없는 기존 레코드, 동일 리비전 재생, tombstone 이후 큐 재생, 필드 편집과 구조 충돌을 검증한다.
- **저장소 통합·동시성** · 지점별 deferred 신호로 큐의 읽기→새 쓰기→정리를 강제한다. IDB 성공과 강제 폴백 양쪽에서 같은 기대값을 사용한다. 두 History 클라이언트의 스냅샷을 고정한 후 DB를 다시 읽어 독립적인 변경이 둘 다 남는지 확인한다.
- **Chromium E2E** · 정상 종료 저장을 한 번 실패시키고 새 프로필 컨텍스트로 재시작한다. History 메타데이터 저장, 수동 복구, Blob 해제를 이어서 실행하고 마지막 자막과 사용자 편집이 함께 남는지 확인한다. 스모크 시간 초과 시 fixture·SW·content script 중 어느 단계에 도달했는지 출력한다.
- **플랫폼·마이그레이션** · 지원 대상으로 안내하는 Windows/macOS/Linux Chrome에서 OS 예약 파일명, 긴 한글명, UTF-8/BOM CSV, KST/UTC SRT·VTT, 이전 IDB 스키마→v5와 폴백 합류를 검증한다. 업그레이드 전후 세션 수·청크 수·자막 본문·사용자 편집을 비교한다.

## 9. Final Assessment

| 영역          | 평가와 근거                                                                                                                                           |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 기능 정확성   | 정상 DOM/iframe 수집, 저장 조회, 6종 내보내기와 JSON 왕복이 브라우저에서 동작했다. 오래된 History 스냅샷이 앞선 편집을 덮는 경우가 남아 있다.         |
| 런타임 안정성 | 탭별 생명주기 큐, 타임아웃·폴백, SW 재시작 후 Blob 해제는 구현 또는 실행에서 확인했다. 큐의 저장소 작업과 첫 스모크의 간헐 실패는 추가 검증 대상이다. |
| 데이터 무결성 | IDB 트랜잭션과 청크 정규화는 세션 단위 쓰기를 보호한다. 백엔드 경계의 복구 승인과 화면 편집 기준 버전은 세 이슈에서 보호가 불충분했다.                |
| 오류 복구     | 시작·수동 재생, dead-letter, 백엔드 재조정이 구성돼 있다. 미저장 자막이 있는 종료본을 잘못 승인하거나 삭제하는 경우 복구 수단이 사라진다.             |
| 호환성        | Windows Chromium과 KST 회귀를 로컬에서 실행했다. 운영 Chrome의 버전 범위, macOS/Linux 실브라우저, 실중계 및 외부 뷰어의 결과는 확인 범위 밖이다.      |
| 테스트 신뢰도 | 기존 829개 테스트와 재시도한 Chromium 스모크는 통과했다. 임시 재현은 기존 스위트가 다루지 않는 작업 순서에서 저장 결과가 달라짐을 보여준다.           |

가장 먼저 **ISSUE-001 복구 승인 기준**, **ISSUE-002 큐 항목 삭제 경합**, **ISSUE-003 History 편집 충돌**을 순서대로 수정한다.
