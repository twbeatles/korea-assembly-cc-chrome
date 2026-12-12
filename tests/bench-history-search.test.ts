import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { SessionRecord } from "../src/core/subtitle-models";
import {
  importSessionRecords,
  resetSessionStoreForTests,
  searchSessionLineagesPage,
} from "../src/storage/session-store";

/**
 * A6 합성 기준선: 실방송 없이 합성 라이브러리로 전체 검색·하이라이트·줄 수 집계
 * 경로(searchSessionLineagesPage)의 p50/p95와 1000ms 예산 통과율을 기록한다.
 * 실행: npm run bench:history-search
 * 측정만 하고 파일을 남기지 않으려면 BENCH_DRY_RUN=1 로 먼저 실행한다.
 */

const SESSION_COUNT = 100;
const ENTRIES_PER_SESSION = 40;
const QUERY_COUNT = 100;
/** 합성 기준선의 패널 응답 예산 (제품 SLA가 아닌 측정 기준). */
const BENCH_BUDGET_MS = 1000;

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let output = Math.imul(state ^ (state >>> 15), 1 | state);
    output =
      (output + Math.imul(output ^ (output >>> 7), 61 | output)) ^ output;
    return ((output ^ (output >>> 14)) >>> 0) / 4294967296;
  };
}

const COMMON_TOKEN = "국회";
const TOPIC_TOKENS = [
  "예산",
  "질의",
  "속기",
  "법안",
  "토론",
  "표결",
  "보고",
  "감사",
  "위원회",
  "청문회",
];
const FILLER_TOKENS = [
  "발언",
  "의원",
  "위원장",
  "속기록",
  "회의",
  "안건",
  "상정",
  "의결",
  "정회",
  "속개",
];

function buildBenchSession(
  sessionIndex: number,
  random: () => number,
): SessionRecord {
  const pick = (pool: string[]) => pool[Math.floor(random() * pool.length)];
  const entries = Array.from(
    { length: ENTRIES_PER_SESSION },
    (_, entryIndex) => {
      // ±2% 지터: 줄 수를 기준선(40) 근처에서 흔든다. 텍스트 길이로 반영한다.
      const jitter = 1 + (random() * 0.04 - 0.02);
      const fillerLength = Math.max(1, Math.round(8 * jitter));
      const filler = Array.from({ length: fillerLength }, () =>
        pick(FILLER_TOKENS),
      ).join(" ");
      return {
        id: `bench_session_${sessionIndex}_entry_${entryIndex}`,
        text: `${COMMON_TOKEN} ${pick(TOPIC_TOKENS)} ${filler}`,
        timestamp: "2026-03-10T09:00:00.000Z",
        startTime: "2026-03-10T09:00:00.000Z",
        endTime: "2026-03-10T09:00:02.000Z",
      };
    },
  );
  return {
    id: `bench_session_${sessionIndex}`,
    version: "3",
    title: `합성 회의 ${sessionIndex}`,
    committeeName: "합성위원회",
    sourceUrl: "https://assembly.webcast.go.kr/main/player.asp",
    startedAt: "2026-03-10T09:00:00.000Z",
    endedAt: "2026-03-10T09:00:03.000Z",
    createdAt: "2026-03-10T09:00:00.000Z",
    updatedAt: "2026-03-10T09:00:03.000Z",
    subtitleCount: ENTRIES_PER_SESSION,
    charCount: 8,
    status: "saved",
    starred: false,
    pinnedAt: null,
    note: "",
    entries,
  };
}

function buildBenchQueries(random: () => number): string[] {
  const queries = [COMMON_TOKEN, "예산 질의", "청문회 표결", "없는토큰 xyz"];
  while (queries.length < QUERY_COUNT) {
    const first = TOPIC_TOKENS[Math.floor(random() * TOPIC_TOKENS.length)];
    const second = FILLER_TOKENS[Math.floor(random() * FILLER_TOKENS.length)];
    queries.push(random() < 0.5 ? first : `${first} ${second}`);
  }
  return queries;
}

function percentile(sorted: number[], rank: number): number {
  if (!sorted.length) {
    return 0;
  }
  const index = Math.min(sorted.length - 1, Math.floor(rank * sorted.length));
  return sorted[index] ?? 0;
}

describe("history search synthetic baseline", () => {
  it("records p50/p95 and budget pass rate for 100 queries", async () => {
    await resetSessionStoreForTests();
    const random = mulberry32(20260310);
    const seedSummary = await importSessionRecords(
      Array.from({ length: SESSION_COUNT }, (_, index) =>
        buildBenchSession(index, random),
      ),
    );
    expect(seedSummary.addedCount).toBe(SESSION_COUNT);

    const queries = buildBenchQueries(random);
    const durations: number[] = [];
    let totalHits = 0;
    for (const query of queries) {
      const startedAt = performance.now();
      const page = await searchSessionLineagesPage({
        query,
        page: 1,
        pageSize: 200,
      });
      durations.push(performance.now() - startedAt);
      totalHits += page.totalCount;
      expect(page.lineages.length).toBeLessThanOrEqual(page.totalCount);
    }

    // 공통 토큰은 모든 합성 회의에서 일치해야 한다.
    const common = await searchSessionLineagesPage({
      query: COMMON_TOKEN,
      page: 1,
      pageSize: 200,
    });
    expect(common.totalCount).toBe(SESSION_COUNT);
    expect(common.hits["bench_session_0"]).toMatchObject({
      sessionId: "bench_session_0",
      field: "entry",
    });
    expect(totalHits).toBeGreaterThan(0);

    const sorted = [...durations].sort((left, right) => left - right);
    const p50 = percentile(sorted, 0.5);
    const p95 = percentile(sorted, 0.95);
    const max = sorted[sorted.length - 1] ?? 0;
    const passRate =
      durations.filter((duration) => duration < BENCH_BUDGET_MS).length /
      durations.length;

    const result = {
      generatedAt: new Date().toISOString(),
      runtime: `node ${process.version}`,
      sessions: SESSION_COUNT,
      entriesPerSession: ENTRIES_PER_SESSION,
      queries: QUERY_COUNT,
      budgetMs: BENCH_BUDGET_MS,
      p50Ms: Math.round(p50 * 100) / 100,
      p95Ms: Math.round(p95 * 100) / 100,
      maxMs: Math.round(max * 100) / 100,
      passRate,
    };
    if (process.env.BENCH_DRY_RUN === "1") {
      console.log(`[bench:dry-run] ${JSON.stringify(result)}`);
    } else {
      const outputPath = join(
        process.cwd(),
        "bench-results",
        "history-search-baseline.json",
      );
      mkdirSync(dirname(outputPath), { recursive: true });
      writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`);
    }

    console.log(
      `[bench] history search: p50=${result.p50Ms}ms p95=${result.p95Ms}ms max=${result.maxMs}ms pass=${result.passRate}`,
    );

    expect(p95).toBeLessThan(30_000);
  }, 180000);
});
