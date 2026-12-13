# 국회 AI 자막 추출기

<p align="center">
  <img src="public/icons/icon128.png" alt="국회 AI 자막 추출기 아이콘" width="128" />
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/khchppfkjljacdhohihlpkbbkddmoghk">
    <img src="https://img.shields.io/badge/Chrome%20웹%20스토어-설치하기-4285F4?style=for-the-badge&logo=googlechrome&logoColor=white" alt="Chrome 웹 스토어에서 설치" />
  </a>
</p>

국회 의사중계 사이트의 **AI 자막을 실시간으로 모아** 저장·검색·내보내기하는 Chrome 확장 프로그램입니다.  
수집된 내용은 모두 **브라우저 안에만** 저장되며, 외부 서버로 전송하지 않습니다.

|                 |                                                                                                                         |
| --------------- | ----------------------------------------------------------------------------------------------------------------------- |
| **지원 사이트** | 주: `assembly.webcast.go.kr` · 보조: `webcast.assembly.go.kr` (네트워크/DNS에 따라 보조 호스트는 연결되지 않을 수 있음) |
| **내보내기**    | TXT · SRT · VTT · JSON · MD · CSV                                                                                       |
| **저장 위치**   | 로컬 (IndexedDB / 확장 저장소)                                                                                          |
| **현재 버전**   | 1.0.19                                                                                                                  |

**1.0.19 요약:** 1.0.18 이후 감사 Round 3~5 대응(수집 중 삭제 보호, 종료 큐·가져오기 날짜 정합, 늦은 자동 저장 보호, 내보내기 메모 설정·시간 범위 보완, 시작 정리 경합 방지)을 묶은 패치입니다. 상세는 [RELEASE_1.0.19](RELEASE_1.0.19.md)를 참고하세요.

**1.0.18 요약:** 다중 탭 수집 시 삭제 가드 우회·자동 저장 부활 문제를 수정하고, 전체 삭제 범위 고정, Offscreen 요청 타임아웃, 파일명 정리 강화, 종료 큐 dead-letter, 페이지 패널 알림 깜빡임 완화를 적용했습니다. 상세 변경과 검증은 [릴리스 노트](DEPLOYMENT.md#11-릴리스-노트)를 참고하세요.

**저장소 후속 수정:** 현재 소스의 수집 중 삭제 보호, 비정상 종료 기록 정리, 분할 설정 상한, 전체 삭제 범위 보존은 [Round 3 감사](PROJECT_AUDIT.md)와 [대응 기록](AUDIT_REMEDIATION.md#round-3-대응)에 정리했습니다. 이후 Round 4·5 대응(늦은 자동 저장 보호, 가져오기 날짜 정규화, 내보내기 메모 설정·시간 범위 보완, 시작 정리 경합 방지)까지 1.0.19에 반영했습니다.
**1.0.17 요약:** 저장소 장애·복구 시 기록과 편집값을 보존하고, 설정 덮어쓰기·구버전 설정 로딩·다운로드 Blob 정리 문제를 수정했습니다. 상세 변경과 검증은 [릴리스 노트](DEPLOYMENT.md#11-릴리스-노트), 감사 근거는 [저장소 개선 기록](AUDIT_REMEDIATION.md)과 [추가 감사](PROJECT_AUDIT_ROUND2.md)를 참고하세요.

**1.0.16 요약:** 데스크톱 앱과 수집 알고리즘을 `parity/` 공유 계약으로 맞추고 entry 병합·keepalive 규칙을 통일했습니다. 자세한 항목은 [DEPLOYMENT.md §11](DEPLOYMENT.md#11-릴리스-노트).

**1.0.15 요약:** 페이지 패널·팝업·기록 화면을 간소화하고 수집 버튼 라벨을 `수집 시작`/`수집 종료`로 통일했으며, 세션 쓰기가 Web Locks 호출 오류로 실패하던 문제를 고쳤습니다. 자세한 항목은 [DEPLOYMENT.md §11](DEPLOYMENT.md#11-릴리스-노트).

---

## 이 저장소는?

Chrome 확장 **Manifest V3** 소스 코드입니다.

- UI: 페이지 안 우측 패널 + 팝업 + History / Options
- 수집: DOM 관찰(MutationObserver) + polling 폴백
- 저장: 확정 자막만 커밋, 긴 회의는 자동 분할(lineage)
- 스택: TypeScript · React · Vite · Vitest

일반 사용자는 [Chrome 웹 스토어](https://chromewebstore.google.com/detail/khchppfkjljacdhohihlpkbbkddmoghk) 설치를 권장합니다.  
개발·직접 빌드는 아래 [개발자용 설치](#개발자용-설치-로컬-빌드)를 참고하세요.

---

## 💻 관련 프로젝트: PC 전용 데스크톱 프로그램

이 확장 프로그램 외에, 브라우저 창 없이 백그라운드에서 장시간 회의를 수집하거나 **HWP·HWPX·DOCX** 등 오피스 문서로 직접 저장할 수 있는 **Windows 데스크톱 프로그램**도 별도로 제공됩니다.

- 🏛️ **저장소:** [twbeatles/korea-assembly-cc (GitHub)](https://github.com/twbeatles/korea-assembly-cc)
- 📦 **설치:** [GitHub Releases에서 최신 실행 파일(EXE) 다운로드](https://github.com/twbeatles/korea-assembly-cc/releases)
- **주요 특징:**
  - **헤드리스 백그라운드 수집:** 브라우저를 띄우지 않고 백그라운드에서 안정적으로 실시간 자막 수집
  - **다양한 오피스 문서 형식:** TXT, SRT, VTT뿐만 아니라 **DOCX, HWPX, HWP, RTF** 파일로 바로 저장
  - **대용량 SQLite DB 및 전체 검색:** 과거 수집 세션의 전문 검색(FTS), 세션 병합 및 백업 복구 제공
  - **자동 줄넘김 정리:** 시간 간격별 문단 정리 기능 지원

### 🔍 어떤 프로그램을 선택해야 할까요?

| 비교 항목         | Chrome 확장 프로그램 (현재 저장소)                                                                                    | PC 데스크톱 프로그램 (`korea-assembly-cc`)                                                                   |
| :---------------- | :-------------------------------------------------------------------------------------------------------------------- | :----------------------------------------------------------------------------------------------------------- |
| **형태**          | Chrome 브라우저 확장 프로그램 (Manifest V3)                                                                           | Windows 독립 GUI 데스크톱 프로그램 (PySide6)                                                                 |
| **설치 방법**     | [Chrome 웹 스토어](https://chromewebstore.google.com/detail/khchppfkjljacdhohihlpkbbkddmoghk) 원클릭 설치 (가장 간편) | [GitHub Releases](https://github.com/twbeatles/korea-assembly-cc/releases)에서 EXE 다운로드 또는 Python 실행 |
| **수집 환경**     | 의사중계 시청 중 우측 페이지 패널에서 바로 수집                                                                       | 백그라운드(헤드리스) 또는 브라우저 자동 제어 수집                                                            |
| **내보내기 형식** | TXT · SRT · VTT · JSON · MD · CSV                                                                                     | TXT · SRT · VTT · **DOCX · HWPX · HWP · RTF** · JSON                                                         |
| **저장소**        | 브라우저 로컬 스토리지 (IndexedDB)                                                                                    | 로컬 파일 및 SQLite 데이터베이스                                                                             |
| **추천 상황**     | 중계 영상을 시청하며 간편하게 자막을 확인·복사·저장하려는 경우                                                        | 영상 시청 없이 백그라운드에서 장시간 수집하거나 한글/워드 보고서 문서가 필요한 경우                          |

---

## 주요 기능

- **실시간 수집** — 플레이어 진입 시 자동 시작, AI 자막 레이어 자동 열기 시도
- **확정 자막만 저장** — 인식 중·로딩 문구 제외, 보정 시 제자리 갱신
- **우측 패널** — 수집 시작·종료, 실시간 미리보기 + 수집된 자막 목록, 복사·저장·내보내기
- **기록(History)** — 검색, 즐겨찾기, 메모, 부분 복사/내보내기, JSON 백업·복원
- **긴 회의 분할** — 문장 수·글자 수·시간 기준으로 같은 회의 단위 자동 분할
- **자동 저장·복구** — 수집 중 주기 저장, 페이지 이탈 시 저장, 재시작 시 복구

---

## 설치

### Chrome 웹 스토어 (권장)

1. [국회 AI 자막 추출기](https://chromewebstore.google.com/detail/khchppfkjljacdhohihlpkbbkddmoghk) 페이지에서 **Chrome에 추가**
2. 툴바에 아이콘을 핀 고정하면 사용하기 쉽습니다

### 개발자용 설치 (로컬 빌드)

**필요:** Node.js 26+, npm (`.nvmrc` 및 CI와 동일)

```bash
npm ci
npm run build
```

1. Chrome에서 `chrome://extensions` 열기
2. **개발자 모드** 켜기
3. **압축해제된 확장 프로그램을 로드합니다** → `dist/` 폴더 선택
4. 이미 열려 있던 국회 탭은 **새로고침(F5)**

---

## 사용 방법

### 한눈에 보기

```text
의사중계 플레이어 접속
        ↓
오른쪽 「국회 자막 도우미」 패널 확인
        ↓
자막 자동 수집 (또는 패널에서 시작)
        ↓
수집된 자막 확인 · 중요 표시 · 복사
        ↓
저장 / TXT·SRT·VTT·JSON·MD·CSV 내보내기
        ↓
팝업 → 저장된 기록 에서 검색·백업·관리
```

### 1. 의사중계 사이트 접속

다음 중 하나의 **플레이어** 페이지로 이동합니다.

- https://assembly.webcast.go.kr （권장 주 호스트）
- https://webcast.assembly.go.kr （보조 호스트 — 기관 네트워크·DNS 상태에 따라 열리지 않을 수 있음）

홈(`/main`)에서도 패널은 보이지만, **실제 수집은 플레이어**(`main/player*`, 보도용 `main/pressplayer*`)에서만 됩니다.

### 2. 우측 패널 확인

페이지 오른쪽에 패널이 자동으로 붙습니다.

| 영역            | 설명                                             |
| --------------- | ------------------------------------------------ |
| **실시간 내용** | 지금 인식 중인 미리보기 (아직 확정 전일 수 있음) |
| **수집된 자막** | 저장·내보내기 대상인 확정 자막 목록              |

패널이 안 보이면 확장 팝업에서 **페이지 패널 열기**를 누르세요.

### 3. 수집 시작·중지

- 플레이어 진입 시 **자동 시작**이 기본입니다 (옵션에서 끌 수 있음)
- AI 자막이 안 보이면 화면의 **AI 자막보기** 버튼을 한 번 눌러 주세요
- 팝업 또는 패널에서 **수집 종료** → 수집 종료 후 저장 시도

### 4. 저장·내보내기

패널·팝업에서 바로 내보낼 수 있습니다. 패널에서는 **TXT 저장**을 기본 행동으로 먼저 보여 주며, 다른 형식은 「다른 형식 선택」에서 고릅니다.

| 형식          | 용도                                                          |
| ------------- | ------------------------------------------------------------- |
| **TXT**       | 텍스트 회의록 (타임스탬프·발언자 옵션)                        |
| **SRT / VTT** | 영상 자막 (세션 시작 기준 상대 시간, 발언자 옵션 시 cue 접두) |
| **JSON**      | 기록 전체 백업·복원용 (발언자 메타 항상 보존)                 |
| **MD / CSV**  | 문서·스프레드시트 (발언자 옵션 시 발언자 칸 채움)             |

> **확정된 자막만** 저장됩니다. 화면에 잠깐 보이는 인식 중 문구는 들어가지 않습니다.  
> **CSV**는 UTF-8(BOM)로 저장되어 Excel에서도 한글이 깨지지 않도록 맞춰 두었습니다. 이미 깨진 파일은 다시 내보내기 하세요.  
> **발언자 옵션**을 켜면 TXT·SRT·VTT·복사 본문에 `[발언자 A]` 형태 접두가 붙고, MD/CSV 발언자 칸이 채워집니다.

### 5. 기록 관리 (History)

팝업 **저장된 기록**에서:

- 전체·기록 내부 검색, 최근 N줄 복사
- 즐겨찾기 · 메모 · 태그
- 항목 선택 복사 / TXT·SRT 등 부분 내보내기
- 전체 JSON 백업·가져오기 (25 MiB 이하)
- 전체 백업은 시작할 때 대상 기록 ID를 고정합니다. 각 기록 내용은 읽는 시점 기준이며, 도중 삭제·읽기 실패가 있으면 불완전한 파일 대신 오류를 표시합니다.
- 전체 백업이 25 MiB를 넘으면 각 세그먼트 **전체**를 JSON으로 개별 저장하고 파일별로 가져오세요(각 파일도 25 MiB 이하). 한 번에 고르는 파일 합계가 100 MiB를 넘으면 읽지 않고 거부하니 나눠서 가져오세요. 시간 범위·일부 자막으로 같은 ID의 JSON을 나누면 복원 시 합쳐지지 않습니다. 단일 세그먼트가 한도를 넘는 JSON 복원은 현재 지원하지 않습니다.
- 선택 삭제 · 전체 삭제

**복구 (문제가 생겼을 때):**

- 비정상 종료로 남은 수집 중 기록: History를 열면 마지막 저장·수집 신호가 5분 넘게 지난 기록은 종료 상태로 정리됩니다. 정리된 기록은 그대로 목록에 남습니다.
- 브라우저 시작 시 저장 큐 재생: 종료 직전 저장이 끝나지 않았으면 다음 시작 때 자동으로 다시 저장합니다. **수집 진단**에서 대기 중인 복구 건수를 보고, 멈춘 건은 **복구 다시 시도**로 수동 재생할 수 있습니다.
- 저장소 읽기 실패: IndexedDB를 못 읽으면 확장 저장소 사본·메모리 사본으로 목록을 보여줍니다. 이 상태에서는 먼저 **전체 JSON 백업**을 받아 두세요.

### 6. 팝업 메뉴

| 메뉴             | 하는 일                              |
| ---------------- | ------------------------------------ |
| 페이지 패널 열기 | 접힌 우측 패널 다시 열기             |
| 지금 저장        | 현재까지 확정 자막 저장              |
| 수집 종료        | 수집 종료 + 저장                     |
| 저장된 기록      | History 화면                         |
| 환경 설정        | 옵션 (자동 저장, 분할, 파일 이름 등) |
| 수집 진단        | 수집 방식·저장 복구 상태 확인        |

### 7. 자주 쓰는 설정

팝업 → **환경 설정**

| 설정                                | 설명                                                               |
| ----------------------------------- | ------------------------------------------------------------------ |
| 자동 시작 / 자동 저장 / 자동 스크롤 | 수집·패널 동작 (자동 시작 시 플레이어 진입 후 다시 시작할 수 있음) |
| 최근 N줄 복사                       | 한 번에 복사할 줄 수                                               |
| 파일 이름 규칙                      | `{date}` `{time}` `{committee}`                                    |
| 내보내기·복사에 발언자 포함         | 기본 꺼짐. TXT·SRT·VTT·복사 접두, MD/CSV 칸 (패널에서도 토글)      |
| 수집 패널에 발언자 색 표시          | 기본 꺼짐. 패널·History 색 띠·A/B 뱃지 (패널에서도 토글)           |
| 노이즈 필터                         | 숫자·기호만 있는 짧은 줄 제외                                      |
| 세그먼트 preset · 임계값            | 긴 회의 자동 분할 기준                                             |

---

## 권한 (요약)

| 권한                       | 이유                                                   |
| -------------------------- | ------------------------------------------------------ |
| storage / unlimitedStorage | 설정·기록·메모·종료 복구 큐 로컬 저장 (할당 한도 완화) |
| downloads                  | 파일 내보내기                                          |
| offscreen                  | 큰 파일 Blob 처리                                      |
| activeTab / scripting      | 탭 연결·재주입                                         |
| sidePanel                  | 실험용 측면 패널                                       |
| 호스트                     | 위 두 의사중계 도메인만                                |

---

## 알아 두면 좋은 점

- 국회 사이트 HTML 구조가 바뀌면 자막 인식이 달라질 수 있습니다
- 확장 설치 **전**에 열어 둔 탭은 새로고침이 필요할 수 있습니다
- 전체 JSON 백업·복원은 **25 MiB 이하**
- 매우 큰 단일 내보내기는 Blob 우선, data URL 폴백은 약 2 MiB까지
- 자동 시작 시 자막 레이어를 켜려고 할 수 있습니다 (옵션에서 끌 수 있음)
- 노이즈 필터는 한글·영문 중심입니다. 외국어 원문을 남기려면 필터를 끄세요
- **같은 회의를 여러 탭에서 동시에 모으면** 기록이 둘로 나뉠 수 있습니다. 패널에 안내가 뜨면 한 탭만 쓰는 것이 좋습니다
- 수집 중인 회의를 지우거나 전체 기록을 지우려면 먼저 관련 탭의 수집을 종료하세요. 비정상 종료 후 마지막 저장과 수집 신호가 모두 5분 넘게 지난 기록은 History를 열 때 종료 상태로 정리됩니다.
- 사용자 지정 분할 상한은 세그먼트당 자막 10,000개, 600,000자, 600분입니다.
- 수집·브리지는 **의사중계 페이지를 신뢰**하는 전제입니다. 해당 페이지에 임의 스크립트가 주입된 환경은 지원 범위 밖입니다

---

## 개발

```bash
npm ci
npm run dev          # 개발 서버 (+ injected 빌드)
npm run build        # dist/ 생성
npm run verify       # CI verify 잡과 동일한 전체 게이트
```

| 명령                         | 설명                                                                                                                              |
| ---------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `npm run typecheck`          | TypeScript 7 typecheck                                                                                                            |
| `npm run test`               | Vitest 단위 테스트                                                                                                                |
| `npm run test:timezone`      | KST 타임존 회귀 3종 (개발 머신 TZ과 무관하게 `TZ=Asia/Seoul`로 실행)                                                              |
| `npm run test:e2e:extension` | 실제 확장 로드 → DOM/iframe 수집 → 저장/재조회 → 6종 다운로드 → JSON 복원 검증                                                    |
| `npm run verify:e2e`         | `test:e2e:extension`과 동일한 전체 브라우저 검증                                                                                  |
| `npm run build:inject`       | `public/injected-observer.js` 생성 (gitignore · 클린 클론/CI에서 필요)                                                            |
| `npm run verify`             | depsync · version · inject 생성/검사 · coverage 보정 · parity · format · lint · typecheck · coverage 테스트 · TS6 · audit · build |

`npm install` 시 `prepare` 스크립트가 husky 를 설치해 **pre-commit 훅**(`.husky/pre-commit` → `lint-staged`)이 스테이징된 `js/ts/json/css/md/html` 파일을 prettier 로 자동 정렬합니다. CI `format` 단계 실패를 커밋 전에 막기 위한 것입니다.

`check:depsync` 는 로컬 `node_modules` 가 `package-lock.json` 과 다르면 먼저 실패하고 `npm ci` 를 안내합니다.

CI: GitHub Actions (`.github/workflows/ci.yml`)가 `main`/`master` 푸시·PR 에서 depsync 검사 · inject 생성/검사 · parity · format · lint · typecheck(TS7/TS6) · coverage · prod audit · build 를 실행합니다. 별도 Chromium 작업에서 위 확장 브라우저 검증도 실행합니다.

브라우저 검증은 `npx playwright install chromium`으로 브라우저를 설치한 뒤 실행합니다.
CI나 화면 없는 환경에서는 `EXTENSION_E2E_HEADLESS=1`을 지정합니다(PowerShell: `$env:EXTENSION_E2E_HEADLESS='1'; npm run test:e2e:extension`).
국회 페이지 응답만 로컬 fixture로 대체하며, 확장 코드·메시징·IndexedDB·Blob·다운로드·JSON 가져오기는 실제 Chromium에서 실행합니다.
각 실행은 임시 프로필과 다운로드 경로를 사용하고 종료 시 정리합니다. 실패 시 `test-results/extension-smoke/`에 화면을 남기며 CI에서도 아티팩트로 보관합니다.
단위 테스트는 `MutationObserver` 변경·재연결·종료, 발언자 변경과 미확정 자막 필터, Blob 바이트·해제·실패 처리, UTF-8 청크 경계와 가져오기 취소를 검증합니다. 테스트 워커는 jsdom 메모리 사용을 제한하도록 최대 4개입니다.

자세한 배포 절차·툴체인·안정성·보안 문서는 아래를 참고하세요.

| 문서                                                                                           | 내용                                                                  |
| ---------------------------------------------------------------------------------------------- | --------------------------------------------------------------------- |
| [DEPLOYMENT.md](DEPLOYMENT.md)                                                                 | 배포·릴리스 노트                                                      |
| [SECURITY.md](SECURITY.md)                                                                     | 위협 모델·권한 경계·e2e 훅                                            |
| [PRIVACY_POLICY_DRAFT_KO.md](PRIVACY_POLICY_DRAFT_KO.md)                                       | 개인정보처리방침 초안 (스토어 게시 전 운영자 정보 필수)               |
| [LIVE_CAPTURE_SMOKE_CHECKLIST.md](LIVE_CAPTURE_SMOKE_CHECKLIST.md)                             | 실중계 수동 스모크 체크리스트                                         |
| [SITE_COMPATIBILITY_REVIEW_2026-09-17.md](SITE_COMPATIBILITY_REVIEW_2026-09-17.md)             | 국회 중계 사이트 실측·호환 검토                                       |
| [DESKTOP_PARITY.md](DESKTOP_PARITY.md)                                                         | 데스크톱(korea-assembly-cc)과 수집 알고리즘 정합·공유 계약(`parity/`) |
| [A11Y_CHECKLIST.md](A11Y_CHECKLIST.md)                                                         | 키보드·스크린 리더 수동 점검                                          |
| [CHROME_WEB_STORE_PERMISSION_JUSTIFICATIONS.md](CHROME_WEB_STORE_PERMISSION_JUSTIFICATIONS.md) | 스토어 권한 문안                                                      |
| `CLAUDE.md`                                                                                    | AI/기여자용 컨텍스트·Sync Delta                                       |

---

## 라이선스·기여

이슈와 PR은 저장소에서 환영합니다.  
기능 변경 시 `npm run verify` 통과를 권장합니다 (CI와 동일 게이트).
