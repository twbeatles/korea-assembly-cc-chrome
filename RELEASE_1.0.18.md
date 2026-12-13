# Release 1.0.18

생성일: 2026-12-02 (Asia/Seoul), 재생성: 2026-12-13 (감사 Round 3–5 후속 수정 반영). Chrome Web Store 제출용 로컬 패키지이며 스토어 업로드·심사 제출은 하지 않았다. 이후 1.0.18이 스토어에 제출되었고, 같은 버전은 다시 올릴 수 없어 이후 수정은 [1.0.19](RELEASE_1.0.19.md)로 배포한다. 이 문서의 재생성 ZIP 해시는 실제 제출본과 다를 수 있다.

## 패키지

- 파일: `korea-assembly-cc-chrome-1.0.18-cws.zip` (프로젝트 루트)
- 크기: **215,399 bytes**
- 내부 파일: **33개**, `manifest.json`이 ZIP 최상위에 위치
- SHA-256: `b127c4a037606cb4d8e2f78f7f3f1b7cd387880792ecaca276000acb9561ea15`
- 소스 커밋: 이 문서를 갱신한 커밋(`fix: 감사 Round 5 …` 다음 커밋). 2026-12-02 생성물(SHA-256 `722b08af…c9a7ee`, 209,693 bytes)은 대체되었다.
- 버전: package / manifest / lockfile 최상위·root package / dist manifest 모두 **1.0.18**
- ZIP은 기존 `.gitignore` 정책에 따라 Git에 포함하지 않는다. 소스·문서·버전 변경은 커밋한다.

검증한 항목: ZIP CRC, 중복·절대·상위 디렉터리 경로 없음, 내부 경로 `/` 사용, source map 없음, manifest의 background/content/페이지/icon/공개 리소스 파일 존재, ZIP 파일 집합과 각 파일 내용이 production `dist/`와 일치.

위 해시는 이번 생성물에 대한 값이다. 다시 빌드·압축하면 ZIP 시간 정보 등으로 해시가 달라질 수 있으므로 새 생성물의 해시를 다시 기록한다. 재생성 절차는 [DEPLOYMENT.md §5](DEPLOYMENT.md#5-내부-공유용-배포)를 따른다.

## 포함된 수정

- 다중 탭 수집 시 먼저 시작한 탭의 삭제 가드가 무력화되던 문제 수정 (소유권 세션별 heartbeat 맵, history 집합 판정).
- 삭제된 기록이 수집 중 autosave로 되살아나던 문제 수정 (`updateRunningSession` tombstone 거부, 명시적 복원은 허용).
- 전체 삭제 범위 고정 + 범위 tombstone + 사후 검증.
- Offscreen Blob 요청·SW 왕복 15초 타임아웃, 기존 data URL 폴백 규칙 유지.
- 파일명 제어문자·末尾 마침표/공백 제거.
- 종료 큐 replay 3회 연속 실패 시 dead-letter 고정 (항목 보존, 옵션 진단 노출).
- 페이지 패널 알림 영역 깜빡임 완화 (폴링 수집 중 문구 고정, 한 줄 말줄임 고정 높이).

### 2026-12-13 재생성에 추가로 포함된 수정

- Round 3: 수집 중 회의 삭제 보호, 비정상 종료 기록 정리, 사용자 지정 분할 상한, 전체 삭제 중 생긴 기록 보호, 타임아웃 뒤 Blob URL 회수.
- 개선 계획 A1–A8 + Round 4: 종료 큐 리비전 계약, Options 복구 재시도, 검색 hit 이동·deep-link, 복수 JSON·분할 백업, replay 신구 재확인, 재큐 시 실패 카운터 유지, 가져오기 합계 100 MiB 상한.
- Round 5: History 내보내기의 행 메모 설정 전달, 늦은 autosave의 종료 기록 되돌림 방지, 오프셋 날짜 가져오기 정규화·시각 기반 비교, 시간 범위 초기화·0건 안내, 오래된 dead-letter 진단 정리, 잠금·cutoff 기반 시작 정리, 종료 큐 `getKeys` 접두사 스캔.

당시 감사 본문은 `git show 8ea3245:PROJECT_AUDIT.md`로 확인할 수 있습니다. 후속 변경은 [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md)의 Round 3·4·5 대응에 있습니다.

## 검증 결과

### 2026-12-13 재생성

- Node **26.12.1**, Windows. `npm run verify` 통과: **100 test files / 767 tests passed**, coverage statements 81.42%, branches 72.73%, functions 83.05%, lines 81.54%, TS7·TS6 typecheck, eslint, prettier, audit **0 vulnerabilities**, build.
- `npm run test:timezone`(KST) 18건 통과. headless `test:e2e:extension` 통과(History 검색·deep-link·분할 경고, SW/History 동시 폴백, Offscreen 재시작 포함).
- ZIP 검사: CRC 정상, 33개 파일·`manifest.json` 최상위·manifest 1.0.18, 중복·절대·상위 경로와 source map 없음, 파일 집합·바이트가 `dist/`와 일치.

### 2026-12-02 최초 생성

- Node **26.14.0**, Windows, 임시 Chromium 프로필·synthetic 방송 DOM fixture 사용.
- `npx vitest run`: **97 test files / 705 tests passed**.
- `test:coverage`: statements 80.58%, branches 72.07%, functions 82.32%, lines 80.7%.
- `typecheck` (TS7) · `typecheck:ts6` · `eslint` · `prettier --check`: **통과**.
- production dependency audit (`npm audit --omit=dev --audit-level=high`): **0 vulnerabilities**.
- 최신 1.0.18 production build로 headless `node scripts/extension-smoke.mjs`: **통과** (DOM+iframe 수집, IndexedDB 재조회, 6종 export, 재시작, JSON/library 복원, SW/History 동시 폴백).
- 실제 사용자 데이터는 사용하지 않았다. 실제 생중계 장시간 운전·macOS/Linux·OS 강제 종료는 이번 실행 범위에 포함하지 않았다.

## 문서 갱신

README의 현재 버전·변경 요약, DEPLOYMENT의 기준 버전·릴리스 노트, CLAUDE의 현재 운영 기준·동작 규칙·상태 전이(§8.1)를 갱신했다. 기존 감사 보고서의 당시 버전은 역사적 증거로 유지했다.
