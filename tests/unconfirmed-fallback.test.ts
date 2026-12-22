import { describe, expect, it } from "vitest";

import { probeBestAccessibleSubtitle } from "../src/content/frame-probe";
import {
  createUnconfirmedFallbackGate,
  resolveUnconfirmedFallbackAllowance,
  updateUnconfirmedFallbackGate,
} from "../src/content/unconfirmed-fallback";

// 전이 규칙은 parity 벡터(unconfirmedFallbackGate)가 검증한다.
describe("unconfirmed fallback gate", () => {
  it("does not count blocked probes while a pending subtitle row is visible", () => {
    let gate = createUnconfirmedFallbackGate();
    for (let now = 0; now < 15_000; now += 200) {
      expect(resolveUnconfirmedFallbackAllowance(gate, now)).toBe("none");
      gate = updateUnconfirmedFallbackGate(
        gate,
        { blockedByUnconfirmedFilter: true, filteredUnconfirmedCount: 1 },
        now,
      );
    }
    expect(gate).toEqual({ blockStreak: 0, pendingRowsSince: 0 });
  });

  it("frame probe reports pending rows even when nothing is readable", () => {
    document.body.innerHTML =
      '<div id="viewSubtit"><p class="smi_word stxt1"><span style="background:#cfe5f7">인식 중</span></p></div>';
    const probe = probeBestAccessibleSubtitle("", {
      filterUnconfirmedEnabled: true,
    });
    expect(probe.found).toBe(false);
    expect(probe.blockedByUnconfirmedFilter).toBe(true);
    expect(probe.filteredUnconfirmedCount).toBe(1);
    document.body.innerHTML = "";
  });
});
