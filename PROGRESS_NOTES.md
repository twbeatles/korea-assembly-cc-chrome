# PROGRESS NOTES

작업 진행 기록. 각 항목은 완료된 측정·결정과 그 근거를 남긴다.

- 배포 절차·릴리스 내역: [DEPLOYMENT](DEPLOYMENT.md)
- 현재 설정값 안내: [README 자주 쓰는 설정](README.md#7-자주-쓰는-설정)
- 데스크톱 parity 계약: [DESKTOP_PARITY](DESKTOP_PARITY.md)
- 감사 대응 이력: [AUDIT_REMEDIATION](AUDIT_REMEDIATION.md)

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
