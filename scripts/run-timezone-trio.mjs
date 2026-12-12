/**
 * KST 타임존 회귀 3종 로컬 실행 헬퍼.
 * CI `verify` 잡은 TZ=UTC 고정이라 잡지 못하는 타임존 의존 테스트를
 * 개발 머신 TZ과 무관하게 Asia/Seoul 로 돌린다.
 * (ISSUE-003: 백업 파일명 테스트가 KST 잡을 깨뜨린 사례 대응)
 *
 * 사용법:
 *   node scripts/run-timezone-trio.mjs
 *   npm run test:timezone
 */
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
// vitest.mjs 는 package exports 에 없으므로 패키지 경로에서 직접 찾는다.
const vitestBin = path.join(
  path.dirname(require.resolve("vitest/package.json")),
  "vitest.mjs",
);

const result = spawnSync(
  process.execPath,
  [
    vitestBin,
    "run",
    "tests/timeline.test.ts",
    "tests/exporters-csv.test.ts",
    "tests/session-backup.test.ts",
  ],
  {
    stdio: "inherit",
    env: { ...process.env, TZ: "Asia/Seoul" },
  },
);

process.exit(result.status ?? 1);
