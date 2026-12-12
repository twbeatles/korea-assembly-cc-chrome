/**
 * 동일 검색 요청 합치기.
 * 같은 키의 스캔이 진행 중이면 새로 시작하지 않고 같은 promise를 공유한다.
 * 키가 다르면(페이지 이동·새 쿼리) 별도로 실행하고, 호출측이 이전 실행을
 * 중단해 목표 요청이 우선하도록 한다.
 */

export interface SearchRequestCoalescer {
  run<T>(key: string, task: () => Promise<T>): Promise<T>;
  pendingCount(): number;
  clear(): void;
}

/** 목록·검색 재요청을 합치는 대기 시간. */
export const SEARCH_DEBOUNCE_MS = 250;

export function createSearchRequestCoalescer(): SearchRequestCoalescer {
  const inFlight = new Map<string, Promise<unknown>>();

  return {
    run<T>(key: string, task: () => Promise<T>): Promise<T> {
      const existing = inFlight.get(key);
      if (existing) {
        return existing as Promise<T>;
      }
      const next = task().then(
        (value) => {
          if (inFlight.get(key) === next) {
            inFlight.delete(key);
          }
          return value;
        },
        (error: unknown) => {
          if (inFlight.get(key) === next) {
            inFlight.delete(key);
          }
          throw error;
        },
      );
      inFlight.set(key, next);
      return next;
    },
    pendingCount(): number {
      return inFlight.size;
    },
    clear(): void {
      inFlight.clear();
    },
  };
}
