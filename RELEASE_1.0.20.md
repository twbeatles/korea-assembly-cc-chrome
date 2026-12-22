# Release 1.0.20

생성일: 2026-12-22 (Asia/Seoul). Chrome Web Store 제출용 로컬 패키지이며 스토어 업로드·심사 제출은 하지 않았다.

## 패키지

- 파일: `korea-assembly-cc-chrome-1.0.20-cws.zip` (프로젝트 루트)
- 크기: **219,736 bytes**
- 내부 파일: **35개**, `manifest.json`이 ZIP 최상위에 위치. 1.0.19보다 2개 늘었는데, 여러 화면이 함께 쓰는 확인 창과 스크롤 모듈이 별도 청크로 나뉜 것이다.
- SHA-256: `688d0d00cf370b53faff0c22c3d4ade1587996d8cc6c6d560979d9357ffa5d84`
- 같은 날 중복 저장 수정을 넣어 다시 만들었다. 이전 패키지(219,352 bytes, SHA-256 `2aa93051…f4cc`)는 쓰지 않는다.
- 버전: package / manifest / lockfile 최상위·root package / dist manifest 모두 **1.0.20**
- 권한과 지원 사이트는 1.0.19와 같다.
- ZIP은 `.gitignore` 정책에 따라 Git에 포함하지 않는다.

검증한 항목: ZIP CRC, 중복·절대·상위 디렉터리 경로 없음, 내부 경로 `/` 사용, source map 없음, ZIP 파일 집합과 각 파일 내용이 production `dist/`와 일치. 다시 빌드·압축하면 해시가 달라질 수 있으므로 새 생성물의 해시를 다시 기록한다.

## 1.0.19 대비 변경

- 우측 패널: 최신 자막 따라가기가 저절로 풀리지 않는다. 종료 후 경과 시간이 멈춘다. 패널에서 누른 키가 중계 페이지로 전달되지 않는다. 낮은 창 배치를 보완했다.
- `패널 좁게 보기` 설정(기본 꺼짐): 패널 폭을 400px에서 320px로 줄인다. 패널 `더보기`와 환경 설정에서 바꾼다.
- 브라우저 사이드 패널: 자막 목록만 스크롤되어 버튼이 화면 밖으로 밀리지 않는다. 수집 시작·종료와 TXT 저장을 추가했다.
- 기록 화면: 용어와 버튼 강조, 다크 모드 글자색을 정리했다. 복사·병합·분할·삭제 버튼은 항목을 선택했을 때만 나온다.
- 환경 설정: 저장 결과와 오류를 하단 저장 막대에 표시한다. `기본값으로 되돌리기`는 확인을 거친다.
- 수집을 끝낸 상태 표시를 `잠시 멈춤`에서 `종료됨`으로 바꿨다.
- 자막 수집: 수집을 시작한 직후 인식 중이던 문장이 먼저 저장돼 같은 문장이 겹치거나 앞부분이 잘리던 문제를 고쳤다. 첫 문장이 확정될 때까지는 저장 건수가 0일 수 있다.
- 저장 형식과 기존 기록은 바뀌지 않는다. 새 설정이 없는 기존 사용자는 이전과 같은 폭으로 본다.

점검 근거와 항목별 내용은 [UI_UX_IMPROVEMENT_PLAN.md](UI_UX_IMPROVEMENT_PLAN.md)에 있다.

## 스토어 이미지

`store_assets/`의 `promo_panel.png`, `promo_history.png`, `promo_options.png`(1280×800)와 `promo_tile.png`(440×280)를 새 화면으로 만들었다. 폴더는 Git에 포함하지 않으며, 스토어 등록정보에는 직접 올려야 한다.

## 검증 결과

- Node **26.12.1**, Windows. `npm run verify`의 각 단계를 나눠 실행해 모두 통과: **101 test files / 790 tests passed**, coverage statements 81.86%, branches 73.58%, functions 83.05%, lines 82.00%, TS7·TS6 typecheck, eslint, prettier, parity, audit **0 vulnerabilities**, build.
- `npm run test:timezone`: 18건 통과.
- headless 확장 스모크(`scripts/extension-smoke.mjs`, `tests/e2e-smoke.mjs`): 통과.
- 실중계 확인: 2026-12-22 10:33과 10:35, 개의 중인 특별위 플레이어에서 headless Chromium으로 각각 약 35초, 20초 수집했다. 자동 시작, AI 자막 레이어, 자막 누적, 자동 저장, 종료 저장, 기록 화면 표시가 정상이었다. 긴 회의명에서 `접기` 버튼이 두 줄로 꺾이는 문제를 여기서 찾아 고쳤다.
- 두 번째 수집의 첫 두 줄에서 띄어쓰기만 보정된 앞부분이 겹쳐 저장됐다. 원인을 찾아 고친 뒤 같은 회의에 10회 접속해 재발하지 않는 것을 확인했다. 원인과 규칙은 [DESKTOP_PARITY.md](DESKTOP_PARITY.md) §5.3에 있다.
- 장시간 수집, 본회의 일반 자막, 실제로 도킹한 사이드 패널, 스크린 리더는 확인하지 않았다.
