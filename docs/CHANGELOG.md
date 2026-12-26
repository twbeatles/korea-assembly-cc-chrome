# 변경 이력

버전별 변경과 배포 패키지 기록의 단일 원본이다. 배포 절차는 [배포 가이드](DEPLOYMENT.md)를 본다.

## 1.0.22 (2026-12-26)

- History 메타데이터 편집으로 종료 직전 자막의 복구가 누락되던 문제를 수정했다. 같은 세션의 이전 복구 항목을 정리하더라도 새 종료본은 큐에 남는다.
- 여러 History 화면의 독립적인 자막 편집을 함께 보존한다. 같은 필드나 구조 변경이 충돌하면 최신 기록을 확인하도록 안내한다.
- 전체 JSON 백업에서 대용량 기록을 자동 분할하고, 모든 파트를 선택하면 원래 기록으로 조립한다. 다운로드가 실패한 경우 같은 History 탭에서 해당 파일부터 다시 시작할 수 있다.
- 브라우저 스모크의 확장 등록·fixture·패널 실패 관측을 보강했다. 테스트와 제한은 [감사 대응 이력](audits/AUDIT_REMEDIATION.md#1022-후속-대응)에 기록한다.
- 배포 ZIP `korea-assembly-cc-chrome-1.0.22-cws.zip`, 222,926 bytes, SHA-256 `bca8802fbfefc9757a54bb65a0fe6c0c84af84f91ddbeb04379c394fef62b75e`. [GitHub 릴리스](https://github.com/twbeatles/korea-assembly-cc-chrome/releases/tag/v1.0.22)

## 1.0.21 (2026-12-26)

[감사 Round 6](audits/PROJECT_AUDIT.md) 지적 6건 대응. 세부와 검증은 [Round 6 대응](audits/AUDIT_REMEDIATION.md#round-6-대응)에 있다.

- 자막 메모·중요 표시·라벨·발언자만 바꾼 편집이 저장되지 않던 문제를 고쳤다.
- 수집 종료 후 패널에서 저장·내보내기해도 기록 화면의 삭제·병합·분할이 유지된다. 삭제한 기록은 `지금 저장`으로만 복원된다.
- 앞서 나온 문장이 새 줄로 다시 나오면 별도 발언으로 저장한다.
- JSON은 저장된 자막을 그대로 내보낸다. 다른 형식은 12초 이내의 이월 중복만 정리한다.
- 늦게 도착한 자동 분할 저장이 종료 기록을 덮지 않고, `중간 저장 후 새 세션` 전환에서 자막이 중복·누락되지 않는다.
- 저장소 migration, 권한, 지원 사이트는 바뀌지 않는다.

**배포 패키지** (로컬 생성, 스토어 업로드·심사 제출은 별도)

- `korea-assembly-cc-chrome-1.0.21-cws.zip`, 220,875 bytes, SHA-256 `fb37553533e0ca8982a5bdaf5b07c0f41a6521b7487a3545848266095590c223`
- 검증(Windows, Node 26): `verify`의 모든 단계, 테스트 829건, KST 타임존, 헤드리스 확장 스모크, 데스크톱 pytest 923건·pyright·parity 차등 검증 통과. 실중계 수집은 방송이 없어 확인하지 못했다.

## 1.0.20 (2026-12-22)

- UI/UX 전면 정리, `패널 좁게 보기` 설정 추가, 기록 화면 선택 도구를 항목 선택 시에만 표시, 스토어·README 화면 이미지 교체. 패키지 정보와 검증은 RELEASE_1.0.20, 점검 근거는 UI/UX 계획.
- 수집 시작 직후 미완성 문장이 저장돼 중복되던 문제를 고치고 ZIP을 다시 만들었다(219,736 bytes, SHA-256 `688d0d00…5d84`). 원인은 [DESKTOP_PARITY](reference/DESKTOP_PARITY.md) §5.3.

## 1.0.19 (2026-12-13)

- 1.0.18 제출 이후 소스 수정(감사 Round 3~5, 개선 계획 A1–A8)을 묶은 패치 릴리스. 패키지 정보와 검증은 RELEASE_1.0.19.
- 참고: `--bump patch`로 한 번에 빌드·압축하면 번들이 달라진 dist(28파일)가 만들어진 적이 있어, 버전만 올린 뒤 `npm run build` → `--skip-build --overwrite`로 ZIP을 만들었다.

## 1.0.18 소스 후속 수정 (2026-12-13)

- [감사 Round 5](audits/PROJECT_AUDIT.md) 지적 6건과 개선 3건 대응. 버전은 1.0.18 유지.
- History 내보내기의 행 메모 설정 전달, 늦은 autosave의 종료 기록 되돌림 방지, 오프셋 날짜 가져오기 정규화와 시각 기반 비교, 시간 범위 초기화·0건 안내, 오래된 dead-letter 진단 정리, 잠금·cutoff 기반 시작 정리.
- 검증: `npm run verify`(100파일 767건), `npm run test:timezone`, 헤드리스 E2E 통과. 세부는 [Round 5 대응](audits/AUDIT_REMEDIATION.md#round-5-대응).
- 1.0.18 CWS ZIP을 최신 소스로 재생성했다(215,399 bytes, SHA-256 `b127c4a0…61ea15`). 상세는 RELEASE_1.0.18.

## 1.0.18 소스 후속 수정 (2026-12-12)

- 개선 계획 A1–A8 구현 + [감사 Round 4](audits/PROJECT_AUDIT.md) 지적 7건 대응 묶음. 버전은 1.0.18 유지.
- 종료 큐 리비전 계약(A1), Options 복구 재시도(A2), 검색 hit 이동(A3), 기록 열기 deep-link(A4), 복수 JSON·분할 백업(A5), 합성 검색 기준선(A6), 검색 디바운스·중단·메타데이터 스캔(A7), 안내 정리(A8).
- 감사 대응: replay 저장의 신구 재확인(merge 유실 방지), 재큐 시 실패 카운터 유지, 파트 파일명 groupId, 가져오기 합계 100 MiB 상한, 목록 메타데이터 조회, hit 스니펫 코드포인트 절단, KST 타임존 로컬 스크립트(`npm run test:timezone`), History 검색·deep-link·분할 누락 E2E.
- 검증: `npm run typecheck`(TS7 + TS6), `eslint`(경고 0), `prettier --check`, `vitest run` 99파일 756건, `check:version`, `check:depsync`, `bench:history-search`(p50 62.85ms / p95 75.19ms / 통과율 1.0), `npm run build`, E2E(`test:e2e:extension`, headless Chromium) 통과. 결과는 PROGRESS_NOTES.

## 1.0.18 소스 후속 수정 (2026-12-10)

- 수집 중인 회의 삭제 보호, 비정상 종료 후 남은 기록 정리, 사용자 지정 분할 상한을 반영했습니다.
- 첫 자동 저장의 IndexedDB 트랜잭션, 전체 삭제 중 생긴 기록 보호, 타임아웃 뒤 도착한 Blob URL 회수를 보강했습니다. 검증 범위와 남은 운영 점검은 [Round 3 대응 기록](audits/AUDIT_REMEDIATION.md#round-3-대응)에 있습니다.

## 1.0.18 (2026-12-02)

**다중 탭 수집·삭제 무결성 및 내보내기 안정성 수정**

- 다중 탭 수집 시 먼저 시작한 탭의 삭제 가드가 무력화되던 문제를 수정했습니다. 소유권 스냅샷이 세션별 heartbeat를 함께 유지하고, history 삭제 가드·표시는 전체 live 세션 집합 기준으로 판정합니다.
- 삭제된 기록이 수집 중 autosave로 되살아나던 문제를 수정했습니다. 백엔드에 기록이 없고 tombstone만 남은 세션의 `updateRunningSession`은 거부되며, 명시적 복원(`saveSession`/import/replay)은 허용됩니다.
- 전체 삭제는 시작 시점 id 집합으로 범위를 고정하고 범위 전체에 tombstone을 남긴 뒤 잔여·신규 running을 사후 검증합니다.
- Offscreen Blob 요청과 SW 왕복에 15초 타임아웃을 적용했습니다. 타임아웃 시 기존 data URL 폴백 규칙(≤2MB)을 따릅니다.
- 파일명에 제어문자·末尾 마침표/공백이 들어가면 제거합니다 (Windows 다운로드 거부 방지).
- 종료 큐 replay가 3회 연속 실패한 항목은 dead-letter로 고정하고 재시도를 중단합니다. 항목은 보존되며 옵션 화면의 수집 진단에서 확인할 수 있습니다.
- 페이지 패널 알림 영역이 수집 문구와 noise filter 문구로 번갈아 깜빡이던 문제를 완화했습니다. 폴링 수집 중에는 수집 문구를 고정하고, 알림 영역은 한 줄 말줄임으로 높이를 고정했습니다.
- 당시 감사 본문은 `git show 8ea3245:PROJECT_AUDIT.md`로 확인할 수 있습니다. 패키지 정보는 1.0.18 릴리스 문서에 있습니다.

## 1.0.17 (2026-11-05)

**저장·복구·설정 안정성 수정**

- IndexedDB/폴백 사이의 최신 기록·사용자 편집 병합, 폴백 공용 인덱스 직렬화·재구성, 삭제 실패 전달을 보강했습니다.
- 수집 종료 시 대기 자막을 보존하고, 최종 저장 실패 시 durable 종료 큐 적재를 시도합니다.
- 전체 백업 중 누락 기록을 성공으로 처리하지 않으며, 25 MiB 제한과 전체 세그먼트 개별 백업 방법을 안내합니다.
- 여러 실행 환경의 설정 쓰기를 잠금으로 직렬화하고, Options는 수정한 필드만 저장합니다. 저장 실패 시 메모리 설정이 먼저 바뀌지 않습니다.
- 구버전 설정 alias와 사용자 지정 분할 임계값이 로드 시 기본값에 가려지는 문제를 수정했습니다.
- SW 중단·재시작 및 빠른 다운로드 완료 시 Offscreen Blob URL 정리를 보강했습니다.
- 전체 테스트·실제 확장 스모크와 OS별 CI 회귀 설정을 보강했습니다. 로컬 검증은 Windows이며 실제 방송 장시간 운전·macOS/Linux 실행을 완료했다고 주장하지 않습니다.
- 수정 전 근거와 검증 범위: [AUDIT_REMEDIATION.md](audits/AUDIT_REMEDIATION.md), PROJECT_AUDIT_ROUND2.md. 패키지 정보: RELEASE_1.0.17.md.

## 1.0.16 (2026-10-22)

**데스크톱 앱과 수집 알고리즘 정합**

- 형제 저장소 `korea-assembly-cc` 와 `parity/` 공유 계약·테스트 벡터로 수집 의미론을 함께 유지 (`docs/reference/DESKTOP_PARITY.md`, `npm run check:parity`)
- entry 병합 규칙 통일: 화자 경계는 알려진 화자색(primary/secondary)일 때만, structured 자막 뒤 container fallback 은 새 항목으로 분리, fallback 경로 merge gap 은 5초 × 0.4
- keepalive 는 현재 화면 텍스트가 마지막 자막으로 끝날 때만 종료 시각을 연장하고, 연장되지 않으면 자동 저장을 예약하지 않음
- 2026-10-22 사이트 실측 반영: 셀렉터·화자색·미확정 색 계약 변경 없음, 일반 자막 행은 고정 키가 없어 안정 관측 fallback 경로로 저장됨

## 1.0.15 (2026-10-05)

**UI 간소화 · 세션 쓰기 버그 수정**

- 페이지 패널 폭 축소(400px), 자막 목록 내부 스크롤로 조작 버튼 상시 노출, 보조 동작은 `더보기`로 이동, 발언자 토글은 목록 위 한 줄
- 수집 제어 라벨을 `수집 시작` / `수집 종료`로 통일 (패널·popup·안내 문구·스모크)
- popup·사이드 패널·history 상세 레이아웃 간소화 (메모/분류와 시간 범위 내보내기는 접이식)
- 버그 수정: `navigator.locks.request` 를 분리 호출해 브라우저에서 `Illegal invocation` 으로 세션 쓰기가 실패하던 문제

## 1.0.14 (2026-08-20)

**수집·설정 UX 정리**

- 페이지 패널에서 상태에 맞는 `수집 시작` 또는 `수집 종료`를 직접 제어
- 패널 내보내기는 `TXT 저장`을 기본 행동으로 두고, SRT/VTT/JSON/MD/CSV는 접을 수 있는 선택 영역으로 정리
- 팝업의 지속 연결 상태와 일회성 성공·정보·오류 피드백을 분리
- 옵션 화면에서 저장되지 않은 변경, 저장 중, 저장 완료 상태를 표시하고 저장 가능 조건을 명확화

## 1.0.13 후속 (2026-08-18 · 6차·비기능 감사 구현)

기능 6차 + 비기능 2차 권고 반영 (스토어 버전 번호 `1.0.13` 유지):

- persist 인덱스 직렬화·고아 복구, 롤오버 안전 상한 2048, persist 8 MiB / id 128자, `unlimitedStorage`
- URL 전환 후 stale auto-start 가드, lineage note 보존, search metadata-first
- light DOM 자막 미러·host command 는 `data-assembly-e2e` 일 때만
- 패널 파괴 확인 accessible dialog, SW `sender.id` 필수
- CI coverage 임계 · TS6 typecheck · prod audit
- `docs/testing/A11Y_CHECKLIST.md`, 개인정보 권한 표·`SECURITY.md` §5 정합

## 1.0.13 후속 (2026-08-12 · 감사 반영, 버전 번호)

기능·비기능 감사 후속 (코드 + 문서, store 버전 번호 `1.0.13`):

- 롤오버 큐 128·진단 `segmentRollover`, exit-persist index, SW persist 스키마 검증
- normalize id/qualityStats, pendingPreviews 회귀 테스트
- closed-shadow 호환 확장 smoke, History accessible confirm, 탭 hidden 폴링 백오프
- CI workflow, `SECURITY.md`, 감사 문서 5차·비기능 축
- `sharp` devDependency 이동

## 1.0.13 (2026-08-10)

**발언자 · 내보내기**

- 패널 「발언자 보기」 / 「내보내기·복사」 토글 (기본 꺼짐, 설정과 동기화)
- 내보내기·복사에 발언자 포함 옵션: TXT·SRT·VTT·복사 접두 `[발언자 A]`, MD/CSV는 옵션 on 시 발언자 열
- 옵션 off 시 MD/CSV에서 발언자 열 생략 (기본은 본문만)
- JSON 단일 세션 export는 복원용 발언자 메타 유지
- 한 `.smi_word` 안 서로 다른 색 span 화자 분할, 화자 전환 시 `speakerChanged`
- 발언자 accent 색 CSS 화이트리스트

**환경 설정 UI**

- 탭 환경설정 IA 재구성: 수집 → 화면·발언자 → 복사·파일 이름 → 내보내기 → 고급 → 프리셋
- 문구 단축·섹션 lead, sticky 저장 바, 카드 밀도 조정
- 탭 라벨 「설정」 / 「수집 진단」

**문서 · 검증**

- 사이트 호환성 검토와 구현 점검 반영
- `npm run verify` 게이트 유지

## 1.0.12 (2026-07-28)

**안정성·품질**

- CSV 내보내기 UTF-8 BOM + CRLF (Excel 한글 호환)
- messaging permanent invalidation 과 transient 실패 재시도 분리
- 세션 write 큐 / segment rollover 큐 상한·진단 보강
- History 시간 범위 export, page Blob 다운로드 revoke 타이밍 보강
- 다중 탭 soft ownership 안내, capture ownership heartbeat
- subtitle row unconfirmed 샘플링·pipeline speaker/fallback merge 경계 보강

**구조 (동작 호환)**

- content `orchestrator/` 폴더 분리 (helpers + runtime-core, 공개 facade 유지)
- `subtitle-pipeline/` 타입·history·extract·commit·lifecycle 분리
- `session-store/public-api/` mutations·queries·deletions·import-export·startup 분리
- History `SessionDetailPanel` presentational 분리
- 공개 import 경로(`session-store`, `subtitle-pipeline`, `orchestrator` facade) 유지

**검증 게이트**

- `npm run verify` (depsync · version · inject 생성/검사 · coverage 보정 · parity · format · lint · typecheck · coverage 테스트 · TS6 · audit · build)
