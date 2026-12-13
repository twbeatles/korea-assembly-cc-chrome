/**
 * 저장·비교용 타임스탬프 헬퍼.
 *
 * 저장소는 `toISOString()`(UTC, `Z`) 형식을 전제로 신구를 비교한다. 외부 JSON 은
 * `+09:00` 오프셋이나 날짜 전용 문자열처럼 `Date.parse` 는 되지만 사전순 비교가
 * 실제 시각 순서와 어긋나는 값을 담을 수 있으므로, 입구에서 정규화하고 비교는
 * 가능한 한 실제 시각으로 한다.
 */

/** 해석 가능한 날짜 문자열을 UTC ISO(`toISOString`) 형식으로 바꾼다. 아니면 undefined. */
export function normalizeIsoTimestamp(value: unknown): string | undefined {
  if (typeof value !== "string" || !value) {
    return undefined;
  }
  const ms = Date.parse(value);
  if (!Number.isFinite(ms)) {
    return undefined;
  }
  return new Date(ms).toISOString();
}

/**
 * 두 타임스탬프를 실제 시각으로 비교한다(음수: a 가 이전, 0: 같음, 양수: a 가 이후).
 * 한쪽이라도 해석되지 않으면 기존 동작과 같은 문자열 비교로 내려간다.
 */
export function compareIsoTimestamps(a: string, b: string): number {
  const left = Date.parse(a);
  const right = Date.parse(b);
  if (Number.isFinite(left) && Number.isFinite(right)) {
    return left === right ? 0 : left < right ? -1 : 1;
  }
  return a.localeCompare(b);
}
