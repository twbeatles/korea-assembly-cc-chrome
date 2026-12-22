import { useCallback, useEffect, useRef, useState } from "react";

import {
  isScrollNearBottom,
  scrollToBottom,
} from "../../content/inpage-panel/scroll";

/**
 * 새 자막을 따라가는 목록 스크롤. 페이지 안 패널과 같은 규칙을 쓴다:
 * 사용자가 직접 위로 올렸을 때만 멈추고, 바닥으로 돌아오면 다시 따라간다.
 */
export function useFollowLatest(
  latestKey: string,
  enabled: boolean,
): {
  listRef: React.RefObject<HTMLDivElement | null>;
  showJump: boolean;
  onScroll: () => void;
  jumpToLatest: () => void;
} {
  const listRef = useRef<HTMLDivElement>(null);
  const followingRef = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const settle = useCallback((): void => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    if (enabled && followingRef.current) {
      scrollToBottom(list);
    }
    setShowJump(!isScrollNearBottom(list));
  }, [enabled]);

  useEffect(() => {
    settle();
  }, [latestKey, settle]);

  useEffect(() => {
    const list = listRef.current;
    if (!list || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(settle);
    observer.observe(list);
    return () => observer.disconnect();
  }, [settle]);

  const onScroll = (): void => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    followingRef.current = isScrollNearBottom(list);
    setShowJump(!followingRef.current);
  };

  const jumpToLatest = (): void => {
    const list = listRef.current;
    if (!list) {
      return;
    }
    followingRef.current = true;
    scrollToBottom(list);
    setShowJump(false);
  };

  return { listRef, showJump, onScroll, jumpToLatest };
}
