# Release 1.0.19

생성일: 2026-12-13 (Asia/Seoul). Chrome Web Store 제출용 로컬 패키지이며 스토어 업로드·심사 제출은 하지 않았다. 1.0.18이 이미 스토어에 올라가 있어 같은 버전으로 다시 올릴 수 없으므로 패치 버전을 올렸다.

## 패키지

- 파일: `korea-assembly-cc-chrome-1.0.19-cws.zip` (프로젝트 루트)
- 크기: **215,399 bytes**
- 내부 파일: **33개**, `manifest.json`이 ZIP 최상위에 위치
- SHA-256: `106b994e449b9be8cbd78bf2102c1d629c507b58c629a1110fb446f88cbaad57`
- 버전: package / manifest / lockfile 최상위·root package / dist manifest 모두 **1.0.19**
- ZIP은 `.gitignore` 정책에 따라 Git에 포함하지 않는다. 소스·문서·버전 변경은 커밋한다.

검증한 항목: ZIP CRC, 중복·절대·상위 디렉터리 경로 없음, 내부 경로 `/` 사용, source map 없음, ZIP 파일 집합과 각 파일 내용이 production `dist/`와 일치, manifest 버전 1.0.19. 다시 빌드·압축하면 해시가 달라질 수 있으므로 새 생성물의 해시를 다시 기록한다.

## 1.0.18 대비 변경

1.0.18 스토어 제출본 이후의 소스 수정 전체를 포함한다.

- Round 3: 수집 중 회의 삭제 보호, 비정상 종료 기록 정리, 사용자 지정 분할 상한, 전체 삭제 중 생긴 기록 보호, 타임아웃 뒤 Blob URL 회수.
- 개선 계획 A1–A8 + Round 4: 종료 큐 리비전 계약, Options 복구 재시도, 검색 hit 이동·deep-link, 복수 JSON·분할 백업, replay 신구 재확인, 재큐 시 실패 카운터 유지, 가져오기 합계 100 MiB 상한.
- Round 5: History 내보내기의 행 메모 설정 전달, 늦은 autosave의 종료 기록 되돌림 방지, 오프셋 날짜 가져오기 정규화·시각 기반 비교, 시간 범위 초기화·0건 안내, 오래된 dead-letter 진단 정리, 잠금·cutoff 기반 시작 정리, 종료 큐 `getKeys` 접두사 스캔.

대응 내용과 회귀 검증은 [AUDIT_REMEDIATION.md](AUDIT_REMEDIATION.md)의 Round 3·4·5 대응에 있다.

## 검증 결과

- Node **26.12.1**, Windows. `npm run verify` 통과: **100 test files / 767 tests passed**, coverage statements 81.42%, branches 72.73%, functions 83.05%, lines 81.54%, `check:version`(1.0.19), TS7·TS6 typecheck, eslint, prettier, audit **0 vulnerabilities**, build.
- headless `test:e2e:extension`: 첫 실행은 `#caption-frame` 안 `#viewSubtit` 대기 15초 타임아웃(`scripts/extension-smoke.mjs:230`)으로 실패했고, 코드 변경 없이 재실행한 2회는 모두 통과했다(History 검색·deep-link·분할 경고, SW/History 동시 폴백 포함). 간헐 타임아웃으로 보이나 원인은 조사하지 않았다.
- `npm run test:timezone`(KST)은 이번 버전 변경 후 다시 실행하지 않았다(직전 소스에서 18건 통과, 버전 문자열 변경만 있음).
- 실제 사용자 데이터·실제 생중계 장시간 운전은 포함하지 않았다.
