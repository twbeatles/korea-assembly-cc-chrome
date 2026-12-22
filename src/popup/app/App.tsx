import { useEffect, useState } from "react";

import {
  ASSEMBLY_HOSTS,
  POPUP_PORT_NAME,
  isSupportedAssemblySiteUrl,
} from "../../shared/constants";
import {
  addTabActivatedListener,
  addTabRemovedListener,
  addTabUpdatedListener,
  connectToTab,
  createTab,
  queryActiveTab,
  removeTabActivatedListener,
  removeTabRemovedListener,
  removeTabUpdatedListener,
  sendRuntimeMessage,
} from "../../shared/chrome-api";
import type {
  ContentToPopupMessage,
  PopupToContentMessage,
  StatusSnapshot,
} from "../../shared/message-types";
import { getCaptureStatusLabel, UI_TEXT } from "../../shared/ui-labels";
import { getSettings } from "../../storage/settings-store";
import type { AssemblyPreset } from "../../storage/types";
import { formatEntryTime, getCaptureModeBadge } from "./helpers";
import { useFollowLatest } from "./useFollowLatest";

type AppSurface = "popup" | "sidepanel";

interface AppProps {
  surface?: AppSurface;
}

type PopupFeedback = {
  message: string;
  tone: "success" | "error" | "info";
};

export default function App({ surface = "popup" }: AppProps) {
  const [snapshot, setSnapshot] = useState<StatusSnapshot | null>(null);
  const [statusMessage, setStatusMessage] =
    useState("현재 페이지를 확인하고 있습니다.");
  const [feedback, setFeedback] = useState<PopupFeedback | null>(null);
  const [tabReady, setTabReady] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [requiresReload, setRequiresReload] = useState(false);
  const [port, setPort] = useState<chrome.runtime.Port | null>(null);
  const [currentTabId, setCurrentTabId] = useState<number | null>(null);
  const [presets, setPresets] = useState<AssemblyPreset[]>([]);
  const [autoScroll, setAutoScroll] = useState(true);
  const hasPersistableContent = Boolean(snapshot?.hasPersistableContent);
  const captureReady = Boolean(snapshot?.connected);

  const showFeedback = (
    message: string,
    tone: PopupFeedback["tone"] = "info",
  ): void => {
    setFeedback({ message, tone });
  };

  useEffect(() => {
    if (!feedback) {
      return;
    }

    const timeoutId = window.setTimeout(() => setFeedback(null), 3600);
    return () => window.clearTimeout(timeoutId);
  }, [feedback]);

  useEffect(() => {
    void getSettings()
      .then((settings) => {
        setPresets(settings.presets ?? []);
        setAutoScroll(settings.autoScroll !== false);
      })
      .catch(() => setPresets([]));

    let active = true;
    let reconnectTimer: number | null = null;
    let reconnectAttempt = 0;
    let connecting = false;
    let currentPort: chrome.runtime.Port | null = null;
    let currentTabIdValue: number | null = null;
    let pendingReconnectMessage: string | null = null;

    const clearReconnectTimer = (): void => {
      if (reconnectTimer !== null) {
        window.clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    const disconnectCurrentPort = (): void => {
      if (!currentPort) {
        return;
      }

      const portToDisconnect = currentPort;
      currentPort = null;
      setPort(null);
      portToDisconnect.disconnect();
    };

    const scheduleReconnect = (message: string, immediate = false): void => {
      if (!active) {
        return;
      }

      setStatusMessage(message);
      clearReconnectTimer();
      const delay = immediate ? 0 : Math.min(5000, 500 * 2 ** reconnectAttempt);
      reconnectAttempt = immediate ? 0 : reconnectAttempt + 1;
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, delay);
    };

    const reconnectToActiveTab = (message: string): void => {
      if (!active) {
        return;
      }

      if (connecting) {
        pendingReconnectMessage = message;
        return;
      }

      disconnectCurrentPort();
      setTabReady(false);
      setRequiresReload(false);
      scheduleReconnect(message, true);
    };

    const connect = async (): Promise<void> => {
      if (!active || connecting || currentPort) {
        return;
      }
      connecting = true;

      try {
        const tab = await queryActiveTab();
        if (!active) {
          return;
        }

        if (!tab?.id || !tab.url) {
          currentTabIdValue = null;
          setCurrentTabId(null);
          setSnapshot(null);
          setTabReady(false);
          setUnsupported(false);
          scheduleReconnect(
            "현재 탭 정보를 읽지 못했습니다. 자동으로 다시 연결을 시도합니다.",
          );
          return;
        }

        // 사이드 패널은 탭을 옮겨도 계속 떠 있다. 이전 탭의 회의 내용이
        // 현재 탭의 것처럼 남지 않게 비운다.
        if (tab.id !== currentTabIdValue) {
          setSnapshot(null);
        }
        currentTabIdValue = tab.id;
        setCurrentTabId(tab.id);
        if (!isSupportedAssemblySiteUrl(tab.url)) {
          setSnapshot(null);
          setUnsupported(true);
          setTabReady(false);
          setRequiresReload(false);
          clearReconnectTimer();
          setStatusMessage("국회 의사중계 사이트에서만 사용할 수 있습니다.");
          return;
        }

        setUnsupported(false);

        const ensure = await sendRuntimeMessage({
          type: "ENSURE_CONTENT_SCRIPT",
          tabId: tab.id,
          url: tab.url,
        });
        if (!active) {
          return;
        }

        if (!ensure.ok) {
          setTabReady(false);
          scheduleReconnect(`${ensure.error} 자동으로 다시 연결을 시도합니다.`);
          return;
        }

        setRequiresReload(Boolean(ensure.requiresReload));
        if (!ensure.ready) {
          setTabReady(false);
          scheduleReconnect(
            "현재 탭과 아직 연결되지 않았습니다. 자동으로 다시 연결을 시도합니다.",
          );
          return;
        }

        reconnectAttempt = 0;
        clearReconnectTimer();
        const nextPort = connectToTab(tab.id, 0, POPUP_PORT_NAME);
        currentPort = nextPort;
        setPort(nextPort);

        const onMessage = (message: ContentToPopupMessage): void => {
          if (!active) {
            return;
          }

          switch (message.type) {
            case "CAPTURE_STATUS":
              setSnapshot(() => ({
                connected: message.payload.connected,
                requiresReload: message.payload.requiresReload,
                status: message.payload.status,
                sessionId: message.payload.sessionId,
                title: message.payload.title,
                committeeName: message.payload.committeeName,
                sourceUrl: message.payload.sourceUrl,
                subtitleCount: message.payload.subtitleCount,
                charCount: message.payload.charCount,
                previewText: message.payload.previewText,
                recentEntries: message.payload.recentEntries,
                startedAt: message.payload.startedAt,
                endedAt: message.payload.endedAt,
                updatedAt: message.payload.updatedAt,
                lastPersistedAt: message.payload.lastPersistedAt,
                observerActive: message.payload.observerActive,
                currentSelector: message.payload.currentSelector,
                currentFramePath: message.payload.currentFramePath,
                diagnostics: message.payload.diagnostics,
                hasPersistableContent: message.payload.hasPersistableContent,
              }));
              setTabReady(true);
              setStatusMessage(
                message.payload.connected
                  ? "페이지 확장판과 연결했습니다."
                  : "국회 의사중계 메인 페이지에 연결했습니다. 플레이어 페이지로 이동하면 수집을 시작할 수 있습니다.",
              );
              return;
            case "PREVIEW_UPDATE":
              setSnapshot((current) =>
                current
                  ? {
                      ...current,
                      previewText: message.payload.previewText,
                      recentEntries: message.payload.recentEntries,
                      hasPersistableContent:
                        message.payload.hasPersistableContent,
                    }
                  : current,
              );
              return;
            case "SESSION_STATS":
              setSnapshot((current) =>
                current
                  ? {
                      ...current,
                      subtitleCount: message.payload.subtitleCount,
                      charCount: message.payload.charCount,
                      hasPersistableContent:
                        message.payload.hasPersistableContent,
                    }
                  : current,
              );
              return;
            case "ERROR":
              showFeedback(message.message, "error");
              return;
            case "POPUP_FEEDBACK":
              showFeedback(message.payload.message, "success");
              return;
          }
        };

        const onDisconnect = (): void => {
          if (currentPort !== nextPort) {
            return;
          }
          const disconnectReason = chrome.runtime.lastError?.message;
          if (!active) {
            return;
          }
          currentPort = null;
          setPort(null);
          setTabReady(false);
          setRequiresReload(true);
          scheduleReconnect(
            disconnectReason?.includes("Receiving end does not exist")
              ? "현재 탭과의 연결이 없습니다. 자동으로 다시 연결을 시도합니다."
              : disconnectReason ||
                  "연결이 끊겼습니다. 자동으로 다시 연결을 시도합니다.",
          );
        };

        nextPort.onMessage.addListener(onMessage);
        nextPort.onDisconnect.addListener(onDisconnect);
        nextPort.postMessage({
          type: "GET_STATUS",
        } satisfies PopupToContentMessage);
      } catch (error: unknown) {
        if (!active) {
          return;
        }

        const baseMessage =
          error instanceof Error
            ? error.message
            : "팝업을 준비하지 못했습니다.";
        scheduleReconnect(`${baseMessage} 자동으로 다시 연결을 시도합니다.`);
      } finally {
        connecting = false;
        if (pendingReconnectMessage) {
          const nextMessage = pendingReconnectMessage;
          pendingReconnectMessage = null;
          reconnectToActiveTab(nextMessage);
        }
      }
    };

    const handleTabActivated = (): void => {
      reconnectToActiveTab("현재 창의 활성 탭으로 다시 연결하고 있습니다.");
    };

    const handleTabUpdated = (
      _tabId: number,
      changeInfo: chrome.tabs.OnUpdatedInfo,
      tab: chrome.tabs.Tab,
    ): void => {
      if (!tab.active || (!changeInfo.status && !changeInfo.url)) {
        return;
      }

      reconnectToActiveTab("현재 창의 활성 탭 정보를 다시 확인하고 있습니다.");
    };

    const handleTabRemoved = (tabId: number): void => {
      if (tabId !== currentTabIdValue) {
        return;
      }

      reconnectToActiveTab(
        "현재 탭이 닫혀 활성 탭으로 다시 연결하고 있습니다.",
      );
    };

    addTabActivatedListener(handleTabActivated);
    addTabUpdatedListener(handleTabUpdated);
    addTabRemovedListener(handleTabRemoved);
    void connect();

    return () => {
      active = false;
      clearReconnectTimer();
      removeTabActivatedListener(handleTabActivated);
      removeTabUpdatedListener(handleTabUpdated);
      removeTabRemovedListener(handleTabRemoved);
      disconnectCurrentPort();
      setPort(null);
    };
  }, []);

  const sendCommand = (message: PopupToContentMessage, label: string): void => {
    if (!port) {
      showFeedback("현재 페이지와 아직 연결되지 않았습니다.", "error");
      return;
    }

    showFeedback(label);
    port.postMessage(message);
  };

  const openHistory = async (): Promise<void> => {
    try {
      const response = await sendRuntimeMessage({ type: "OPEN_HISTORY_PAGE" });
      if (!response.ok) {
        showFeedback(response.error, "error");
        return;
      }
      showFeedback("저장된 기록 화면을 열었습니다.", "success");
    } catch (error) {
      showFeedback(
        error instanceof Error
          ? error.message
          : "저장된 기록 화면을 열지 못했습니다.",
        "error",
      );
    }
  };

  const openOptions = async (): Promise<void> => {
    try {
      const response = await sendRuntimeMessage({ type: "OPEN_OPTIONS_PAGE" });
      if (!response.ok) {
        showFeedback(response.error, "error");
        return;
      }
      showFeedback("환경 설정 화면을 열었습니다.", "success");
    } catch (error) {
      showFeedback(
        error instanceof Error
          ? error.message
          : "환경 설정 화면을 열지 못했습니다.",
        "error",
      );
    }
  };

  const openDiagnostics = async (): Promise<void> => {
    try {
      const response = await sendRuntimeMessage({
        type: "OPEN_DIAGNOSTICS_PAGE",
        tabId: currentTabId ?? undefined,
      });
      if (!response.ok) {
        showFeedback(response.error, "error");
        return;
      }
      showFeedback("상태 확인 화면을 열었습니다.", "success");
    } catch (error) {
      showFeedback(
        error instanceof Error
          ? error.message
          : "상태 확인 화면을 열지 못했습니다.",
        "error",
      );
    }
  };

  const openSidePanel = async (): Promise<void> => {
    try {
      const response = await sendRuntimeMessage({
        type: "OPEN_SIDE_PANEL",
        tabId: currentTabId ?? undefined,
      });
      showFeedback(
        response.ok ? "브라우저 사이드 패널을 열었습니다." : response.error,
        response.ok ? "success" : "error",
      );
    } catch (error) {
      showFeedback(
        error instanceof Error
          ? error.message
          : "사이드 패널을 열지 못했습니다.",
        "error",
      );
    }
  };

  const openAssemblySite = async (): Promise<void> => {
    try {
      await createTab(`${ASSEMBLY_HOSTS[0]}main/`);
    } catch (error) {
      showFeedback(
        error instanceof Error
          ? error.message
          : "국회 의사중계 페이지를 열지 못했습니다.",
        "error",
      );
    }
  };

  const openPreset = async (preset: AssemblyPreset): Promise<void> => {
    try {
      await createTab(preset.url);
      showFeedback(`${preset.name} 페이지를 열었습니다.`, "success");
    } catch (error) {
      showFeedback(
        error instanceof Error
          ? error.message
          : "프리셋 페이지를 열지 못했습니다.",
        "error",
      );
    }
  };

  const subtitleCount = snapshot?.subtitleCount ?? 0;
  const charCount = snapshot?.charCount ?? 0;
  const isRunning = snapshot?.status === "running";
  const isSidePanel = surface === "sidepanel";
  const recentEntries = snapshot?.recentEntries ?? [];
  const sidePanelShownCount = recentEntries.length;
  const latestEntry = recentEntries.at(-1);
  const { listRef, showJump, onScroll, jumpToLatest } = useFollowLatest(
    latestEntry ? `${latestEntry.id}|${latestEntry.text}` : "",
    autoScroll,
  );

  const meetingName = snapshot?.committeeName || snapshot?.title || "";
  const openInPagePanelButton = (
    <button
      className={isSidePanel ? "ghost" : "secondary"}
      onClick={() =>
        sendCommand(
          { type: "OPEN_INPAGE_PANEL" },
          "페이지 패널 상태를 확인합니다.",
        )
      }
      disabled={!tabReady}
    >
      {UI_TEXT.openPanel}
    </button>
  );
  const saveButtons = (
    <div className="save-open-row">
      <button
        className="secondary"
        onClick={() =>
          sendCommand({ type: "SAVE_SESSION" }, "현재 세션을 저장합니다.")
        }
        disabled={!tabReady || !hasPersistableContent}
      >
        {UI_TEXT.saveSession}
      </button>
      {isSidePanel ? (
        <button
          className="secondary"
          onClick={() =>
            sendCommand(
              { type: "EXPORT_REQUEST", format: "txt" },
              "TXT 파일 저장을 요청했습니다.",
            )
          }
          disabled={!tabReady || !hasPersistableContent}
        >
          TXT 저장
        </button>
      ) : (
        openInPagePanelButton
      )}
    </div>
  );

  return (
    <div className={`popup-shell${isSidePanel ? " sidepanel-shell" : ""}`}>
      <header className="popup-header">
        <h1>{UI_TEXT.appName}</h1>
        <span className={`status-badge ${snapshot?.status ?? "idle"}`}>
          {snapshot ? getCaptureStatusLabel(snapshot.status) : "연결 전"}
        </span>
      </header>

      <section className="summary">
        {meetingName ? (
          <strong className="meeting-name">{meetingName}</strong>
        ) : null}
        <div className="stat-row" role="group" aria-label="현재 수집 요약">
          <span className="stat-value">
            {subtitleCount.toLocaleString("ko-KR")}문장
          </span>
          <span className="stat-value">
            {charCount.toLocaleString("ko-KR")}자
          </span>
          {snapshot?.lastPersistedAt ? (
            <span>저장 {formatEntryTime(snapshot.lastPersistedAt)}</span>
          ) : null}
        </div>
        <div
          className={`status-line${unsupported ? " unsupported" : ""}${
            isSidePanel && tabReady && captureReady ? " visually-hidden" : ""
          }`}
          role="status"
          aria-live="polite"
        >
          {statusMessage}
        </div>
        {unsupported ? (
          <button onClick={() => void openAssemblySite()}>
            국회 의사중계 열기
          </button>
        ) : null}
        {feedback ? (
          <div
            className={`feedback-toast ${feedback.tone}`}
            role="status"
            aria-live="polite"
          >
            {feedback.message}
          </div>
        ) : null}
        {requiresReload ? (
          <div className="warning-box">
            확장 설치 전부터 열려 있던 탭이면 새로고침이 필요할 수 있습니다.
          </div>
        ) : null}
        {!isSidePanel && snapshot?.previewText ? (
          <div className="preview-block">
            <span className="preview-label">최근 자막</span>
            <p className="preview-text">{snapshot.previewText}</p>
          </div>
        ) : null}
      </section>

      {isSidePanel ? (
        <section className="sidepanel-subtitle-panel">
          <div className="subtitle-section-header">
            <h2>{UI_TEXT.screenSubtitles}</h2>
            <div className="subtitle-section-meta">
              {snapshot && snapshot.diagnostics.captureMode !== "structured" ? (
                <span className="mode-badge">
                  {getCaptureModeBadge(snapshot)}
                </span>
              ) : null}
              {subtitleCount > sidePanelShownCount ? (
                <span className="section-count">
                  최근 {sidePanelShownCount.toLocaleString("ko-KR")}줄 표시
                </span>
              ) : null}
            </div>
          </div>

          <div className="sidepanel-subtitle-shell">
            <div
              className="sidepanel-subtitle-list"
              ref={listRef}
              onScroll={onScroll}
              role="log"
              aria-live="polite"
              aria-relevant="additions text"
            >
              {recentEntries.length ? (
                recentEntries.map((entry) => (
                  <article className="sidepanel-subtitle-row" key={entry.id}>
                    <time dateTime={entry.timestamp}>
                      {formatEntryTime(entry.timestamp)}
                    </time>
                    <p>{entry.text}</p>
                  </article>
                ))
              ) : (
                <p className="empty-text">
                  {isRunning
                    ? "자막을 기다리고 있습니다. 발언이 시작되면 여기에 쌓입니다."
                    : captureReady
                      ? "'수집 시작'을 누르면 자막이 여기에 쌓입니다."
                      : "중계 플레이어를 열면 자막을 모을 수 있습니다."}
                </p>
              )}
            </div>
            {showJump ? (
              <button
                className="scroll-jump"
                onClick={jumpToLatest}
                aria-label="수집된 자막 맨 아래로 이동"
              >
                <svg
                  viewBox="0 0 16 16"
                  width="16"
                  height="16"
                  aria-hidden="true"
                >
                  <path
                    d="M8 3v10M3.5 8.5 8 13l4.5-4.5"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.75"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </button>
            ) : null}
          </div>

          {isRunning && snapshot?.previewText ? (
            <div className="preview-block">
              <span className="preview-label">{UI_TEXT.livePreview}</span>
              <p className="preview-text">{snapshot.previewText}</p>
            </div>
          ) : null}
        </section>
      ) : null}

      <section className="actions">
        {isRunning ? (
          <button
            className="capture-btn stop"
            onClick={() =>
              sendCommand({ type: "STOP_CAPTURE" }, "현재 수집을 종료합니다.")
            }
            disabled={!tabReady}
          >
            {UI_TEXT.stopCapture}
          </button>
        ) : (
          <button
            className="capture-btn"
            onClick={() =>
              sendCommand(
                { type: "START_CAPTURE" },
                "현재 탭에서 수집을 시작합니다.",
              )
            }
            disabled={!tabReady || !captureReady}
          >
            {UI_TEXT.startCapture}
          </button>
        )}
        {saveButtons}
        {presets.length ? (
          <div className="preset-row" aria-label="즐겨 찾는 페이지">
            {presets.slice(0, 4).map((preset) => (
              <button
                className="secondary"
                key={preset.id}
                onClick={() => void openPreset(preset)}
              >
                {preset.name}
              </button>
            ))}
          </div>
        ) : null}
        <nav className="nav-actions" aria-label="다른 화면 열기">
          <button className="ghost" onClick={() => void openHistory()}>
            {UI_TEXT.openHistory}
          </button>
          <button className="ghost" onClick={() => void openOptions()}>
            {UI_TEXT.openOptions}
          </button>
          <button className="ghost" onClick={() => void openDiagnostics()}>
            {UI_TEXT.openDiagnostics}
          </button>
          {!isSidePanel ? (
            <button className="ghost" onClick={() => void openSidePanel()}>
              사이드 패널
            </button>
          ) : (
            openInPagePanelButton
          )}
        </nav>
      </section>
    </div>
  );
}
