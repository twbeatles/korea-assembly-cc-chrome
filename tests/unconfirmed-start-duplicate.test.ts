import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/persistence",
  () => ({
    persistStoppedSession: vi.fn(),
    persistSessionRecord: vi.fn(),
    scheduleRunningPersist: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/panel-status",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    syncUserInterfaces: vi.fn(),
  }),
);
vi.mock(
  "../src/content/app/runtime/orchestrator/runtime-core/observer-bridge",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    requestSubtitleLayerActivation: vi.fn(),
  }),
);

vi.mock(
  "../src/content/app/runtime/orchestrator/helpers",
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    isCapturePage: () => true,
  }),
);

import { createRuntimeCoreContext } from "../src/content/app/runtime/orchestrator/runtime-core/context";
import {
  startLocalPolling,
  startTopFrameFallback,
} from "../src/content/app/runtime/orchestrator/runtime-core/polling";
import { clearLocalPolling } from "../src/content/app/runtime/orchestrator/runtime-core/timers";

const PENDING = "background:#cfe5f7; color:#0c2b80; width:100%;";
const CONFIRMED = "background-color:none;width:100%;color:#1e1e1e;";

function renderRow(segment: number, text: string, style: string): void {
  const container = document.querySelector("#viewSubtit .incont")!;
  let row = container.querySelector(`.stxt${segment}`);
  if (!row) {
    row = document.createElement("p");
    row.className = `smi_word stxt${segment}`;
    container.append(row);
  }
  row.innerHTML = `<span id="segarr_${segment}_0" style="${style}">${text}</span>`;
}

describe("수집 시작 시점의 인식 중 자막 (2026-12-22 실중계)", () => {
  let ctx: ReturnType<typeof createRuntimeCoreContext>;

  beforeEach(() => {
    vi.useFakeTimers();
    document.body.innerHTML =
      '<div id="viewSubtit"><div class="incont"></div></div>';
    ctx = createRuntimeCoreContext();
    ctx.state.status = "running";
    startLocalPolling(ctx);
    startTopFrameFallback(ctx);
  });

  afterEach(() => {
    ctx.state.status = "stopped";
    clearLocalPolling(ctx);
    vi.useRealTimers();
    document.body.innerHTML = "";
  });

  it("확정 전 문장을 저장하지 않고 확정된 줄만 한 번 저장한다", () => {
    renderRow(
      1,
      "사안들에 대해서 잘 이해 도가 높고 특히 이번 법안 과",
      PENDING,
    );
    vi.advanceTimersByTime(8000);
    expect(ctx.state.entries).toHaveLength(0);

    const confirmed =
      "여러 사안들에 대해서 잘 이해도가 높고 특히 이번 법안과 관련되어서는";
    renderRow(1, confirmed, CONFIRMED);
    vi.advanceTimersByTime(2000);

    expect(ctx.state.entries.map((entry) => entry.text)).toEqual([confirmed]);
    expect(ctx.state.entries[0].sourceCaptureMode).toBe("structured");
  });

  // 첫 줄이 뜨기 전 실제 페이지: 배경이 있는 상자에 "로딩중.." 이 들어 있어 줄 없이도 차단이 쌓인다.
  // 허용 틱은 7회마다 한 번 돌아오므로 한 주기(200ms × 7)를 모두 훑는다.
  it.each([1000, 1200, 1400, 1600, 1800, 2000, 2200, 2400])(
    "로딩 상자를 %ims 본 뒤 나타난 인식 중 문장도 저장하지 않는다",
    (loadingMs) => {
      const layer = document.querySelector<HTMLElement>("#viewSubtit")!;
      layer.style.background = "rgb(245, 245, 245)";
      layer.insertAdjacentHTML(
        "afterbegin",
        '<div id="smiLoading"><div class="loadingmsg">로딩중..</div></div>',
      );
      vi.advanceTimersByTime(loadingMs + 50);
      document.querySelector("#smiLoading")!.remove();
      renderRow(1, "안녕하십니까 대한민국 과학기술의 심장 대덕특", PENDING);
      vi.advanceTimersByTime(500);
      renderRow(
        1,
        "안녕하십니까 대한민국 과학기술의 심장 대덕특구 연구단",
        PENDING,
      );
      vi.advanceTimersByTime(8000);
      expect(ctx.state.entries).toHaveLength(0);
    },
  );

  it("확정 표시가 끝내 오지 않으면 대기 시간 뒤 fallback 으로 저장한다", () => {
    renderRow(1, "확정되지 않는 자막입니다", PENDING);
    vi.advanceTimersByTime(59_000);
    expect(ctx.state.entries).toHaveLength(0);
    vi.advanceTimersByTime(5000);
    expect(ctx.state.entries.map((entry) => entry.text)).toEqual([
      "확정되지 않는 자막입니다",
    ]);
  });
});
