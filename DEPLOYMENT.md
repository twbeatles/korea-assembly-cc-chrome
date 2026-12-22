# 배포 가이드

이 문서는 `korea-assembly-cc-chrome` 확장프로그램을 빌드한 뒤 실제 Chrome 확장프로그램으로 배포하는 절차를 정리합니다.

## 1. 배포 대상

- 개발용 로컬 설치: `chrome://extensions` 에서 `dist/` 로드
- 내부 공유용 패키지: `dist/` 내용을 zip 으로 압축
- Chrome Web Store 배포: `dist/` 내용을 업로드

중요:

- 항상 루트가 아니라 `dist/` 결과물을 배포합니다.
- zip 파일 안에서 `manifest.json` 이 최상위에 있어야 합니다.
- `dist/` 폴더 자체를 한 단계 더 감싸서 압축하면 안 됩니다.

## 2. 사전 준비

### 2.1 필수 환경

- Node.js 26 (`package.json` engines·`.nvmrc`·CI·Vitest 5 coverage 기준과 동일)
- npm
- Chrome 최신 버전

### 2.2 버전 관리

배포 전에는 아래 파일의 버전을 같이 올립니다.

- `package.json`
- `manifest.json`
- `package-lock.json`의 최상위 및 `packages[""].version`

현재 구조는 자동 버전 동기화가 없으므로 한 파일만 바꾸면 안 됩니다.

현재 스토어 제출 준비 기준 버전은 `1.0.20`입니다(1.0.18은 제출 완료). 업로드·심사 제출은 별도 작업이며, 패키지 생성만으로 스토어 배포가 완료되지는 않습니다.

## 3. 배포 전 검증

루트에서 아래 명령을 실행합니다.

```bash
npm ci                  # ?? ???? lockfile ?? ??; ?? ???? ??? ?? ??
npm run verify          # depsync/version ? inject ? calibration/parity ? format/lint ? TS7/coverage/TS6 ? prod audit ? build
# 또는 단계별:
npm run check:depsync   # node_modules ↔ package-lock 일치 (어긋나면 npm ci)
npm run build:inject    # public/injected-observer.js 생성 (gitignore · CI 필수)
npm run check:version
npm run check:injected
npm run check:coverage-calibration
npm run check:parity    # 형제 저장소 없으면 건너뜀
npm run format
npm run lint
npm run typecheck
npm run test:coverage
npm run typecheck:ts6
npm audit --omit=dev --audit-level=high
npm run build
npm run verify:e2e
```

설명:

- `npm install` 의 `prepare` 가 husky pre-commit 훅을 설치하며, 커밋 시 `lint-staged` 가 스테이징 파일에 prettier 를 적용한다.
- `public/injected-observer.js` 는 git 추적하지 않는다. 클린 클론·CI 에서는 `build:inject` 또는 `verify` 가 생성한다.
- `npm run build` 는 먼저 `scripts/build-injected.mjs` 로 `public/injected-observer.js` 를 재생성한 뒤 Vite 빌드를 수행합니다.
- `npm run typecheck` 는 TypeScript **7** 네이티브 CLI로 `tsconfig.json` / `tsconfig.node.json` 을 `--noEmit` 검사합니다 (`scripts/run-tsc.mjs`). ESLint용 `typescript@6` 과 dual-track 입니다. 비교가 필요하면 `npm run typecheck:ts6` 을 사용합니다.
- TypeScript 버전 전환은 **개발/CI typecheck 툴체인** 변경이며, 확장 런타임 emit은 Vite/esbuild 경로를 유지합니다.
- `npm run verify:e2e`는 `test:e2e:extension`과 같은 전체 확장 스모크를 실행합니다. DOM/iframe 수집, 저장·재조회, 6종 출력, JSON 복원, SW/History 동시 폴백, SW 중단 뒤 Blob 해제, 확장 페이지 렌더링을 검증합니다.
- `npm run test:e2e:extension` 는 build 후 **의사중계 fixture + in-page 패널** smoke 를 실행합니다. production 패널은 closed Shadow DOM 이며, 스모크는 host 에 `data-assembly-e2e="1"` 을 켠 뒤 light DOM 미러와 `assembly-subtitle-panel-command` 를 사용합니다 (`SECURITY.md` §5).
- 최종 배포 산출물은 `dist/` 에 생성됩니다.
- 전체 release gate 는 `npm run verify` 로 실행할 수 있습니다.
- GitHub Actions (`.github/workflows/ci.yml`)가 푸시/PR 시 depsync 검사 → inject 생성 → version/injected 검사 → parity → format → lint → typecheck(TS7·TS6) → coverage → prod `npm audit` → build 를 실행합니다.

추가 확인 권장:

- 국회 의사중계 페이지에서 실제 자막 추출
- `main` / `main/` 홈에서 페이지 오른쪽 패널이 자동으로 뜨는지 확인
- 홈(`main`/`main/`)에서는 패널이 바로 보이고, 플레이어 페이지로 들어가면 자동 수집이 시작되는지 확인
- `main/player*` 플레이어 페이지에서는 패널이 계속 보이고 실제 자막 수집이 시작되는지 확인
- 플레이어 페이지 진입 직후 AI 자막 레이어가 자동으로 열리는지 확인
- 패널 첫 화면에서 `수집된 자막` 목록이 가장 큰 주 영역으로 먼저 보이는지 확인
- `수집된 자막` 목록에서 같은 `.smi_word`가 보정될 때 카드가 재생성되지 않고 제자리 갱신되는지 확인
- 본회의(`xcode=10` 또는 `xcgcd=DCM000010...`) 페이지에서는 container fallback 내부 raw가 commit/diff 용으로 전체 보존되고, 화면 preview 는 `400자/3줄` tail 로 짧게 표시되는지 확인
- fallback-only 자막은 같은 normalized raw가 2회 이상 또는 400ms 이상 안정적으로 관측된 뒤 `sourceCaptureMode: "fallback"` entry 로 commit 되고, 그 전에는 저장/export 대상이 아닌지 확인
- structured row snapshot 안에 stable/unstable row가 함께 있을 때 stable row만 `수집된 자막` 목록과 저장/export 대상에 반영되고 unstable row는 preview-only로 남는지 확인
- `로딩중..`, `로딩 중...`, `Loading...` 같은 placeholder 문구가 저장/export/누적 목록에 들어가지 않는지 확인
- 동일한 carry-over 문장이 반복 노출되더라도 export 결과에서 한 번만 남는지 확인
- 패널의 `저장 / 내보내기` 버튼에서 `텍스트(TXT) / 자막(SRT) / 웹자막(VTT) / 기록(JSON) / 회의록(MD) / 표(CSV)` 저장 확인
- history의 `TXT/SRT/VTT/JSON/MD/CSV` 저장, 선택 export, 중요 표시만 export, 시간 범위 export 확인
- observer 가 먼저 처리한 row 를 polling/top-frame fallback 이 다시 봐도 중복 entry 가 생기지 않는지 확인
- 수집 중 새로고침/페이지 이동 시 브라우저 경고가 뜨는지 확인
- 탭 숨김 또는 페이지 이탈 직전 마지막 running/stopped 스냅샷이 저장되는지 확인
- 패널 / popup의 수동 저장과 export 가 현재 화면 렌더 window와 무관한 세션 전체 committed `entries` 를 기준으로 동작하고, 안정 관측 전 preview-only `실시간 내용`은 저장 대상으로 승격하지 않는지 확인
- service worker 재기동 또는 nonce mismatch 뒤에도 iframe forwarding 수집이 새로고침 없이 다시 수렴하는지 확인
- popup 에서 `페이지 패널 열기`, `저장된 기록`, `환경 설정`, `수집 진단` 이동 확인
- popup `지금 저장` 버튼이 persistable content가 없으면 비활성화되고, 빈 저장 요청 시 `저장할 자막이 아직 없습니다.` 피드백이 보이는지 확인
- history 검색 / 최근 N줄 복사 / 전체 내용 복사 / 찾은 내용 복사 확인
- 페이지 패널의 `최근 N줄 복사`가 현재 화면 row가 아니라 누적 세션 기준으로 history와 같은 결과를 주는지 확인
- 패널 notice 가 기본 idle 상태에서는 숨고, 수동 클릭 안내 / 자동 조정 / reset 복구 / 오류·액션 feedback 은 실제 텍스트로 보이는지 확인
- preview-only 또는 notice-only 상태에서도 패널 `화면 비우기`는 활성화되고 저장/복사/export 는 계속 비활성화되는지 확인
- history 즐겨찾기 토글 / 즐겨찾기만 보기 / 세션 메모 저장 확인
- 수집 중이거나 stale selection 상태의 history detail 에서 즐겨찾기/메모를 저장해도 최신 subtitle count / status / entries 가 되돌아가지 않는지 확인
- history entry 체크박스 기반 `선택한 항목 복사`, `선택 TXT/SRT/VTT/JSON/MD/CSV` export 확인
- history 목록이 lineage summary 기준으로 표시되고, 즐겨찾기/핀/메모/삭제/export 작업이 lineage 전체 segment 에 적용되는지 확인
- lineage export 예상 용량이 `8 MiB` 를 넘는 경우 `segment-001` suffix 기반 분할 저장 액션이 보이는지 확인
- history `전체 JSON 백업` 과 `JSON 가져오기`(단일 세션 / bundle) 확인
- history `전체 JSON 백업` 이 service worker `DOWNLOAD_REQUEST` 대형 본문 전달 없이 page Blob URL 다운로드로 시작되는지 확인
- history `JSON 가져오기`에서 incoming `running` 레코드가 `saved`로 정규화되어 stale `수집 중` 배지가 남지 않는지 확인
- history `전체 JSON 백업` / `JSON 가져오기` 중 현재 단계, 진행량, 취소 버튼이 노출되고 중복 JSON 작업만 잠기는지 확인
- `JSON 가져오기` 취소 시 이미 저장된 일부 레코드는 유지되고 부분 완료 요약 메시지가 표시되는지 확인
- `JSON 가져오기`를 파일 읽기 단계에서 바로 취소하면 0건 요약 대신 즉시 취소 메시지가 보이고, 일부 write 이후 취소일 때만 부분 완료 요약이 보이는지 확인
- options 페이지에서 자동 저장, 자동 스크롤, noise filter, 중복 차단 최소 길이, 저장 파일 이름 규칙 검증 확인
- options 숫자 필드가 정수만 허용하고 소수 입력에는 inline 오류를 표시하며 저장을 막는지 확인
- options segment preset(`stability` / `balanced` / `capacity` / `custom`)이 threshold 값을 반영하고, 숫자 필드를 직접 수정하면 `custom`으로 전환되는지 확인
- export filename 생성 시 금지 문자가 여러 개 있어도 모두 제거되는지 확인
- options noise filter 설명이 한글/영문 중심 판정과 foreign text 보존 시 filter off 필요성을 안내하는지 확인
- stopped 세션 저장 실패 뒤 다시 자동 수집이 시작되거나 `화면 비우기`를 눌렀을 때 저장 재시도 후 폐기 확인으로 이어지는지 확인
- popup / 패널의 `수집 진단` 버튼이 options 페이지의 `수집 진단` 탭으로 연결되고, 그 탭에서 수집 방식, observer, selector, frame path 진단이 현재 상태와 맞는지 확인

## 4. 로컬 설치

### 4.1 Unpacked Extension 로드

1. `npm run build`
2. Chrome 에서 `chrome://extensions` 열기
3. 우측 상단 `개발자 모드` 켜기
4. `압축해제된 확장 프로그램을 로드합니다` 선택
5. 저장소 루트가 아니라 `dist/` 폴더 선택

### 4.2 로드 후 점검

아래를 확인합니다.

1. 확장 popup 이 열리는지
2. 국회 `main` / `main/` 홈과 `main/player*` 플레이어 페이지에서 패널이 자동으로 나타나는지
3. 기존에 열려 있던 국회 탭에서 popup 연결 오류 없이 재주입 또는 새로고침 안내로 복구되는지
4. 확장 아이콘의 popup 에서 현재 상태가 보이는지

## 5. 내부 공유용 배포

사내 배포나 수동 전달용으로 zip 패키지를 만들 때는 `dist/` 내부 파일들만 압축합니다.

예시:

```text
good.zip
  manifest.json
  popup.html
  options.html
  history.html
  assets/
  icons/

bad.zip
  dist/
    manifest.json
    ...
```

Python 3 표준 라이브러리를 쓰는 예시(저장소 루트에서 실행):

```bash
python -c "import json,pathlib,zipfile;p=pathlib.Path('dist');v=json.loads((p/'manifest.json').read_text(encoding='utf-8'))['version'];z=zipfile.ZipFile('korea-assembly-cc-chrome-'+v+'-cws.zip','x',zipfile.ZIP_DEFLATED);[z.write(f,f.relative_to(p).as_posix()) for f in sorted(p.rglob('*')) if f.is_file()];z.close()"
```

`manifest.json`을 ZIP 최상위에 넣고 내부 경로를 `/`로 통일합니다. 기존 파일을 덮어쓰지 않는 `x` 모드이므로 같은 버전 ZIP이 있으면 내용을 먼저 확인하세요. 버전 변경 후 반드시 새 build로 생성하고, CRC·manifest 버전·ZIP 내부 파일과 `dist/` 바이트 일치를 확인합니다. SHA-256은 PowerShell `Get-FileHash -Algorithm SHA256 <zip 경로>`로 확인할 수 있습니다. ZIP은 `.gitignore` 대상이며 소스 커밋에 넣지 않습니다.

간편 스크립트(루트에서 실행, 위 수동 절차와 동일하게 빌드→압축→검증):

```bash
npm run package:zip                                     # 현재 버전으로 빌드 + zip 생성
node scripts/package-release.mjs --skip-build           # dist 그대로 zip만 생성
node scripts/package-release.mjs --bump patch           # 1.0.17 → 1.0.18 로 올린 뒤 빌드 + zip
node scripts/package-release.mjs --version 1.1.0 --overwrite  # 지정 버전으로 올리고 기존 zip 덮어쓰기
```

(npm v11 은 `npm run … -- <플래그>` 형태의 임의 플래그 전달을 거부하므로, 플래그가 필요하면 `node scripts/…` 로 직접 실행한다.)

`--bump`/`--version` 은 `package.json`·`manifest.json`·`package-lock.json` 루트 버전을 함께 올리고 `dist/manifest.json` 일치를 확인합니다. 릴리스 게이트(`npm run verify`, e2e)는 스크립트에 포함되지 않으니 스토어 제출 전에는 체크리스트 §7을 별도로 통과하세요.

## 6. Chrome Web Store 배포

### 6.1 업로드 전 준비물

- `dist/` 기반 zip 파일
- 스토어 설명 문구
- 스크린샷·프로모션 이미지: `npm run build && node scripts/generate-promo.mjs`로 `store_assets/`(Git 제외)와 README용 `docs/images/`를 함께 만든다. 예시 자막을 넣은 모의 플레이어에서 실제 확장 화면을 찍는다.
- 아이콘
- 개인정보 처리 관련 설명
- 권한 설명

현재 확장에서 실제 사용하는 주요 권한:

- `storage`
- `unlimitedStorage` (긴 회의 기록의 확장 로컬 저장 용량)
- `downloads`
- `offscreen`
- `activeTab`
- `scripting`
- `sidePanel`
- host permission:
  - `https://assembly.webcast.go.kr/*`
  - `https://webcast.assembly.go.kr/*`

### 6.2 업로드 절차

1. `npm run build`
2. `dist/` 내부 파일만 zip 으로 압축
3. Chrome Web Store 개발자 대시보드에서 새 버전 업로드
4. 스토어 메타데이터와 권한 설명 입력
5. 심사용 변경 사항 설명 작성
6. 검토 제출

### 6.3 심사 메모에 적기 좋은 항목

- 국회 의사중계 도메인에서만 동작함
- AI 자막 DOM 을 읽어 사용자가 파일로 저장할 수 있게 함
- 수집 데이터는 세션 저장 및 내보내기 목적
- `downloads` 권한은 TXT/SRT/VTT/JSON/MD/CSV 파일 저장용
- `storage` 권한은 설정, 세션 저장 fallback, page-exit replay queue, 탭 단위 frame-forward nonce, 저장 복구 diagnostics 용
- `storage` 는 즐겨찾기/메모/태그/카테고리/발언자 라벨/중요 표시/entry note/labels 같은 로컬 메타데이터와 JSON 가져오기 후 복원된 기록 저장에도 사용됨
- `sidePanel` 권한은 Chrome 114+의 브라우저 측면 보조 패널을 열기 위한 용도이며, 국회 의사중계 탭을 유지한 채 수집 상태, 최근 자막, 저장/기록/설정 바로가기를 확인하게 합니다. 기존 in-page panel이 기본 UI이고, side panel은 추가 웹사이트 접근/외부 전송/영상 캡처에 사용하지 않습니다.

## 7. 릴리스 체크리스트

- `package.json` 버전 증가
- `manifest.json` 버전 증가
- `package-lock.json` root 버전 동기화
- `npm run check:version` 통과
- `npm run check:injected` 통과
- `npm run lint` 통과
- `npm run typecheck` 통과
- `npm run test` 통과
- `npm run build` 통과
- `npm run verify` 통과
- `npm run test:e2e:extension` 통과
- `dist/manifest.json` 생성 확인
- `dist/injected-observer.js` 생성 확인
- `dist/manifest.json` 의 버전이 루트 `manifest.json` / `package.json` 과 같은지 확인
- unpacked 로드 테스트 완료
- 실제 국회 페이지 자막 추출 확인
- exporter 결과물 확인
- history 즐겨찾기/메모 persistence 확인
- 부분 선택 export 및 JSON 백업/복원 확인
- options 페이지 `수집 진단` 탭 정보 확인
- options `저장 파일 이름 규칙`에 금지 문자 또는 지원하지 않는 placeholder 입력 시 저장 차단 확인

## 8. 배포 후 확인 항목

배포 후에는 아래를 다시 봅니다.

1. service worker 가 정상 등록되는지
2. content script 가 `https://assembly.webcast.go.kr/main`, `https://assembly.webcast.go.kr/main/`, `https://webcast.assembly.go.kr/main`, `https://webcast.assembly.go.kr/main/`, 각 도메인의 `main/player*` 에서 동작하는지
3. observer 실패 시 polling fallback 이 계속 동작하는지
4. SRT / VTT 시간이 상대 cue time 으로 생성되는지
5. IndexedDB 실패 시 세션 저장 fallback 이 동작하는지
6. options 페이지 `수집 진단` 탭에 마지막 자동 저장 시각과 `저장 복구 상태`가 보이는지
7. 브라우저/확장 재시작 뒤 남아 있던 `running` 세션이 `stopped`로 정리되는지
8. 브라우저/확장 재시작 뒤 page-exit queued stopped snapshot replay가 cleanup보다 먼저 적용되는지
9. 대용량 export에서 offscreen Blob 경로가 우선 사용되고 필요 시 fallback 되는지
10. 자동 수집 중 자막 레이어가 닫히거나 비어도 자동 재활성화 시도가 동작하고, 성공 판정이 `visible && (hasText || controlActive)`와 맞는지 확인
11. JSON 내보내기에서 carry-over 중복이 정리되고 내부 발언자 메타가 노출되지 않는지
12. 자막 보정 중에는 패널의 `실시간 내용`과 `수집된 자막`이 바로 갱신되는지
13. `수집된 자막` 목록이 최근 row를 누적 표시하고, preview-only 갱신만으로 깜빡이거나 맨 아래로 튀지 않는지
14. 본회의 페이지에서는 structured row가 없어도 `수집된 자막` 목록이 commit된 누적 entry를 계속 보여 주는지
15. `로딩중..`, `로딩 중...`, `Loading...` placeholder가 저장 기록이나 export 결과에 남지 않는지
16. history 에서 즐겨찾기/메모를 저장한 뒤 새로고침해도 그대로 유지되는지
17. 부분 선택 `SRT / VTT` export 가 원본 세션 시작 기준 상대 시간 의미론을 유지하는지
18. 전체 JSON 백업 파일로 다른 기록을 가져올 때 최신 `updatedAt` 레코드 우선 정책이 지켜지는지
19. options 페이지 `수집 진단` 탭의 진단 정보가 실제 structured/fallback/polling 상태와 일치하는지
20. history / popup 주요 액션 실패 시 사용자 메시지가 즉시 노출되는지
21. history 의 전체 삭제가 한 저장소만 실패해도 다른 저장소 정리를 계속 시도하고, 실패 detail 을 사용자에게 남기는지
22. 패널 notice 가 기본 idle 상태에서는 숨고, 수동 클릭 안내 / 자동 조정 / reset 복구 / 오류·액션 feedback 은 실제 텍스트로 보이는지
23. preview-only 또는 notice-only 상태에서도 패널 `화면 비우기`는 활성화되고 저장/복사/export 는 비활성화되는지
24. 수집 중 history 에서 즐겨찾기/메모를 저장해도 더 최신 subtitle entry / status 가 되돌아가지 않는지
25. `JSON 가져오기`를 파일 읽기 단계에서 바로 취소하면 즉시 취소 메시지가 보이고, 일부 write 이후 취소일 때만 부분 완료 요약이 노출되는지
26. history 의 대용량 작업 중 관련 버튼이 잠겨 중복 실행이 되지 않는지
27. options `저장 복구 상태`가 `queue write / replay / cleanup` phase별 오류를 각각 보여 주는지 확인
28. history 전체 검색, 태그/카테고리 필터, 중요 표시만 보기와 중요 표시만 export가 함께 동작하는지 확인
29. 시간 범위 export가 entry의 `startTime || timestamp` 기준으로 필터링되고 원본 세션을 변경하지 않는지 확인
30. side panel이 지원 탭에서 열리고, 미지원 환경에서는 `sidepanel.html` fallback으로 열리는지 확인

## 9. 자주 발생하는 문제

### 9.1 확장을 로드했는데 페이지 패널이 보이지 않음

- 국회 페이지가 이미 열려 있었다면 새로고침이 필요할 수 있습니다.
- 최신 빌드는 기존 탭에 content script 재주입을 먼저 시도합니다.
- 대상 URL 이 `https://assembly.webcast.go.kr/main`, `https://assembly.webcast.go.kr/main/`, `https://webcast.assembly.go.kr/main`, `https://webcast.assembly.go.kr/main/`, 각 도메인의 `main/player*` 범위인지 확인합니다.

### 9.2 zip 업로드가 실패함

- zip 최상위에 `manifest.json` 이 있는지 확인합니다.
- `dist/` 폴더를 통째로 감싸서 압축하지 않았는지 확인합니다.

### 9.3 observer 가 붙지 않음

- 페이지 구조 변경 가능성이 있습니다.
- 현재 구현은 observer 실패 시 polling fallback 으로 내려가므로, 완전 중단보다는 성능 저하 형태로 나타나는 경우가 많습니다.

### 9.4 저장이 실패함

- 현재 구현은 `IndexedDB -> chrome.storage.local -> 메모리` fallback 순서로 내려갑니다.
- `chrome.storage.local` fallback 은 세션별 key 구조를 사용합니다.
- 브라우저 저장소 정책이나 시크릿 모드 설정에 따라 persistence 동작이 달라질 수 있습니다.

### 9.5 Chrome Web Store 참고 기능과 차이가 있음

- 현재 범위에는 `영상 캡처`, 외부 AI 요약, 외부 전송 기능이 포함되지 않습니다.
- 이번 배포는 검색 / 복사 / autosave UX 외에 자막 자동 활성화, 본회의 fallback 누적 표시, placeholder 필터링 하드닝, 중요 표시, 발언자/entry 메타데이터 편집도 포함합니다.

## 10. 권장 운영 방식

- 개발 빌드는 unpacked 로 검증
- 배포 빌드는 항상 새 `dist/` 를 생성
- 스토어 제출용 zip 은 매번 새로 생성
- 릴리스 태그나 커밋 메시지에 manifest 버전을 같이 남김

## 11. 릴리스 노트

### 1.0.20 (2026-12-22)

- UI/UX 전면 정리, `패널 좁게 보기` 설정 추가, 기록 화면 선택 도구를 항목 선택 시에만 표시, 스토어·README 화면 이미지 교체. 패키지 정보와 검증은 [RELEASE_1.0.20](RELEASE_1.0.20.md), 점검 근거는 [UI/UX 계획](UI_UX_IMPROVEMENT_PLAN.md).
- 수집 시작 직후 미완성 문장이 저장돼 중복되던 문제를 고치고 ZIP을 다시 만들었다(219,736 bytes, SHA-256 `688d0d00…5d84`). 원인은 [DESKTOP_PARITY](DESKTOP_PARITY.md) §5.3.

### 1.0.19 (2026-12-13)

- 1.0.18 제출 이후 소스 수정(감사 Round 3~5, 개선 계획 A1–A8)을 묶은 패치 릴리스. 패키지 정보와 검증은 [RELEASE_1.0.19](RELEASE_1.0.19.md).
- 참고: `--bump patch`로 한 번에 빌드·압축하면 번들이 달라진 dist(28파일)가 만들어진 적이 있어, 버전만 올린 뒤 `npm run build` → `--skip-build --overwrite`로 ZIP을 만들었다.

### 1.0.18 소스 후속 수정 (2026-12-13)

- [감사 Round 5](PROJECT_AUDIT.md) 지적 6건과 개선 3건 대응. 버전은 1.0.18 유지.
- History 내보내기의 행 메모 설정 전달, 늦은 autosave의 종료 기록 되돌림 방지, 오프셋 날짜 가져오기 정규화와 시각 기반 비교, 시간 범위 초기화·0건 안내, 오래된 dead-letter 진단 정리, 잠금·cutoff 기반 시작 정리.
- 검증: `npm run verify`(100파일 767건), `npm run test:timezone`, 헤드리스 E2E 통과. 세부는 [Round 5 대응](AUDIT_REMEDIATION.md#round-5-대응).
- 1.0.18 CWS ZIP을 최신 소스로 재생성했다(215,399 bytes, SHA-256 `b127c4a0…61ea15`). 상세는 [RELEASE_1.0.18](RELEASE_1.0.18.md).

### 1.0.18 소스 후속 수정 (2026-12-12)

- [개선 계획 A1–A8](PROJECT_ENHANCEMENT_PLAN.md) 구현 + [감사 Round 4](PROJECT_AUDIT.md) 지적 7건 대응 묶음. 버전은 1.0.18 유지.
- 종료 큐 리비전 계약(A1), Options 복구 재시도(A2), 검색 hit 이동(A3), 기록 열기 deep-link(A4), 복수 JSON·분할 백업(A5), 합성 검색 기준선(A6), 검색 디바운스·중단·메타데이터 스캔(A7), 안내 정리(A8).
- 감사 대응: replay 저장의 신구 재확인(merge 유실 방지), 재큐 시 실패 카운터 유지, 파트 파일명 groupId, 가져오기 합계 100 MiB 상한, 목록 메타데이터 조회, hit 스니펫 코드포인트 절단, KST 타임존 로컬 스크립트(`npm run test:timezone`), History 검색·deep-link·분할 누락 E2E.
- 검증: `npm run typecheck`(TS7 + TS6), `eslint`(경고 0), `prettier --check`, `vitest run` 99파일 756건, `check:version`, `check:depsync`, `bench:history-search`(p50 62.85ms / p95 75.19ms / 통과율 1.0), `npm run build`, E2E(`test:e2e:extension`, headless Chromium) 통과. 결과는 [PROGRESS_NOTES](PROGRESS_NOTES.md).

### 1.0.18 소스 후속 수정 (2026-12-10)

- 수집 중인 회의 삭제 보호, 비정상 종료 후 남은 기록 정리, 사용자 지정 분할 상한을 반영했습니다.
- 첫 자동 저장의 IndexedDB 트랜잭션, 전체 삭제 중 생긴 기록 보호, 타임아웃 뒤 도착한 Blob URL 회수를 보강했습니다. 검증 범위와 남은 운영 점검은 [Round 3 대응 기록](AUDIT_REMEDIATION.md#round-3-대응)에 있습니다.

### 1.0.18 (2026-12-02)

**다중 탭 수집·삭제 무결성 및 내보내기 안정성 수정**

- 다중 탭 수집 시 먼저 시작한 탭의 삭제 가드가 무력화되던 문제를 수정했습니다. 소유권 스냅샷이 세션별 heartbeat를 함께 유지하고, history 삭제 가드·표시는 전체 live 세션 집합 기준으로 판정합니다.
- 삭제된 기록이 수집 중 autosave로 되살아나던 문제를 수정했습니다. 백엔드에 기록이 없고 tombstone만 남은 세션의 `updateRunningSession`은 거부되며, 명시적 복원(`saveSession`/import/replay)은 허용됩니다.
- 전체 삭제는 시작 시점 id 집합으로 범위를 고정하고 범위 전체에 tombstone을 남긴 뒤 잔여·신규 running을 사후 검증합니다.
- Offscreen Blob 요청과 SW 왕복에 15초 타임아웃을 적용했습니다. 타임아웃 시 기존 data URL 폴백 규칙(≤2MB)을 따릅니다.
- 파일명에 제어문자·末尾 마침표/공백이 들어가면 제거합니다 (Windows 다운로드 거부 방지).
- 종료 큐 replay가 3회 연속 실패한 항목은 dead-letter로 고정하고 재시도를 중단합니다. 항목은 보존되며 옵션 화면의 수집 진단에서 확인할 수 있습니다.
- 페이지 패널 알림 영역이 수집 문구와 noise filter 문구로 번갈아 깜빡이던 문제를 완화했습니다. 폴링 수집 중에는 수집 문구를 고정하고, 알림 영역은 한 줄 말줄임으로 높이를 고정했습니다.
- 당시 감사 본문은 `git show 8ea3245:PROJECT_AUDIT.md`로 확인할 수 있습니다. 패키지 정보는 [1.0.18 릴리스 문서](RELEASE_1.0.18.md)에 있습니다.

### 1.0.17 (2026-11-05)

**저장·복구·설정 안정성 수정**

- IndexedDB/폴백 사이의 최신 기록·사용자 편집 병합, 폴백 공용 인덱스 직렬화·재구성, 삭제 실패 전달을 보강했습니다.
- 수집 종료 시 대기 자막을 보존하고, 최종 저장 실패 시 durable 종료 큐 적재를 시도합니다.
- 전체 백업 중 누락 기록을 성공으로 처리하지 않으며, 25 MiB 제한과 전체 세그먼트 개별 백업 방법을 안내합니다.
- 여러 실행 환경의 설정 쓰기를 잠금으로 직렬화하고, Options는 수정한 필드만 저장합니다. 저장 실패 시 메모리 설정이 먼저 바뀌지 않습니다.
- 구버전 설정 alias와 사용자 지정 분할 임계값이 로드 시 기본값에 가려지는 문제를 수정했습니다.
- SW 중단·재시작 및 빠른 다운로드 완료 시 Offscreen Blob URL 정리를 보강했습니다.
- 전체 테스트·실제 확장 스모크와 OS별 CI 회귀 설정을 보강했습니다. 로컬 검증은 Windows이며 실제 방송 장시간 운전·macOS/Linux 실행을 완료했다고 주장하지 않습니다.
- 수정 전 근거와 검증 범위: [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md), [PROJECT_AUDIT_ROUND2.md](PROJECT_AUDIT_ROUND2.md). 패키지 정보: [RELEASE_1.0.17.md](RELEASE_1.0.17.md).

### 1.0.16 (2026-10-22)

**데스크톱 앱과 수집 알고리즘 정합**

- 형제 저장소 `korea-assembly-cc` 와 `parity/` 공유 계약·테스트 벡터로 수집 의미론을 함께 유지 (`DESKTOP_PARITY.md`, `npm run check:parity`)
- entry 병합 규칙 통일: 화자 경계는 알려진 화자색(primary/secondary)일 때만, structured 자막 뒤 container fallback 은 새 항목으로 분리, fallback 경로 merge gap 은 5초 × 0.4
- keepalive 는 현재 화면 텍스트가 마지막 자막으로 끝날 때만 종료 시각을 연장하고, 연장되지 않으면 자동 저장을 예약하지 않음
- 2026-10-22 사이트 실측 반영: 셀렉터·화자색·미확정 색 계약 변경 없음, 일반 자막 행은 고정 키가 없어 안정 관측 fallback 경로로 저장됨

### 1.0.15 (2026-10-05)

**UI 간소화 · 세션 쓰기 버그 수정**

- 페이지 패널 폭 축소(400px), 자막 목록 내부 스크롤로 조작 버튼 상시 노출, 보조 동작은 `더보기`로 이동, 발언자 토글은 목록 위 한 줄
- 수집 제어 라벨을 `수집 시작` / `수집 종료`로 통일 (패널·popup·안내 문구·스모크)
- popup·사이드 패널·history 상세 레이아웃 간소화 (메모/분류와 시간 범위 내보내기는 접이식)
- 버그 수정: `navigator.locks.request` 를 분리 호출해 브라우저에서 `Illegal invocation` 으로 세션 쓰기가 실패하던 문제

### 1.0.14 (2026-08-20)

**수집·설정 UX 정리**

- 페이지 패널에서 상태에 맞는 `수집 시작` 또는 `수집 종료`를 직접 제어
- 패널 내보내기는 `TXT 저장`을 기본 행동으로 두고, SRT/VTT/JSON/MD/CSV는 접을 수 있는 선택 영역으로 정리
- 팝업의 지속 연결 상태와 일회성 성공·정보·오류 피드백을 분리
- 옵션 화면에서 저장되지 않은 변경, 저장 중, 저장 완료 상태를 표시하고 저장 가능 조건을 명확화

### 1.0.13 후속 (2026-08-18 · 6차·비기능 감사 구현)

기능 6차 + 비기능 2차 권고 반영 (스토어 버전 번호 `1.0.13` 유지):

- persist 인덱스 직렬화·고아 복구, 롤오버 안전 상한 2048, persist 8 MiB / id 128자, `unlimitedStorage`
- URL 전환 후 stale auto-start 가드, lineage note 보존, search metadata-first
- light DOM 자막 미러·host command 는 `data-assembly-e2e` 일 때만
- 패널 파괴 확인 accessible dialog, SW `sender.id` 필수
- CI coverage 임계 · TS6 typecheck · prod audit
- `A11Y_CHECKLIST.md`, 개인정보 권한 표·`SECURITY.md` §5 정합

### 1.0.13 후속 (2026-08-12 · 감사 반영, 버전 번호)

기능·비기능 감사 후속 (코드 + 문서, store 버전 번호 `1.0.13`):

- 롤오버 큐 128·진단 `segmentRollover`, exit-persist index, SW persist 스키마 검증
- normalize id/qualityStats, pendingPreviews 회귀 테스트
- closed-shadow 호환 확장 smoke, History accessible confirm, 탭 hidden 폴링 백오프
- CI workflow, `SECURITY.md`, 감사 문서 5차·비기능 축
- `sharp` devDependency 이동

### 1.0.13 (2026-08-10)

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

### 1.0.12 (2026-07-28)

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
