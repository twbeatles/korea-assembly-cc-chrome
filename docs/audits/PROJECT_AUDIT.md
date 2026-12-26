# Project Audit — 기능 구현·런타임 안정성 (Round 6)

> 대상: `korea-assembly-cc-chrome` 1.0.20 (Manifest V3 Chrome 확장), 기준 커밋 `c92669d`
> 감사일: 2026-12-25. 범위: 수집 → 자동 저장 → 종료·복구 → History 편집 → 내보내기·가져오기.
> 이전 감사: Round 5(2026-12-13, 기준 `a20c318`)까지의 본문은 git 이력에, 대응은 [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md)에 있다.
> 본문은 수정 전 상태의 기록이다. ISSUE-001~006은 2026-12-26 소스에서 수정했으며, 내용과 검증은 [Round 6 대응](AUDIT_REMEDIATION.md#round-6-대응)에 있다.

## 1. Executive Summary

전체 위험도는 **High**다. 수집·저장·복구의 기본 흐름은 동작하고 단위 테스트 790건이 모두 통과한다.
그러나 **사용자가 남긴 편집과 일부 발언이 오류 표시 없이 사라지는 경로**를 확인했다.
Critical로 볼 저장소 전체 파괴나 심각한 보안 사고는 확인하지 못했다.

| ID        | 문제                                                                   | 심각도 | 우선순위 | 신뢰도    |
| --------- | ---------------------------------------------------------------------- | ------ | -------- | --------- |
| ISSUE-001 | 자막 메모·중요 표시·라벨·발언자만 바꾸면 IndexedDB에 저장되지 않음     | High   | P0       | Confirmed |
| ISSUE-002 | 종료 후 패널에서 저장·내보내기하면 History의 삭제·병합·분할이 되돌아감 | High   | P1       | Confirmed |
| ISSUE-003 | 새 줄로 확정된 반복 발언이 중복으로 처리되어 저장되지 않음             | High   | P1       | Confirmed |
| ISSUE-004 | 내보내기가 시간 간격과 무관하게 반복 문장을 제거함(JSON 포함)          | Medium | P2       | Confirmed |
| ISSUE-005 | 자동 분할 저장이 늦게 재전송되면 종료 기록을 덮음                      | Medium | P2       | Likely    |
| ISSUE-006 | `중간 저장 후 새 세션` 직후 화면에 남은 자막이 새 세션에 중복 저장됨   | Medium | P2       | Confirmed |

**데이터 손상 가능성**

- ISSUE-001은 화면에 저장 완료를 알린 뒤 편집 내용을 잃는다. 사라진 내용은 복구할 수 없다. 자막 본문은 영향받지 않는다.
- ISSUE-003은 수집 시점에 발언을 버리므로 나중에 복구할 원본이 없다.
- ISSUE-002는 사용자가 정리한 결과를 수집 당시 상태로 되돌린다.
- ISSUE-004는 저장본을 건드리지 않지만, 내보낸 JSON만 남기고 원본을 지우면 유실이 된다.

## 2. Project Understanding

- **목적:** 국회 의사중계 페이지의 AI 자막을 실시간으로 모아 저장·편집하고 TXT·SRT·VTT·JSON·MD·CSV로 내보낸다.
- **구성:** TypeScript, React, Vite, Manifest V3. 런타임 의존성은 `react`와 `react-dom`이다. 자막을 외부 서버로 보내는 경로는 확인되지 않았다.
- **수집:** page world의 `MutationObserver`와 polling이 자막 줄을 읽는다. top frame의 `runtime-core`가 이를 `commitLiveRow` 또는 fallback 경로로 확정한다.
- **저장:** content script가 `PERSIST_SESSION_RECORD`를 보내고 service worker가 저장한다. 상태가 `running`이면 `updateRunningSession`, 그 외에는 `saveSession`을 쓴다.
- **저장소:** IndexedDB schema 5를 우선 사용한다. 세션 metadata와 자막 250개 단위 청크를 나눠 저장한다. 실패하면 `chrome.storage.local`, 마지막으로 메모리를 쓴다.
- **동시성:** 세션 쓰기는 Web Locks로 직렬화하고, IndexedDB `readwrite` transaction 안에서 최신 기록을 읽고 병합한다.
- **복구:** 종료 직전 스냅샷을 큐에 넣고 다음 시작 때 재생한다. 3회 연속 실패한 항목은 자동 재시도를 멈춘다. 삭제한 세션은 tombstone으로 구분한다.
- **편집:** History가 `updateSessionContent`로 자막을 바꾼다. 이후 수집 스냅샷이 오면 `mergeCaptureSnapshotWithStoredEdits`가 병합한다.
- **외부 의존성:** 국회 중계 페이지의 DOM 구조, Chrome 확장 API, 수집 의미론을 공유하는 데스크톱 저장소의 `parity/` 계약.

## 3. Audit Coverage & Limitations

**확인한 영역**

- `runtime-core`의 수집·저장·종료·분할·소유권·명령 처리, page world observer와 DOM 읽기
- subtitle pipeline, 출력 정규화, exporter
- session store의 IndexedDB·폴백·병합·삭제·가져오기·시작 정리, 종료 복구 큐, 설정 저장
- service worker 명령, offscreen Blob, 다운로드 추적, frame nonce
- History의 상세·자막 편집·입출력 훅, 패널 명령 연결, 확인 창
- `README.md`, `AGENTS.md`, `CLAUDE.md`, `GEMINI.md`, `docs/reference/DESKTOP_PARITY.md`, 빌드·CI 설정

일부 큰 파일은 관련 구간만 읽었다. popup·options 화면, History 목록 훅, `queries.ts`의 검색·페이지 처리, 패널 렌더러와 CSS는 전수 검토하지 않았다.

**분석 방법:** CodeGraph `codegraph_explore`로 저장 경로의 호출 관계와 영향 범위를 확인하고, 소스 열람과 테스트로 교차 검증했다.

**실행 결과 (Windows 11, 2026-12-25)**

| 검사                                                                           | 결과                                                  |
| ------------------------------------------------------------------------------ | ----------------------------------------------------- |
| `npx vitest run`                                                               | 통과, 101파일 790건                                   |
| `npm run typecheck`, `typecheck:ts6`, `lint`                                   | 오류 출력 없음                                        |
| `check:depsync`, `check:version`, `check:parity`, `check:coverage-calibration` | 통과                                                  |
| `npm run test:timezone`                                                        | 통과, 3파일 18건                                      |
| `npm run check:injected`                                                       | **실패**, 로컬 `public/injected-observer.js`가 오래됨 |
| 임시 재현 테스트                                                               | 12건 실행, 관찰값은 §4에 인용                         |

`check:injected` 실패는 제품 결함으로 분류하지 않았다. 이 파일은 Git 추적 대상이 아니며, `verify`와 CI는 검사 전에 새로 만든다. 로컬 `dist/`도 같은 시점의 빌드이므로 확장을 직접 로드하려면 먼저 다시 빌드해야 한다.

**수행하지 않은 검증**

- `npm run verify` 전체, coverage, `npm audit`, 새 빌드
- 실제 Chromium 확장 E2E와 실중계 수집
- macOS·Linux 실행, 저장소 용량 부족과 service worker 강제 종료 재현

재현 테스트는 `fake-indexeddb`와 jsdom에서 실행했다. ISSUE-001은 IndexedDB 구현 차이가 아니라 제품 코드의 청크 건너뛰기 조건에서 발생한다.

## 4. Findings

### [ISSUE-001] 자막 메모·중요 표시·라벨·발언자만 바꾸면 IndexedDB에 저장되지 않음

- 위치: `src/storage/session-store/entry-chunks.ts:39` / `buildChunkDigest`, `src/storage/session-store/idb/records.ts:170` / `writeChunkedSessionRecord`
- 심각도 및 우선순위: High / P0
- 신뢰도: Confirmed
- 문제 및 발생 조건:
  - 청크 digest는 id, 본문, 시각, 출처, 발언자 색·채널만 포함한다. `highlighted`, `entryNote`, `labels`, `speakerLabel`, `originalText`, `sourceEntryIds`는 빠져 있다.
  - 저장할 때 이전 digest와 같으면 해당 청크를 쓰지 않는다.
  - 따라서 이미 저장된 자막에서 위 필드만 바꾸면 세션의 `updatedAt`만 갱신되고 자막 청크는 그대로 남는다.
- 실제 영향:
  - History의 중요 표시 토글과, 본문을 바꾸지 않은 메모·라벨·발언자 편집이 사라진다. 기존 값을 지우거나 해제하는 편집도 저장되지 않는다.
  - `updateSessionContent`는 변경된 record를 반환하고 History는 저장 완료를 알린다. 다시 읽으면 이전 값이 나온다.
  - 같은 ID의 더 최신 JSON을 가져올 때도 메모와 중요 표시가 빠지지만 결과에는 `updatedCount: 1`로 집계된다.
  - 저장된 값에 의존하는 중요 표시 검색, 메모 포함 내보내기, JSON 백업에도 반영되지 않는다.
- 코드·테스트 근거:

  ```text
  updateSessionContent 반환값  {"h":true,"n":"메모","l":["중요"],"s":"위원장"}
  loadSession 재조회           {}
  본문도 함께 바꾼 경우        {"h":true,"n":"메모"}
  이후 표시 해제·메모 삭제     {"h":true,"n":"메모"}   (변경 전 값이 남음)
  최신 JSON 가져오기           updatedCount=1, 재조회 {}
  running 스냅샷에 중요 표시   {}
  ```

- 반증 검토 및 보호 장치:
  - Web Locks와 transaction은 정상이다. 쓰기 자체를 건너뛰므로 막아 주지 못한다.
  - 같은 청크의 본문이나 시각이 바뀌면 청크 전체를 다시 쓰므로 함께 저장된다. 수집 중 패널에서 한 중요 표시는 이후 같은 청크가 바뀌면 저장될 수 있다.
  - 병합·분할은 새 id를, 삭제는 다른 목록을 만들므로 이 문제에 해당하지 않는다. `chrome.storage.local` 폴백은 전체 기록을 저장하므로 영향이 없다.
  - 기존 테스트 `tests/session-store.test.ts:1783`은 본문도 함께 바꾸고 반환값만 확인한다. 그래서 통과한다.
- 호출 관계 및 영향 범위: History `persistSelectedEntries` → `updateSessionContent` → `persistResolvedSessionRecord` → `writeChunkedSessionRecord`. `saveSession`, `updateRunningSession`, `importSessionRecords`도 같은 쓰기 함수를 거친다.
- 권장 수정 방향:
  - digest에 저장되는 `SubtitleEntry` 필드를 모두 포함한다. 필드가 추가될 때 다시 빠지지 않도록 정해진 순서로 전체 entry를 직렬화하는 방식이 안전하다.
  - 구분자 `|`로 값을 잇는 방식은 서로 다른 값이 같은 문자열이 될 수 있으므로 함께 바꾼다.
  - 기존 digest는 다음 저장 때 불일치하여 청크가 다시 써진다. schema migration은 필요하지 않다. 이미 사라진 편집은 복구되지 않는다.
- 회귀 테스트: 저장된 자막에서 여섯 필드를 하나씩만 바꾸고 `loadSession`으로 다시 읽는다. 모든 값이 새 값이어야 한다. 해제·삭제와 같은 본문의 최신 JSON 가져오기도 확인한다.

### [ISSUE-002] 종료 후 패널에서 저장·내보내기하면 History의 삭제·병합·분할이 되돌아감

- 위치: `src/content/app/runtime/orchestrator/runtime-core/session-commands.ts:231` / `exportCurrentSessionUnlocked`, 같은 파일 `:71`, `:197`, `src/storage/session-store/normalize.ts:250` / `mergeCaptureEntriesWithUserEdits`
- 심각도 및 우선순위: High / P1
- 신뢰도: Confirmed
- 문제 및 발생 조건:
  1. 수집을 종료하고 중계 탭은 열어 둔다.
  2. History에서 해당 기록의 자막을 삭제·병합·분할한다. 종료된 기록이므로 허용된다.
  3. 같은 중계 탭의 패널에서 `TXT 저장` 등 파일 내보내기, `지금 저장`, `최신 중요 표시` 중 하나를 실행한다.
  4. 패널은 메모리에 남은 수집 당시 entry 목록을 먼저 `saveSession`으로 저장한다. 병합 함수는 이 목록을 기준으로 결과를 만든다.
- 실제 영향: 삭제한 자막이 돌아오고, 병합·분할한 자막은 원래 자막으로 바뀐다. 사용자는 파일만 저장하려 했는데 원본 기록이 바뀐다. 내보낸 파일에도 편집 전 내용이 들어간다.
- 코드·테스트 근거: 실제 패널 명령과 저장소를 연결해 재현했다.

  ```text
  History에서 삭제한 뒤   ["첫 번째 발언입니다","세 번째 발언입니다"]
  패널 TXT 저장 뒤       ["첫 번째 발언입니다","삭제할 두 번째 발언","세 번째 발언입니다"]
  병합 뒤 다시 저장      ["e0","e1","e2"]   (병합 entry가 사라짐)
  ```

- 반증 검토 및 보호 장치:
  - 병합 함수는 id가 같은 자막의 본문·메모 수정은 보존한다. 저장본에만 있거나 저장본에서 빠진 id는 처리하지 않는다.
  - 구조 편집 가드는 수집 중에만 적용된다. 이 시나리오는 종료 후라서 해당하지 않는다.
  - 신구 비교 옵션 `skipIfStoredNewer`는 종료 큐 재생에서만 쓰인다.
  - 중계 탭을 새로고침하거나 닫은 뒤에는 이전 메모리 상태가 없으므로 발생하지 않는다.
- 호출 관계 및 영향 범위: 패널·popup·사이드 패널의 저장·내보내기 명령 → `persistSessionRecord` → service worker → `saveSession` → `mergeCaptureSnapshotWithStoredEdits`.
- 권장 수정 방향:
  - 이미 저장에 성공한 종료 세션은 다시 저장하지 않고 저장본을 내보낸다. 저장이 실패한 상태이거나 저장본이 없을 때만 먼저 저장한다.
  - 종료 후 `최신 중요 표시`는 전체 스냅샷 저장 대신 해당 entry만 수정한다.
  - 저장소에서도 종료 기록의 구조 편집 여부를 구분할 revision이나 표식을 둔다. `updatedAt` 비교만으로는 부족하다. 패널 명령이 새 시각으로 스냅샷을 만들 수 있다.
- 회귀 테스트: 자막 3개를 종료 저장하고 History에서 하나를 삭제한 뒤 패널 TXT 저장을 실행한다. 저장본과 파일 모두 2개여야 한다. 병합·분할과 `지금 저장`, `최신 중요 표시`에도 같은 조건을 적용한다.

### [ISSUE-003] 새 줄로 확정된 반복 발언이 중복으로 처리되어 저장되지 않음

- 위치: `src/core/subtitle-pipeline/commit.ts:294` / `commitLiveRow`, `src/core/subtitle-pipeline/extract.ts:126` / `extractIncrementalTextFromHistory`
- 심각도 및 우선순위: High / P1
- 신뢰도: Confirmed
- 문제 및 발생 조건:
  - 사이트가 고유한 줄 key를 준 새 확정 자막도 과거 전체 문자열과 비교한다.
  - 공백을 뺀 길이가 기본 8자 이상이고 이전 기록 어딘가에 같은 문자열이 있으면 `contained_in_history`로 버린다.
  - 최근 기록에서 찾지 못하면 최대 50,000자의 이력까지 검사한다. 몇 분 뒤의 발언도 대상이 된다.
- 실제 영향: 회의에서 되풀이되는 의결 문구나 질의가 기록에서 빠진다. 같은 문장이 더 긴 과거 발언의 일부여도 빠진다. 원문을 따로 보관하지 않으므로 복구할 수 없다.
- 코드·테스트 근거: key가 `stxt0`부터 `stxt4`까지 서로 다른 확정 줄을 1분 간격으로 `handleTopFrameEvent`에 넣었다.

  ```text
  입력: 이의 없으십니까? / 없습니다 / 의사일정 제1항은 가결되었음을 선포합니다 /
        다음은 의사일정 제2항입니다 / 이의 없으십니까?
  저장: 앞의 4개만 저장. 마지막 "이의 없으십니까?" 누락
  ```

  `commitLiveRow`를 직접 호출한 재현에서도 두 번째 문장과, 앞 문장의 일부인 `가결되었음을 선포합니다`가 `row_duplicate`로 처리됐다.

- 반증 검토 및 보호 장치:
  - `contained_in_history`는 데스크톱과 공유하는 벡터이며 fallback의 누적 원문을 다시 저장하지 않으려면 필요하다. 다만 고유 key를 가진 새 줄의 반복 발언을 버리는 것이 의도라는 문서나 테스트는 찾지 못했다.
  - 8자 미만은 이 조건에 걸리지 않는다. 예를 들어 물음표가 없는 `이의 없으십니까`는 7자라 남는다.
  - `중복으로 볼 최소 글자 수` 설정을 높이면 줄일 수 있지만 사용자는 누락 사실을 알기 어렵다.
  - 고유 key가 없는 일반 자막은 실제 반복과 화면 재관측을 구분할 정보가 부족하므로 이 이슈에서 제외했다.
- 호출 관계 및 영향 범위: observer·polling → `handleTopFrameEvent` → `applyStructuredRowsEvent` → `commitLiveRow` → `extractIncrementalTextWithRecentHistory`. 데스크톱에도 같은 추출 함수가 있다(`core/subtitle_pipeline_impl/incremental.py:59`). **정정(2026-12-26):** 데스크톱은 구조화 수집이 이어지는 동안 새 줄을 빈 baseline으로 비교하므로(`ui/main_window_impl/pipeline_state.py`) 이 문제가 없다.
- 권장 수정 방향:
  - 아직 저장하지 않은 고유 key의 줄에는 `contained_in_history` 제거를 적용하지 않는다. 직전 줄과의 접두 겹침만 제한적으로 제거한다.
  - reset이나 재연결 뒤 같은 줄이 다시 나타나는 경우는 key, 순서, 시간으로 따로 막는다. 이 보호 없이 조건만 없애면 중복 저장이 늘 수 있다.
  - 정정(2026-12-26): 데스크톱 제품 코드는 바꿀 필요가 없어 Chrome만 맞추고, 규칙을 `parity/` 계약에 기록했다.
- 회귀 테스트: 서로 다른 key로 1분 간격의 같은 문장을 넣으면 2건이 저장되어야 한다. 같은 key의 재전송과 reset 직후 같은 화면의 재관측은 1건이어야 한다.

### [ISSUE-004] 내보내기가 시간 간격과 무관하게 반복 문장을 제거함(JSON 포함)

- 위치: `src/core/output-normalizer.ts:190` / `trimCarryOverText`, `src/storage/session-store/export-payload.ts:56`
- 심각도 및 우선순위: Medium / P2
- 신뢰도: Confirmed
- 문제 및 발생 조건:
  - `isExactCarryOverDuplicate`는 20자 이상 문장을 12초 안에서 반복된 경우에만 제거한다.
  - 뒤이어 실행되는 `trimCarryOverText`에는 시간 조건이 없다. 최근 12개 자막에 같은 20자 이상 문자열이 있으면 제거한다. 앞뒤가 10자 이상 겹쳐도 앞부분을 자른다.
  - JSON도 같은 정규화를 거친다.
- 실제 영향: 저장소에는 남아 있는 발언이 파일에서 빠진다. README는 JSON을 "기록 전체 백업·복원용"으로 설명하고, 전체 백업이 25 MiB를 넘으면 세그먼트 JSON을 따로 저장하도록 안내한다. 이 파일로 복원하면 자막 수가 줄 수 있다.
- 코드·테스트 근거: 자막 5개를 1분 간격으로 저장하고, 첫째와 셋째에 같은 20자 이상 의결 문구를 넣었다.

  ```text
  저장본 5개 → JSON ["e0","e1","e3","e4"]. TXT에서도 셋째 문장 누락
  ```

- 반증 검토 및 보호 장치:
  - 내보내기 시 누적 자막을 정리하는 것은 문서화된 의도다. `tests/session-store.test.ts:913`도 JSON에서 2초 간격의 중복이 제거되기를 기대한다. 문제는 12초 조건이 뒤 단계에서 무력해지는 점과, 복원용 JSON에도 적용되는 점이다.
  - `전체 JSON 백업`은 정규화하지 않은 record를 직렬화하므로 영향이 없다.
- 호출 관계 및 영향 범위: 패널·History 내보내기 → `createSessionExportPayload` → `normalizeSessionForExport` → 모든 exporter. 최근 줄 복사도 같은 출력 정규화를 쓴다.
- 권장 수정 방향:
  - JSON은 저장된 entry를 그대로 내보낸다. JSON의 현재 중복 제거를 기대하는 기존 테스트도 이 결정에 맞게 바꾼다.
  - 다른 형식의 `includes` 제거와 접두 자르기에도 시간 조건을 적용하고, 서로 다른 key의 줄은 보존한다.
- 회귀 테스트: 1분 간격의 같은 20자 이상 문장이 6개 형식에 모두 2번 나와야 한다. JSON을 내보낸 뒤 빈 저장소에 가져오면 entry 수·id·본문이 같아야 한다.

### [ISSUE-005] 자동 분할 저장이 늦게 재전송되면 종료 기록을 덮음

- 위치: `src/storage/session-store/public-api/mutations.ts:175` / `saveSession`, `src/shared/chrome-api.ts:42` / `sendRuntimeMessage`, `src/content/app/runtime/orchestrator/runtime-core/session-lifecycle.ts:446` / `rollOverRunningSessionSegment`
- 심각도 및 우선순위: Medium / P2
- 신뢰도: Likely
- 문제 및 발생 조건:
  1. 자동 분할이 현재 세션의 `saved` 스냅샷을 보낸다. 이 작업은 `captureLifecycleLock` 밖에서 실행된다.
  2. 메시지 연결이 일시적으로 끊겨 80ms 또는 160ms 뒤 재전송된다.
  3. 그 사이 사용자가 수집을 종료하면 대기 자막까지 포함한 `stopped` 기록이 같은 id로 저장된다.
  4. 재전송된 이전 스냅샷이 나중에 도착해 기록을 덮는다.
- 실제 영향: 분할 저장 중 대기하던 마지막 자막이 사라지고 상태가 `stopped`에서 `saved`로 바뀐다.
- 코드·테스트 근거: 저장소 단계는 재현했다. 자막 3개의 최신 `stopped` 기록 뒤에 자막 2개의 이전 `saved` 스냅샷을 저장하자 `{"st":"saved","n":2}`가 됐다. 메시지 단절과 종료가 겹치는 전체 과정은 실제 브라우저에서 재현하지 않았다.
- 반증 검토 및 보호 장치:
  - 재전송이 없으면 Web Lock이 도착 순서대로 처리하므로 정상 경로에서는 발생하지 않는다.
  - 분할 token은 응답 뒤의 메모리 상태만 보호하고, 이미 보낸 저장 요청은 막지 못한다.
  - `updateRunningSession`에는 Round 5에서 신구 비교가 들어갔지만 `saveSession`에는 적용되지 않았다.
- 호출 관계 및 영향 범위: `handleTopFrameEvent` → `rollOverRunningSessionSegment` → `persistSessionRecord` → `saveSession`. 페이지 종료 저장의 1회 재시도도 같은 함수를 쓴다.
- 권장 수정 방향: 자동 저장·분할·종료 스냅샷에 세션별 증가 번호를 붙이고 저장소가 이전 번호를 거부하게 한다. 작은 수정으로는 분할 저장에만 신구 비교를 적용할 수 있다. ISSUE-002의 저장 정책과 함께 설계한다.
- 회귀 테스트: 분할 저장의 첫 전송을 실패시키고 재전송 전에 종료를 완료한다. 최종 상태는 `stopped`이고 대기 자막이 모두 남아야 한다.

### [ISSUE-006] `중간 저장 후 새 세션` 직후 화면에 남은 자막이 새 세션에 중복 저장됨

- 위치: `src/content/app/runtime/orchestrator/runtime-core/session-commands.ts:105` / `saveAndStartNewSession`, `session-lifecycle.ts:173` / `resetRuntimeState`
- 심각도 및 우선순위: Medium / P2
- 신뢰도: Confirmed(중복 저장), 유실은 아래 조건에서만 가능
- 문제 및 발생 조건:
  - 저장 뒤 live ledger와 확정 이력을 모두 비운다. 페이지에 남아 있는 이전 줄은 다음 이벤트에서 새 줄로 처리된다.
  - 저장 응답을 기다리는 동안 확정된 자막은 이전 상태에만 추가되고 곧 초기화된다.
- 실제 영향: 화면에 보이던 이전 자막이 새 세션에 새 시각으로 다시 저장된다. 저장 대기 중 확정된 줄은 화면에 남아 있으면 새 세션으로 들어가지만, 다음 이벤트 전에 화면에서 사라지면 양쪽 기록에서 빠진다.
- 코드·테스트 근거: 저장 응답을 지연시키고 그 사이 두 번째 줄을 넣었다.

  ```text
  이전 세션 저장본      ["첫 번째 발언입니다"]
  초기화 직후 새 세션   []
  다음 이벤트 뒤        ["첫 번째 발언입니다","저장 중에 확정된 두 번째 발언","세 번째 발언입니다"]
  ```

- 반증 검토 및 보호 장치:
  - 자동 분할은 이벤트를 큐에 넣고 확정 이력과 줄 상태를 이어받아 같은 문제를 막는다. 이 명령에는 두 보호가 모두 없다.
  - `captureLifecycleLock`은 명령끼리만 직렬화하고 자막 이벤트는 막지 않는다.
  - 저장이 끝나기까지의 시간은 보통 짧으므로 유실보다 중복이 더 현실적이다.
- 호출 관계 및 영향 범위: 패널 `더보기` → `saveAndStartNewSession` → `saveCurrentSessionSnapshotUnlocked` → `resetRuntimeState`.
- 권장 수정 방향: 자동 분할의 이벤트 큐와 이력 승계를 재사용하되 새 세션은 별도 lineage로 시작한다. 새 세션 id의 수집 소유권도 전환 즉시 등록한다.
- 회귀 테스트: 저장 대기 중 새 줄을 넣고 페이지에는 이전 줄을 남겨 둔다. 두 세션을 합쳤을 때 각 줄이 정확히 한 번만 있어야 한다.

## 5. Potential Functional Gaps

**확인된 공백**

- 자막 편집 테스트가 반환값에 치우쳐 있어 저장 후 재조회를 검증하지 않는다. ISSUE-001을 놓친 직접 원인이다.
- 실제 브라우저 스모크에도 저장된 자막의 메모만 수정하고 다시 여는 흐름이 없다.
- History의 구조 편집 뒤 같은 세션의 패널 명령을 실행하는 테스트가 없다.
- 서로 다른 key의 반복 발언을 다루는 테스트와 parity 벡터가 없다.
- History에서 삭제한 기록은 열린 중계 탭의 패널에서 저장·내보내기하면 다시 생긴다. 임시 테스트로 확인했다. `CLAUDE.md`가 `saveSession`을 명시적 복원으로 허용하므로 버그로 분류하지 않았다. 다만 사용자가 `TXT 저장`을 복원 동작으로 예상하기 어려워 정책 결정이 필요하다.

**가능성 높은 공백**

- `runtime-core/persistence.ts:382`의 저장 완료 처리가 대기 중 새로 예약된 타이머의 핸들까지 지운다. 예약을 취소하지 못해 저장이 추가로 실행될 수 있다. 타이머 실행 시 수집 상태를 다시 확인하므로 데이터 유실 근거는 없다.
- 단일 기록이 25 MiB를 넘으면 전체 백업과 JSON 복원을 지원하지 않는다. README에 적힌 기존 제한이다.

**검증이 필요한 가설 (Speculative)**

- 자동 분할 저장 중 페이지를 닫으면 메모리 큐의 자막이 종료 스냅샷에 포함되지 않을 수 있다.
- 사이트가 짧은 시간 안에 `stxt` key를 다른 발언에 재사용하면 기존 자막을 덮을 수 있다. 실제 재사용은 관찰하지 못했다.
- 숨긴 탭에서 타이머가 늦어지고 자막도 없으면 `지금 저장` 뒤의 `saved` 기록에 대한 삭제 가드가 약해질 수 있다.

## 6. Documentation Mismatches

- `README.md:172`는 JSON을 기록 전체 백업·복원용으로, `CLAUDE.md` §7.1은 전체 복원이 가능한 구조로 설명한다. 실제 단일·연속 캡처 JSON은 반복 문장을 제거한다(ISSUE-004).
- `CLAUDE.md`의 2026-09-09 항목은 History의 메모·중요 표시·라벨·발언자를 보존한다고 적는다. 본문이 바뀌지 않으면 처음부터 저장되지 않는다(ISSUE-001).
- `GEMINI.md` §3은 최신 감사 대응을 Round 3으로 안내한다. 기준 커밋에서 최신 대응은 Round 5다.
- `README.md:29`는 `docs/audits/PROJECT_AUDIT.md`를 Round 3 감사로, `CLAUDE.md`는 Round 5 감사로 안내한다. 이 보고서로 두 안내가 모두 낡았다. 이번 범위가 보고서 작성이므로 수정하지 않았다.

## 7. Recommended Fix Plan

| 단계        | 작업                                                   | 의존 순서                | 난이도 |
| ----------- | ------------------------------------------------------ | ------------------------ | ------ |
| 즉시 수정   | ISSUE-001 digest에 모든 저장 필드 포함, 재조회 테스트  | 없음, 단독 배포 가능     | 낮음   |
| 즉시 수정   | ISSUE-002 종료 후 내보내기의 불필요한 재저장 제거      | ISSUE-001 다음           | 중간   |
| 안정성 개선 | ISSUE-004 JSON 원본 보존, 나머지 형식에 시간 조건 적용 | 없음                     | 중간   |
| 안정성 개선 | ISSUE-003 고유 key 줄의 반복 허용과 재관측 보호        | parity 벡터와 양쪽 구현  | 높음   |
| 안정성 개선 | ISSUE-006 자동 분할의 전환 절차 재사용                 | ISSUE-003의 규칙 확정 후 | 중간   |
| 구조 개선   | ISSUE-005 스냅샷 순서 번호와 저장소의 이전 스냅샷 거부 | ISSUE-002 정책과 함께    | 중간   |

ISSUE-003만 고치면 새로 저장된 긴 반복 문장이 내보내기에서 다시 빠질 수 있다. ISSUE-004를 먼저 또는 함께 배포한다.

## 8. Test Recommendations

- **단위:** entry의 저장 필드를 하나씩 바꿔 digest가 달라지는지 확인한다. 새 필드를 추가하면 검사 대상 누락으로 실패하게 만든다.
- **통합:** 모든 저장 API 테스트에 `loadSession` 재조회를 넣는다. JSON 내보내기 → 삭제 → 가져오기의 왕복 결과도 비교한다.
- **수집:** 다른 key의 같은 문장, 같은 key의 재전송, reset 후 재관측, 긴 문장에 포함된 짧은 문장을 구분한다. 데스크톱에도 같은 벡터를 적용한다.
- **동시성:** 메시지 실패와 재전송 시점을 제어해 분할과 종료를 교차시킨다. 중간 저장 응답을 지연시키고 자막 이벤트를 넣는다.
- **E2E:** Chromium에서 수집 종료 → History 메모 수정 → 새로고침, History 자막 삭제 → 패널 TXT 저장을 실행하고 저장본과 파일을 비교한다.
- **플랫폼:** 이번 이슈는 운영체제와 무관하다. 별도 플랫폼 테스트를 늘리기보다 기존 파일명·시간대 테스트를 유지한다.

## 9. Final Assessment

| 항목          | 평가      | 근거                                                                                          |
| ------------- | --------- | --------------------------------------------------------------------------------------------- |
| 기능 정확성   | 개선 필요 | 자막 메모 편집이 저장되지 않고(001), 반복 발언이 기록·파일에서 빠진다(003, 004)               |
| 안정성        | 보통      | 기본 수집과 fallback은 테스트를 통과한다. 분할·새 세션 전환에 경합이 남아 있다(005, 006)      |
| 데이터 무결성 | 개선 필요 | 잠금과 transaction은 갖췄지만 쓰기 생략과 병합 기준 때문에 편집이 사라진다(001, 002)          |
| 오류 복구     | 양호      | 종료 큐, 재시도 제한, 폴백 병합이 있다. 001–004는 오류가 표시되지 않아 복구가 시작되지 않는다 |
| 호환성        | 양호      | 시간대·파일명 처리는 테스트가 있다. 실제 브라우저와 다른 운영체제는 이번에 확인하지 않았다    |
| 테스트 신뢰도 | 보통      | 790건이 통과하지만 저장 후 재조회와 화면 간 흐름이 부족해 위 문제를 잡지 못했다               |

**가장 먼저 수정할 문제**

1. **ISSUE-001** — 수정 범위가 작고 편집 유실을 바로 막는다.
2. **ISSUE-002** — 내보내기가 사용자가 편집한 원본을 되돌리지 않게 한다.
3. **ISSUE-003** — 수집하지 못한 발언은 복구할 수 없다. ISSUE-004와 함께 배포한다.
