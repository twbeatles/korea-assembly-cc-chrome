# Audit Remediation

2026-11-05 감사 본문은 `git show a20527a:PROJECT_AUDIT.md`로 확인할 수 있다. 아래 제안별 대응과 검증 수치는 당시 수정 기준이다. 최신 감사는 [Round 6](PROJECT_AUDIT.md)이고 대응은 [Round 6 대응](#round-6-대응)에 있다. 이전 라운드 대응은 [Round 3](#round-3-대응)·[Round 4](#round-4-대응)·[Round 5](#round-5-대응)를 참고한다.

설정·다운로드 및 캡처/브리지 추가 감사(Round 2) 본문과 버전별 릴리스 문서는 삭제했으며 git 이력에서 확인할 수 있다.

## 제안별 대응

| 감사 제안                         | 대응                                                                                                                      | 검증                                                                                                                         |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- |
| ISSUE-001 양 백엔드 상태 조정     | transaction 전 폴백 read, transaction 내 최신 IDB와 비교, 실패 시 읽은 IDB를 폴백 mutator에 전달; 버전 조건부 복사본 정리 | `session-store-failover.test.ts`: 메모·tags·교정 원문·entry note/labels·새 자막 보존, IDB→폴백 write 실패, storage read 실패 |
| ISSUE-002 공용 인덱스 직렬화·복구 | 별도 공용 Web Lock, 세션→공용 잠금 순서, durable 키에서 index/metadata 재구성, 중단된 migration의 최신 key 보존           | 독립 모듈 A/B 테스트, 실제 Chromium SW+History 폴백 저장·재로드                                                              |
| ISSUE-003 삭제 실패 전달          | 세션 잠금 안에서 삭제, IDB 오류 전파, 삭제 확인 후 폴백·큐·tombstone 처리                                                 | IDB delete 오류 주입→실패→원본 확인→재시도 제거                                                                              |
| 저장 실패·quota·캐시              | 읽기 실패를 부재로 오판하지 않음; 영속화 성공 후 메모리 확정; 실패한 삭제/전체 정리에서 메모리부터 비우지 않음            | failover 장애 주입·기존 storage/recovery 테스트                                                                              |
| 분할 중 종료                      | drain 중 새 rollover 차단; 추가로 발견한 대기 이벤트 누락을 수정                                                          | `runtime-stop-recovery.test.ts`: 임계 도달 상태에서 복수 대기 자막 모두 최종 snapshot 반영                                   |
| 종료 실패 후 재실행               | failed-stopped guard와 함께 durable 종료 큐 적재 시도                                                                     | `stopped-session-durability.test.ts`, 기존 replay/tombstone/startup 테스트                                                   |
| 백업 중 동시 변경                 | 시작 시 대상 ID union 고정; hydration 누락은 오류; IDB·폴백 목록 읽기 실패 시 불완전한 성공 방지                          | membership 변경 테스트, 누락 record 거부, 실제 전체 bundle 다운로드·JSON 복원                                                |
| 25 MiB 초과 백업                  | 안전한 세그먼트 전체 JSON 개별 저장·파일별 복원 절차를 오류와 README에 명시                                               | 기존 크기 한도·parser·import 테스트. 같은 ID 부분 JSON 병합을 안내하지 않음                                                  |
| 구조·테스트 가능성                | 기존 최신 record 선택 정책 재사용, 명명된 공통 잠금 helper, 완료 큐 정리; production 테스트 전용 API 추가 없음            | 타입 검사·lock brand/실패 복구·독립 환경 회귀                                                                                |
| 문서 불일치                       | README·현재 CLAUDE·coverage 주석 Node 26 기준, 과거 delta는 이력으로 구분                                                 | 툴체인 보정·version 검사                                                                                                     |
| OS/타임존 검증                    | Windows/Linux/macOS CI job, UTC/KST 경계의 storage·파일명·CSV·backup 회귀                                                 | 로컬 Windows 검증과 원격 CI 실행을 구분                                                                                      |
| 장시간·절전·실중계                | 수동 운영 체크리스트 보강, 복구 보장 경계 명시                                                                            | 이번에는 실중계·OS 강제 종료를 실행하지 않음                                                                                 |

## 보존 정책과 한계

- 새 DB schema·백업 포맷·의존성을 도입하지 않는다. 기존 IDB/폴백 record 및 backup v1을 유지한다.
- 원본 IDB를 읽지 못한 캡처 폴백에는 내부 조정 표식을 남긴다. 복구 시 기존 편집을 보존하되 폴백에서 명시적으로 변경·비운 메타데이터를 우선한다. 이 표식은 공개 JSON·정상 IDB 저장 정규화에서 제거한다.
- 폴백 index/metadata는 검색용 파생 상태이며 durable 본문을 기준으로 복구한다. 손상된 개별 본문을 자동 삭제하지 않는다.
- Web Locks가 없는 환경에서는 메모리 큐와 durable 키 재발견으로 보완하지만, 지원 Chrome의 cross-context 잠금과 동등한 원자성을 주장하지 않는다.
- 백업은 전체 라이브러리의 완전한 시점 snapshot이 아니다. 시작 시 대상 ID 집합을 고정하고, 내용은 각 record를 읽을 때의 상태다.
- 25 MiB 전체 제한은 유지한다. 안내된 우회는 각 세그먼트 전체 파일이 25 MiB 이하일 때 유효하다. 단일 세그먼트 초과 복원·동일 ID 부분 JSON 자동 병합은 지원하지 않는다.
- Chrome storage까지 실패하거나 OS가 미저장 상태를 즉시 종료하면 마지막 데이터 완전 복구는 보장할 수 없다. 실패 guard와 진단은 유지한다.
- macOS/Linux·실중계·장기 절전·OS 강제 종료 결과를 로컬 성공으로 기재하지 않는다.

## 검증 결과

- `npm run verify`: **통과**. depsync/version/injected/coverage 보정/형제 저장소 parity/format/lint/TS7/coverage/TS6/production audit/build 전체 실행.
- 단위·통합 테스트: **80 files / 531 tests passed** (기존 516개 대비 15개 추가).
- 핵심 저장 장애 6개와 분할 중 종료 누락은 수정 전 실패를 확인했다. 새 안내 문구 때문에 실패한 기존 UI 테스트도 안내 내용과 안전한 개별 백업 절차를 검증하도록 갱신했다.
- 커버리지: statements **77.59%**, branches **69.23%**, functions **79.34%**, lines **77.68%**. 폴백 저장 statements는 **23.41% → 71.49%**, branches는 **18.33% → 63.12%**. 기존 coverage 제외 범위·임계값은 완화하지 않았다.
- production 의존성 감사: **0 vulnerabilities**. 새 의존성 설치·lockfile 변경 없음.
- 최신 production build로 `EXTENSION_E2E_HEADLESS=1; node scripts/extension-smoke.mjs`: **통과**. 기존 6종 출력·재시작 검증에 전체 library bundle 왕복 및 SW/History 독립 환경 폴백 저장·재조회 추가.
- `TZ=Asia/Seoul`, `TZ=UTC` 각각 timeline/CSV/backup **14 tests passed**. 로컬 OS는 Windows다.
- OS matrix는 CI 설정에 추가했다. 원격 macOS/Linux 실행 결과 및 실중계·장기 절전·OS 강제 종료의 성공을 여기서 주장하지 않는다.
- 실제 사용자 데이터는 사용하지 않았다. 감사 본문과 이 문서의 차이는 수정 전 발견과 수정 후 검증의 차이다.

## Round 3 대응

2026-12-10 기준. 이 변경은 1.0.18 소스의 후속 수정이다. 배포된 1.0.18 패키지의 검증 기록은 릴리스 문서에 있다.

| 감사 항목            | 적용 내용                                                                                                                                                                                   | 회귀 검증                                                                                                                             |
| -------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| ISSUE-001            | 세션 잠금 안에서 tombstone을 읽고, 조회가 끝나면 IndexedDB 트랜잭션을 연다.                                                                                                                 | Chrome storage 응답을 타이머로 지연해 첫 자동 저장이 IndexedDB에 남는지 확인한다.                                                     |
| ISSUE-002            | 회의·전체 삭제와 기록 구조 편집에 최근 `running` 상태 및 세션별 heartbeat를 적용한다. 같은 origin의 탭은 Web Lock으로 소유권 갱신을 직렬화한다.                                             | heartbeat가 30초 늦어진 회의의 모든 세그먼트 보존, 두 탭의 claim·heartbeat 교차 실행, History 삭제 및 구조 편집 버튼 상태를 검증한다. |
| ISSUE-003            | 기록 갱신과 해당 세션 heartbeat가 모두 5분 넘게 오래된 `running`을 고아 기록으로 판정한다. History가 열리면 세션 잠금 안에서 다시 확인한 뒤 마지막 저장 시점을 유지하며 `stopped`로 닫는다. | 오래된 기록 정리, heartbeat가 남은 `running` 보호, 정리 후 전체 삭제 허용을 검증한다.                                                 |
| ISSUE-004            | 사용자 지정 상한을 10,000개·600,000자·600분으로 제한한다. Options는 허용 범위를 표시하고, 기존 저장값이 상한을 넘으면 읽을 때 상한을 적용한다.                                              | 상한과 상한 초과 입력, 기존 설정 정규화를 검증한다.                                                                                   |
| ISSUE-005            | 전체 삭제 시 읽어 둔 ID 범위를 IndexedDB·폴백·종료 큐에 적용한다. 범위를 읽지 못한 저장소는 오류를 보고한다.                                                                                | 범위 조회 직후 생긴 IndexedDB·폴백 기록 및 종료 복구 항목의 보존을 검증한다.                                                          |
| 늦게 생성된 Blob URL | 타임아웃 뒤에 생성 응답이 도착하면 URL을 즉시 회수한다.                                                                                                                                     | data URL 다운로드 한 건과 늦게 도착한 Blob URL 회수를 검증한다.                                                                       |

수집 여부는 기록의 마지막 갱신 시각과 heartbeat로 추정한다. Web Lock의 직렬화 범위는 같은 origin이다. 종료 큐 replay는 startup·install 경로에서 실행된다. 분할 상한은 일반적인 수집 레코드 크기에 여유를 두며, 서비스 워커의 직렬화 크기 검사도 계속 적용한다. 실중계 장시간 수집 및 숨김 탭의 타이머 지연 빈도는 [운영 체크리스트](../testing/LIVE_CAPTURE_SMOKE_CHECKLIST.md)에서 확인한다.

### Round 3 검증 결과

- Windows에서 `npm run verify` 통과. 테스트 97개 파일의 711건, TypeScript 7·6, ESLint, Prettier, 커버리지 기준, 프로덕션 빌드를 확인했다.
- 커버리지는 statements 80.68%, branches 72.20%, functions 82.37%, lines 80.80%다. 프로덕션 의존성 감사에서 취약점 0건을 보고했다.
- `EXTENSION_E2E_HEADLESS=1`로 `node scripts/extension-smoke.mjs`를 실행했다. Chromium에서 DOM·iframe 수집, IndexedDB 재조회, 6종 내보내기, Blob 회수, JSON·라이브러리 복원, 서비스 워커와 History의 동시 폴백 저장을 확인했다.

## Round 4 대응

2026-12-12 기준. [감사 Round 4](PROJECT_AUDIT.md, 기준 `84d0fb5`) 지적 7건의 대응이다. 버전은 1.0.18 유지.

| 감사 항목 | 적용 내용                                                                                                                                                    | 회귀 검증                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------- |
| ISSUE-001 | `saveSession`에 `skipIfStoredNewer`를 추가하고 replay 저장에 적용했다. 잠금 안에서 저장본이 스냅샷보다 최신이면 쓰기를 건너뛰고 큐만 기존 기준으로 정리한다. | 최신본 보존 단위 테스트 + replay 중 최신 저장본 적재 시 건너뜀 테스트. 일회성 프로브로 파괴 원시 연산 재현 후 수정으로 해소 확인. |
| ISSUE-002 | `queueExitPersistRecord`가 같은 세션의 기존 카운터를(메모리·durable 중 큰 값) 유지한다. 스냅샷 시각이 새로워져도 실패 연속성이 끊기지 않는다.                | 재큐 후 카운터 2 유지 테스트. 기존 freshness 가드 테스트는 그대로 통과.                                                           |
| ISSUE-003 | 테스트의 날짜 생성자를 로컬 시각으로 바꿨다(커밋 `84d0fb5`). 제품 코드 변경 없음.                                                                            | KST·UTC 양쪽 전체 통과 + CI 3축 녹색.                                                                                             |
| ISSUE-004 | 파트 파일명에 `_g<groupId 뒤 8자>`를 붙였다. 가져오기는 JSON 안의 `split.groupId`로 판별하므로 호환 유지.                                                    | 파일명 단언 + 같은 시각·다른 그룹 파일명 상이 테스트.                                                                             |
| ISSUE-005 | hit 스니펫을 `Array.from(...).slice(0, 80)`으로 코드 포인트 단위 절단으로 바꿨다.                                                                            | 경계 이모지 스니펫 테스트.                                                                                                        |
| ISSUE-006 | `listSessionLineagesPage`의 IndexedDB 전체 레코드 조회를 메타데이터 조회로 바꿨다. 대표 표시가 메타데이터 기반임을 확인 후 교체.                             | 전체 스위트 + E2E History 목록·검색 동작으로 확인.                                                                                |
| ISSUE-007 | 파일 합계 100 MiB 상한(`SESSION_LIBRARY_TRANSFER_AGGREGATE_LIMIT_*`)을 두고 초과 시 읽기 전 거부한다. 부분 반영이 생기지 않는다.                             | 초과 묶음 UI 거부 테스트 + README 안내 추가.                                                                                      |
| 프로세스  | `npm run test:timezone`(KST 3종 로컬 실행 스크립트) 추가 + README 명령표에 기재.                                                                             | KST에서 18건 통과 확인.                                                                                                           |
| E2E       | 스모크에 History 검색 필터·deep-link 세그먼트 확인·분할 파트 누락 경고를 추가했다. 분할 대용량 자체는 합성 한도 테스트로 둔다.                               | headless Chromium E2E 통과.                                                                                                       |

### Round 4 검증 결과

- Windows에서 typecheck(TS7), ESLint(경고 0), Prettier, `vitest run` 99파일 756건, `check:version`, `check:depsync` 통과.
- `npm run bench:history-search`: p50 62.85ms, p95 75.19ms, max 85.08ms, 1000ms 예산 통과율 1.0 (A7 이후와 동등).
- `npm run build` 성공. `EXTENSION_E2E_HEADLESS=1 npm run test:e2e:extension` 통과(신규 History 시나리오 포함).
- 실제 사용자 데이터는 사용하지 않았다. 실방송 비교(A6 후반)는 사용자 몫으로 남는다.

## Round 5 대응

2026-12-13 기준. [감사 Round 5](PROJECT_AUDIT.md, 기준 `a20c318`) 지적 6건과 수정 계획의 개선 3건 대응이다. 버전은 1.0.18 유지.

| 감사 항목 | 적용 내용                                                                                                                                                                 | 회귀 검증                                                                                                                         |
| --------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| ISSUE-001 | History가 `txtExportEntryNotesEnabled`를 읽고 설정 변경을 실시간 반영한다. 일반·선택·lineage·분할 내보내기 요청에 모두 전달한다.                                          | `history-app.test.tsx`: 설정값 전달 단언 + 기존 요청 단언 갱신.                                                                   |
| ISSUE-002 | `updateRunningSession` mutator가 저장본이 `running`이 아니고 스냅샷보다 최신이면 저장본을 그대로 돌려준다(쓰기 없음).                                                     | `session-store-round5-regressions.test.ts`: 늦은 autosave 뒤에도 stopped·자막 보존, 더 오래된 stopped는 새 running으로 다시 열림. |
| ISSUE-003 | 가져오기 살균이 날짜를 `toISOString()`으로 정규화한다. 저장소 신구 비교는 `compareIsoTimestamps`(`src/shared/timestamps.ts`)로 실제 시각을 비교한다.                      | 오프셋 표기의 오래된 가져오기는 무시, 최신 가져오기는 UTC로 정규화되어 반영.                                                      |
| ISSUE-004 | 다른 회의를 열면 시간 범위를 비운다. 범위 결과가 0건이면 다운로드하지 않고 안내한다. 성공 문구에 `(시간 범위 적용)`을 붙이고 잘못된 날짜 입력은 무시한다.                 | 0건 범위 내보내기 시 다운로드 미호출 테스트.                                                                                      |
| ISSUE-005 | replay 시작 시 큐에 없는 dead-letter id를 정리하고 skip 경로에서도 해제한다(`retainReplayDeadLetterSessions`). Options는 큐에 남은 id만 표시한다.                         | skip·삭제 후 replay 정리 테스트 + Options 표시 필터 테스트.                                                                       |
| ISSUE-006 | 시작 정리가 세션 잠금 안에서 각 백엔드 사본을 다시 읽고 닫는다. service worker가 정리 시작 시각(`cutoffMs`)을 replay 전에 고정하고, 그 뒤 갱신된 `running`은 닫지 않는다. | 목록 조회 직후 끼어든 autosave 보존, 미래 갱신 기록 보존(요약 0건). 기존 양 백엔드 고유 집계 테스트 유지.                         |
| 개선 7    | 선택 항목 필터를 `Set` 조회로 바꿨다(service worker·lineage 내보내기).                                                                                                    | 기존 선택 내보내기 테스트.                                                                                                        |
| 개선 8    | 종료 큐·고아 복구 스캔이 `chrome.storage.local.getKeys()`로 접두사 키만 읽는다. 미지원 환경은 기존 `get(null)` 후 필터로 내려간다. 고아 발견 보장은 유지한다.             | `getKeys` 경로에서 `get(null)` 미호출·폴백 본문 미조회 테스트.                                                                    |
| 개선 9    | 저장소의 `localeCompare` 시각 비교를 `compareIsoTimestamps`로 통일했다(큐·tombstone·lineage·가져오기·백엔드 조정).                                                        | 전체 스위트 + KST 타임존 스위트.                                                                                                  |

### Round 5 검증 결과

- `npm run verify` 통과: depsync·version·inject·parity·format·lint·typecheck(TS7)·`test:coverage` 100파일 767건·`typecheck:ts6`·audit(취약점 0)·build.
- `npm run test:timezone`(KST) 3파일 18건 통과.
- `EXTENSION_E2E_HEADLESS=1 npm run test:e2e:extension` 통과.
- 한계: 실방송 수집과 실제 브라우저 재시작 중 경합은 단위 테스트의 훅 주입으로만 재현했다. 실제 사용자 데이터는 사용하지 않았다.

## Round 6 대응

2026-12-26 기준. [감사 Round 6](PROJECT_AUDIT.md, 기준 `c92669d`) 지적 6건과 전환 중 저장 공백 대응이다. 1.0.21로 배포 패키지를 만들었다([CHANGELOG](../CHANGELOG.md)).

| 감사 항목    | 적용 내용                                                                                                                                                                                  | 회귀 검증                                                                                                                      |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| ISSUE-001    | 자막 청크 digest가 모든 필드를 포함한다(`v2:` 형식). 이전 digest와는 항상 다르므로 DB migration 없이 다음 저장 때 갱신된다.                                                                | 메모·중요 표시·라벨·발언자만 바꾼 편집과 해제, 본문이 같은 JSON 가져오기를 저장 후 재조회로 확인. 스모크에 새로고침 확인 추가. |
| ISSUE-002    | 이미 저장된 종료 기록은 패널에서 다시 저장하지 않고 저장본을 내보낸다. 중요 표시는 해당 자막만 바꾸는 `HIGHLIGHT_SESSION_ENTRY`를 쓴다. `지금 저장`은 History의 삭제·병합·분할을 유지한다. | 삭제·병합·분할 뒤 TXT 저장·지금 저장·중요 표시, 삭제한 기록의 처리. 스모크에 분할 뒤 패널 TXT 저장 추가.                       |
| ISSUE-003    | 구조화 수집이 이어지는 동안 새 key의 줄은 별도 발언으로 저장한다. reset 뒤 같은 key·본문이 다시 보이면 기존 자막에 연결한다.                                                               | 다른 key의 반복 발언, 같은 key 재전송, reset 뒤 재관측, key 재사용, fallback 전환.                                             |
| ISSUE-004    | JSON은 저장된 자막을 그대로 내보낸다. 다른 형식과 복사는 시작 시각 차이가 12초 이내인 자막에만 이월 중복 정리를 적용한다.                                                                  | JSON 왕복, 먼 반복 보존, 가까운 이월 중복 정리.                                                                                |
| ISSUE-005    | 스냅샷에 순번(`captureRevision`)을 붙이고, 저장본보다 앞선 순번은 저장하지 않는다.                                                                                                         | 분할 저장이 종료 저장보다 늦게 도착하는 순서.                                                                                  |
| ISSUE-006    | `중간 저장 후 새 세션`이 자동 분할의 대기 큐와 이력 승계를 쓴다. 자동 분할이 진행 중이면 안내하고 실행하지 않는다.                                                                         | 전환 전후 모든 줄이 두 기록에 한 번씩 저장, 저장 실패 시 기존 세션 유지.                                                       |
| 전환 중 공백 | 분할 저장 중 페이지를 닫으면 대기 자막도 종료 큐에 넣는다. 전환 중 fallback 확정은 미룬다. autosave 응답은 자기 타이머만 해제한다.                                                         | 각 항목 단위 테스트.                                                                                                           |

**동작이 바뀌는 점**

- History에서 삭제한 기록은 패널의 TXT 저장이나 중요 표시로 되살아나지 않는다. 패널의 `지금 저장`을 눌러야 복원된다.
- `captureRevision`과 `removedEntryIds`는 내부 표식이다. JSON 내보내기와 백업에는 넣지 않는다.

### Round 6 검증 결과

- `npm run verify`의 모든 단계를 나눠 실행해 통과했다: depsync·version·inject·parity·format·lint·typecheck(TS7·TS6)·`test:coverage` 102파일 829건·audit(취약점 0)·build.
- 새 회귀 테스트를 수정 전 소스에서 실행해 감사 지적이 실패로 드러나는 것을 확인했다. 일부는 원래 동작이 유지되는지 보는 테스트라 수정 전에도 통과한다.
- `npm run test:timezone`(KST) 18건, 헤드리스 Chromium 스모크 통과. 스모크는 메모만 수정한 뒤 새로고침, 자막 분할 뒤 패널 TXT 저장을 포함한다.
- 데스크톱 `tests/test_parity_contract.py` 105건과 무작위 차등 검증 통과. 데스크톱은 계약 사본을 갱신하고, 초기화 뒤 같은 줄을 다시 저장하던 문제를 같은 규칙으로 고쳤다(데스크톱 pytest 923건 통과).
- 한계: 실중계 수집, macOS·Linux, service worker 강제 종료 중의 저장 경합은 실행하지 않았다. 이미 사라진 편집과 발언은 복구할 수 없다.
