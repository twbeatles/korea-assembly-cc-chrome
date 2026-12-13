# PROGRESS NOTES

작업 진행 기록. 각 항목은 완료된 측정·결정과 그 근거를 남긴다.

- 배포 절차·릴리스 내역: [DEPLOYMENT](DEPLOYMENT.md)
- 현재 설정값 안내: [README 자주 쓰는 설정](README.md#7-자주-쓰는-설정)
- 데스크톱 parity 계약: [DESKTOP_PARITY](DESKTOP_PARITY.md)
- 감사 대응 이력: [AUDIT_REMEDIATION](AUDIT_REMEDIATION.md)

## 2026-12-13 — 감사 Round 5 대응

- 지적 6건(내보내기 메모 설정, 늦은 autosave, 오프셋 날짜 가져오기, 시간 범위, dead-letter 진단, 시작 정리 경합)과 개선 3건(Set 필터, `getKeys` 접두사 스캔, 시각 비교 통일)을 반영했다.
- 결정: 시작 정리는 `writeMutatedSessionRecord`로 옮기지 않고 백엔드별로 잠금 안에서 닫는다. 폴백 전용 기록을 IDB로 옮기지 않기 위해서다. 새 수집 판별은 heartbeat 대신 정리 시작 시각(`cutoffMs`)을 쓴다.
- 결정: 종료 큐 목록은 인덱스만 믿지 않는다. 고아 발견 보장(2026-09-09)을 유지하려고 전체 조회 대신 접두사 키 조회로 줄였다.
- 검증: `npm run verify` 100파일 767건, KST 18건, 헤드리스 E2E 통과.

## 2026-12-12 — A6 합성 검색 기준선 (실방송 없음)

- 방법: `npm run bench:history-search` (`tests/bench-history-search.test.ts`).
  결정적 PRNG 합성 라이브러리 100세션 × 40자막, 쿼리 100개(흔함·드묾·없음 혼합),
  `searchSessionLineagesPage` 전체 경로(스캔·하이드레이션·요약·hit) 측정.
- 결과 (`bench-results/history-search-baseline.json`, gitignore 대상):
  p50 92.86ms, p95 231.32ms, max 312.88ms, 1000ms 예산 통과율 1.0.
  환경: node v26.12.1, fake-indexeddb(jsdom).
- 해석: 합성 기준선이며 제품 SLA가 아니다. 쿼리당 분포가 넓은 이유는
  일치 수에 따라 하이드레이션량이 달라지기 때문이다(0건 대 100건).
  실방송 비교(A6 후반)는 사용자가 직접 수행하고 결과를 여기에 추가한다.

## 2026-12-12 — A7 적용 후 합성 검색 재측정 (동일 조건)

- 방법: A6과 동일한 `npm run bench:history-search` 1회 재실행.
  사이에 적용된 변경: 메타데이터 스캔(인덱스 메타데이터 + 폴백 메타데이터),
  본문 일치 시에만 25건 청크 하이드레이션, 청크마다 중단·형상 변경 확인.
- 결과: p50 61.76ms, p95 73.73ms, max 77.59ms, 1000ms 예산 통과율 1.0.
  A6 대비 p50 −33%, p95 −68%, max −75%.
  환경: node v26.12.1, fake-indexeddb(jsdom). 동일 머신 1회성 측정이라
  개선폭은 참고치이며 SLA가 아니다.
- 해석: 분포가 좁아진 것은 불일치 세션의 본문 하이드레이션을 건너뛰어
  쿼리별 작업량이 균일해졌기 때문이다. 실측 대상·방법은 A6과 동일하게
  사용자 몫으로 남긴다.

## 2026-12-12 — 감사 Round 4 지적 대응 (기준 `84d0fb5`)

- ISSUE-001: `saveSession`에 `skipIfStoredNewer`를 추가하고 replay 저장에 적용.
  잠금 안 재확인으로 끼어든 최신본의 merge 유실을 막는다(큐 정리는 기존 기준 유지).
  단위 2건 추가. 일회성 프로브로 파괴 원시 연산 재현 후 해소 확인, 프로브는 삭제.
- ISSUE-002: `queueExitPersistRecord`가 같은 세션의 기존 카운터(메모리·durable 중 큰 값)를
  유지. 재큐로 dead-letter가 풀리던 경로 차단. 테스트 1건 추가.
- ISSUE-004: 파트 파일명에 `_g<groupId 뒤 8자>` 추가. 가져오기는 JSON 안 groupId 판별이라
  호환 유지. 테스트 갱신 + 상이성 1건 추가.
- ISSUE-005: hit 스니펫 코드 포인트 절단. 경계 이모지 테스트 1건 추가.
- ISSUE-006: 목록 경로를 메타데이터 조회로 교체(대표 표시는 메타데이터 기반).
- ISSUE-007: 가져오기 합계 100 MiB 상한, 초과 시 읽기 전 거부(원자적). UI 테스트 1건 추가.
- 프로세스: `npm run test:timezone`(KST 3종) 추가, README 명령표에 기재. KST 18건 통과.
- E2E: 스모크에 History 검색 필터·deep-link·분할 파트 누락 경고 추가. headless 통과.
- 검증: typecheck TS7·TS6, eslint 경고 0, prettier, vitest 99파일 756건, check:version,
  check:depsync, bench p50 62.85ms / p95 75.19ms / 통과율 1.0, `npm run build` 성공,
  E2E 통과. 상세는 [AUDIT_REMEDIATION Round 4](AUDIT_REMEDIATION.md#round-4-대응).
