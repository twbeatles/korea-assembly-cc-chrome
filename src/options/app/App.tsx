import { type KeyboardEvent, useEffect, useState } from "react";

import { confirmDestructiveAction } from "../../shared/accessible-confirm";

import {
  POPUP_PORT_NAME,
  SESSION_SEGMENT_PRESETS,
  isSupportedAssemblyUrl,
} from "../../shared/constants";
import {
  addTabActivatedListener,
  addTabRemovedListener,
  addTabUpdatedListener,
  connectToTab,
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
import { getCaptureStatusLabel } from "../../shared/ui-labels";
import {
  createEmptyPersistReplayDiagnostics,
  listQueuedExitPersistRecords,
  readPersistReplayDiagnostics,
} from "../../storage/persist-recovery";
import {
  getSettings,
  resetSettings,
  saveSettings,
} from "../../storage/settings-store";
import type {
  AssemblyPreset,
  ExtensionSettings,
  PersistReplayDiagnostics,
  SegmentPreset,
} from "../../storage/types";
import { createPrefixedRandomToken } from "../../shared/random-token";
import { validateFilenamePattern } from "../../shared/filename-pattern";
import {
  EMPTY_PRESET_DRAFT,
  NUMBER_FIELDS,
  SETTINGS_DEFAULT_MESSAGE,
  buildNumberDraftState,
  getCaptureModeSummary,
  getInitialDiagnosticsTabId,
  getInitialView,
  mergeSnapshot,
  resolveDiagnosticsTab,
  updateUrl,
  validateNumberDraft,
  type NumberDraftState,
  type NumberField,
  type NumberFieldErrorState,
  type OptionsView,
} from "./settings-helpers";
import { SettingsView } from "./SettingsView";

export default function App() {
  const [settings, setSettings] = useState<ExtensionSettings | null>(null);
  const [savedSettings, setSavedSettings] = useState<ExtensionSettings | null>(
    null,
  );
  const [numberDrafts, setNumberDrafts] = useState<NumberDraftState | null>(
    null,
  );
  const [isSaving, setIsSaving] = useState(false);
  const [numberFieldErrors, setNumberFieldErrors] =
    useState<NumberFieldErrorState>({});
  const [filenamePatternError, setFilenamePatternError] = useState<
    string | undefined
  >(undefined);
  const [message, setMessage] = useState("설정을 불러오는 중입니다.");
  const [messageIsError, setMessageIsError] = useState(false);

  /** 저장 막대에 표시할 결과. 편집을 이어 가면 기본 안내로 돌아간다. */
  const showResult = (text: string, isError = false): void => {
    setMessage(text);
    setMessageIsError(isError);
  };
  const [presetDraft, setPresetDraft] = useState(EMPTY_PRESET_DRAFT);
  const [view, setView] = useState<OptionsView>(getInitialView);
  const [diagnosticsTabId] = useState<number | null>(
    getInitialDiagnosticsTabId,
  );
  const [diagnosticsReloadToken, setDiagnosticsReloadToken] = useState(0);
  const [snapshot, setSnapshot] = useState<StatusSnapshot | null>(null);
  const [persistReplayDiagnostics, setPersistReplayDiagnostics] =
    useState<PersistReplayDiagnostics>(createEmptyPersistReplayDiagnostics());
  const [queuedExitCount, setQueuedExitCount] = useState<number | null>(null);
  const [queuedExitSessionIds, setQueuedExitSessionIds] = useState<
    string[] | null
  >(null);
  const [isRetryingReplay, setIsRetryingReplay] = useState(false);
  const [replayRetryMessage, setReplayRetryMessage] = useState<string | null>(
    null,
  );
  const [diagnosticsMessage, setDiagnosticsMessage] = useState(
    "현재 탭의 수집 상태를 확인하고 있습니다.",
  );
  const [tabReady, setTabReady] = useState(false);
  const [unsupported, setUnsupported] = useState(false);
  const [requiresReload, setRequiresReload] = useState(false);

  const diagnosticsErrorRows = [
    {
      label: "임시 저장 오류",
      value: persistReplayDiagnostics.lastQueueWriteError || "-",
    },
    {
      label: "이전 기록 복구 오류",
      value: persistReplayDiagnostics.lastReplayError || "-",
    },
    {
      label: "이전 수집 정리 오류",
      value: persistReplayDiagnostics.lastCleanupError || "-",
    },
    {
      label: "페이지 종료 저장 오류",
      value: persistReplayDiagnostics.lastPageExitPersistError || "-",
    },
    {
      label: "최근 오류",
      value: persistReplayDiagnostics.lastError || "-",
    },
  ];
  // 진단 목록은 replay 때만 정리되므로, 이미 큐에서 사라진 항목은 표시에서 뺀다.
  const visibleDeadLetterSessionIds =
    queuedExitSessionIds === null
      ? persistReplayDiagnostics.lastReplayDeadLetterSessionIds
      : persistReplayDiagnostics.lastReplayDeadLetterSessionIds.filter((id) =>
          queuedExitSessionIds.includes(id),
        );
  const visibleDiagnosticsErrors = diagnosticsErrorRows.filter(
    (row) => row.value !== "-",
  );

  useEffect(() => {
    void getSettings()
      .then((data) => {
        setSettings(data);
        setSavedSettings(data);
        setNumberDrafts(buildNumberDraftState(data));
        setNumberFieldErrors({});
        setFilenamePatternError(undefined);
        setMessage(SETTINGS_DEFAULT_MESSAGE);
      })
      .catch((error: unknown) => {
        setMessage(
          error instanceof Error ? error.message : "설정을 읽지 못했습니다.",
        );
      });
  }, []);

  useEffect(() => {
    if (view !== "diagnostics") {
      return;
    }

    let active = true;
    void readPersistReplayDiagnostics()
      .then((diagnostics) => {
        if (!active) {
          return;
        }
        setPersistReplayDiagnostics(diagnostics);
      })
      .catch(() => {
        if (!active) {
          return;
        }
        setPersistReplayDiagnostics(createEmptyPersistReplayDiagnostics());
      });
    void listQueuedExitPersistRecords()
      .then((records) => {
        if (!active) {
          return;
        }
        setQueuedExitCount(records.length);
        setQueuedExitSessionIds(records.map((record) => record.sessionId));
      })
      .catch(() => {
        if (!active) {
          return;
        }
        setQueuedExitCount(null);
        setQueuedExitSessionIds(null);
      });

    return () => {
      active = false;
    };
  }, [diagnosticsReloadToken, view]);

  useEffect(() => {
    if (view !== "diagnostics") {
      return;
    }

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
      portToDisconnect.disconnect();
    };

    const scheduleReconnect = (
      nextMessage: string,
      immediate = false,
    ): void => {
      if (!active) {
        return;
      }

      setDiagnosticsMessage(nextMessage);
      clearReconnectTimer();
      const delay = immediate ? 0 : Math.min(5000, 500 * 2 ** reconnectAttempt);
      reconnectAttempt = immediate ? 0 : reconnectAttempt + 1;
      reconnectTimer = window.setTimeout(() => {
        void connect();
      }, delay);
    };

    const reconnectDiagnostics = (message: string): void => {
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
        const tab = await resolveDiagnosticsTab(diagnosticsTabId);
        if (!active) {
          return;
        }

        if (!tab?.id || !tab.url) {
          currentTabIdValue = null;
          setSnapshot(null);
          setUnsupported(false);
          setTabReady(false);
          setRequiresReload(false);
          clearReconnectTimer();
          setDiagnosticsMessage(
            "상태를 확인할 국회 의사중계 탭을 찾지 못했습니다. 해당 탭에서 다시 열어주세요.",
          );
          return;
        }

        currentTabIdValue = tab.id;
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

        const onMessage = (nextMessage: ContentToPopupMessage): void => {
          if (!active) {
            return;
          }

          switch (nextMessage.type) {
            case "ERROR":
              setDiagnosticsMessage(nextMessage.message);
              return;
            case "CAPTURE_STATUS":
            case "PREVIEW_UPDATE":
            case "SESSION_STATS":
              setSnapshot((current) => mergeSnapshot(current, nextMessage));
              if (nextMessage.type === "CAPTURE_STATUS") {
                setTabReady(true);
                setDiagnosticsMessage(
                  nextMessage.payload.connected
                    ? "현재 탭의 상태를 불러왔습니다."
                    : "국회 의사중계 메인 페이지에는 연결됐지만, 현재 탭은 자막 수집용 플레이어가 아닙니다.",
                );
              }
              return;
            case "POPUP_FEEDBACK":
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
          type: "GET_DIAGNOSTICS_STATUS",
        } satisfies PopupToContentMessage);
      } catch (error: unknown) {
        if (!active) {
          return;
        }

        const baseMessage =
          error instanceof Error
            ? error.message
            : "현재 탭의 상태를 준비하지 못했습니다.";
        scheduleReconnect(`${baseMessage} 자동으로 다시 연결을 시도합니다.`);
      } finally {
        connecting = false;
        if (pendingReconnectMessage) {
          const nextMessage = pendingReconnectMessage;
          pendingReconnectMessage = null;
          reconnectDiagnostics(nextMessage);
        }
      }
    };

    const handleTabActivated = (): void => {
      if (typeof diagnosticsTabId === "number") {
        reconnectDiagnostics("선택한 탭 상태를 다시 확인하고 있습니다.");
        return;
      }

      reconnectDiagnostics("현재 창의 활성 탭 상태를 다시 확인하고 있습니다.");
    };

    const handleTabUpdated = (
      _tabId: number,
      changeInfo: chrome.tabs.OnUpdatedInfo,
      tab: chrome.tabs.Tab,
    ): void => {
      if (!changeInfo.status && !changeInfo.url) {
        return;
      }

      if (typeof diagnosticsTabId === "number") {
        if (typeof tab.id !== "number" || tab.id !== diagnosticsTabId) {
          return;
        }
        reconnectDiagnostics("지정한 탭 상태가 바뀌어 다시 확인하고 있습니다.");
        return;
      }

      if (!tab.active) {
        return;
      }

      reconnectDiagnostics(
        "현재 창의 활성 탭 상태가 바뀌어 다시 확인하고 있습니다.",
      );
    };

    const handleTabRemoved = (tabId: number): void => {
      if (typeof diagnosticsTabId === "number") {
        if (tabId !== diagnosticsTabId) {
          return;
        }
        reconnectDiagnostics(
          "지정한 탭이 닫혀 다른 국회 의사중계 탭을 찾고 있습니다.",
        );
        return;
      }

      if (tabId !== currentTabIdValue) {
        return;
      }

      reconnectDiagnostics(
        "현재 확인 대상 탭이 닫혀 다른 국회 의사중계 탭을 찾고 있습니다.",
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
    };
  }, [diagnosticsReloadToken, diagnosticsTabId, view]);

  const hasNumberFieldErrors = Object.values(numberFieldErrors).some(Boolean);
  const hasFieldErrors = hasNumberFieldErrors || Boolean(filenamePatternError);
  const isDirty = Boolean(
    settings &&
    savedSettings &&
    JSON.stringify(settings) !== JSON.stringify(savedSettings),
  );

  const updateField = <K extends keyof ExtensionSettings>(
    key: K,
    value: ExtensionSettings[K],
  ): void => {
    showResult(SETTINGS_DEFAULT_MESSAGE);
    setSettings((current) =>
      current ? { ...current, [key]: value } : current,
    );
  };

  const handlePresetDraftChange = <K extends keyof typeof EMPTY_PRESET_DRAFT>(
    key: K,
    value: (typeof EMPTY_PRESET_DRAFT)[K],
  ): void => {
    setPresetDraft((current) => ({ ...current, [key]: value }));
  };

  const handleAddPreset = (): void => {
    if (!settings) {
      return;
    }
    const name = presetDraft.name.trim();
    const url = presetDraft.url.trim();
    if (!name || !url || !isSupportedAssemblyUrl(url)) {
      showResult(
        "프리셋 이름과 지원되는 국회 플레이어 URL을 입력하세요.",
        true,
      );
      return;
    }
    if ((settings.presets ?? []).some((preset) => preset.url === url)) {
      showResult("이미 같은 URL의 프리셋이 있습니다.", true);
      return;
    }
    updateField("presets", [
      ...(settings.presets ?? []),
      {
        ...presetDraft,
        id: createPrefixedRandomToken("preset"),
        name,
        url,
        committeeName: presetDraft.committeeName.trim(),
      },
    ]);
    setPresetDraft(EMPTY_PRESET_DRAFT);
    showResult("프리셋을 추가했습니다. 저장을 눌러 확정하세요.");
  };

  const handleUpdatePreset = <K extends keyof AssemblyPreset>(
    presetId: string,
    key: K,
    value: AssemblyPreset[K],
  ): void => {
    if (!settings) {
      return;
    }
    const nextPresets = (settings.presets ?? []).map((preset) =>
      preset.id === presetId ? { ...preset, [key]: value } : preset,
    );
    updateField("presets", nextPresets);
  };

  const handleRemovePreset = (presetId: string): void => {
    if (!settings) {
      return;
    }
    updateField(
      "presets",
      (settings.presets ?? []).filter((preset) => preset.id !== presetId),
    );
  };

  const handleNumberDraftChange = (field: NumberField, value: string): void => {
    showResult(SETTINGS_DEFAULT_MESSAGE);
    setNumberDrafts((current) =>
      current
        ? {
            ...current,
            [field]: value,
          }
        : current,
    );

    // 입력 중에는 기존 오류만 지우고, 검증은 blur/submit 에 한다.
    setNumberFieldErrors((current) => {
      if (!current[field]) {
        return current;
      }
      const nextState = { ...current };
      delete nextState[field];
      return nextState;
    });

    if (!validateNumberDraft(field, value)) {
      setSettings((current) =>
        current
          ? {
              ...current,
              [field]: Number(value),
              ...(field === "maxEntriesPerSegment" ||
              field === "maxCharsPerSegment" ||
              field === "maxSegmentDurationMinutes"
                ? { segmentPreset: "custom" as SegmentPreset }
                : {}),
            }
          : current,
      );
    }
  };

  const handleNumberDraftBlur = (field: NumberField): void => {
    if (!numberDrafts) {
      return;
    }
    const error = validateNumberDraft(field, numberDrafts[field]);
    setNumberFieldErrors((current) => {
      if (!error) {
        if (!current[field]) {
          return current;
        }
        const nextState = { ...current };
        delete nextState[field];
        return nextState;
      }
      return {
        ...current,
        [field]: error,
      };
    });
  };

  const handleSegmentPresetChange = (preset: SegmentPreset): void => {
    if (preset === "custom") {
      updateField("segmentPreset", preset);
      return;
    }

    showResult(SETTINGS_DEFAULT_MESSAGE);
    const thresholds = SESSION_SEGMENT_PRESETS[preset];
    setSettings((current) =>
      current
        ? {
            ...current,
            segmentPreset: preset,
            ...thresholds,
          }
        : current,
    );
    setNumberDrafts((current) =>
      current
        ? {
            ...current,
            maxEntriesPerSegment: String(thresholds.maxEntriesPerSegment),
            maxCharsPerSegment: String(thresholds.maxCharsPerSegment),
            maxSegmentDurationMinutes: String(
              thresholds.maxSegmentDurationMinutes,
            ),
          }
        : current,
    );
    setNumberFieldErrors((current) => {
      const next = { ...current };
      delete next.maxEntriesPerSegment;
      delete next.maxCharsPerSegment;
      delete next.maxSegmentDurationMinutes;
      return next;
    });
  };

  const handleSave = async (): Promise<void> => {
    if (!settings || !numberDrafts || isSaving) {
      return;
    }
    // Final gatekeeper: blur 를 거치지 않은 드래프트까지 submit 시점에 검증한다.
    const draftErrors: NumberFieldErrorState = {};
    for (const field of NUMBER_FIELDS) {
      const error = validateNumberDraft(field, numberDrafts[field] ?? "");
      if (error) {
        draftErrors[field] = error;
      }
    }
    const nextFilenameError = validateFilenamePattern(settings.filenamePattern);
    if (Object.keys(draftErrors).length > 0 || nextFilenameError) {
      setNumberFieldErrors(draftErrors);
      setFilenamePatternError(nextFilenameError);
      showResult("잘못된 입력을 먼저 고쳐주세요.", true);
      const firstInvalidField = NUMBER_FIELDS.find(
        (field) => draftErrors[field],
      );
      document
        .getElementById(
          firstInvalidField
            ? `setting-${firstInvalidField}`
            : "setting-filenamePattern",
        )
        ?.focus();
      return;
    }
    if (!isDirty) {
      showResult("저장할 변경사항이 없습니다.");
      return;
    }
    const presetUrls = new Set<string>();
    for (const preset of settings.presets ?? []) {
      const name = preset.name.trim();
      const url = preset.url.trim();
      if (!name || !isSupportedAssemblyUrl(url)) {
        showResult(
          "프리셋 이름과 지원되는 국회 플레이어 URL을 확인하세요.",
          true,
        );
        return;
      }
      if (presetUrls.has(url)) {
        showResult("중복된 프리셋 URL을 하나만 남겨주세요.", true);
        return;
      }
      presetUrls.add(url);
    }

    setIsSaving(true);
    try {
      const patch: Partial<ExtensionSettings> = Object.fromEntries(
        Object.entries(settings).filter(
          ([key, value]) =>
            JSON.stringify(value) !==
            JSON.stringify(savedSettings?.[key as keyof ExtensionSettings]),
        ),
      );
      const next = await saveSettings(patch);
      setSettings(next);
      setSavedSettings(next);
      setNumberDrafts(buildNumberDraftState(next));
      setNumberFieldErrors({});
      setFilenamePatternError(undefined);
      showResult("설정을 저장했습니다.");
    } catch (error: unknown) {
      showResult(
        error instanceof Error ? error.message : "설정을 저장하지 못했습니다.",
        true,
      );
    } finally {
      setIsSaving(false);
    }
  };

  const handleReset = async (): Promise<void> => {
    const confirmed = await confirmDestructiveAction(
      "모든 설정을 기본값으로 되돌리고 저장된 프리셋을 지웁니다. 되돌릴 수 없습니다.",
      {
        title: "기본값으로 되돌리기",
        confirmLabel: "되돌리기",
      },
    );
    if (!confirmed) {
      return;
    }
    try {
      const next = await resetSettings();
      setSettings(next);
      setSavedSettings(next);
      setNumberDrafts(buildNumberDraftState(next));
      setNumberFieldErrors({});
      setFilenamePatternError(undefined);
      showResult("기본값으로 되돌렸습니다.");
    } catch (error: unknown) {
      showResult(
        error instanceof Error
          ? error.message
          : "기본값으로 되돌리지 못했습니다.",
        true,
      );
    }
  };

  const handleViewChange = (nextView: OptionsView): void => {
    setView(nextView);
    updateUrl(nextView, diagnosticsTabId);
  };

  const handleViewKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
      return;
    }
    event.preventDefault();
    const nextView = view === "settings" ? "diagnostics" : "settings";
    handleViewChange(nextView);
    document.getElementById(`options-tab-${nextView}`)?.focus();
  };

  const handleDiagnosticsRefresh = (): void => {
    setSnapshot(null);
    setTabReady(false);
    setUnsupported(false);
    setRequiresReload(false);
    setDiagnosticsMessage("현재 탭의 수집 상태를 다시 확인하고 있습니다.");
    setDiagnosticsReloadToken((current) => current + 1);
  };

  const handleReplayRetry = (): void => {
    if (isRetryingReplay) {
      return;
    }
    setIsRetryingReplay(true);
    setReplayRetryMessage("저장 복구를 다시 시도하고 있습니다.");
    void sendRuntimeMessage({ type: "RETRY_PERSIST_REPLAY" })
      .then((response) => {
        if (response.ok) {
          const summary = response.replaySummary;
          setReplayRetryMessage(
            summary
              ? `복구 재시도 완료: ${summary.replayedCount}건 복구, ${summary.failedCount}건 실패, ${summary.skippedCount}건 건너뜀.`
              : "복구 재시도를 완료했습니다.",
          );
          setDiagnosticsReloadToken((current) => current + 1);
        } else {
          setReplayRetryMessage(
            `복구 재시도에 실패했습니다: ${response.error}`,
          );
        }
      })
      .catch((error: unknown) => {
        setReplayRetryMessage(
          error instanceof Error
            ? `복구 재시도에 실패했습니다: ${error.message}`
            : "복구 재시도에 실패했습니다.",
        );
      })
      .finally(() => {
        setIsRetryingReplay(false);
      });
  };

  if (!settings || !numberDrafts) {
    return (
      <main className="options-shell">
        <p role="status">{message}</p>
      </main>
    );
  }

  return (
    <main className="options-shell">
      <header className="hero">
        <div>
          <h1>{view === "diagnostics" ? "수집 진단" : "환경 설정"}</h1>
          <p className="hero-message">
            {view === "diagnostics"
              ? diagnosticsMessage
              : SETTINGS_DEFAULT_MESSAGE}
          </p>
        </div>
        <div
          className="view-toggle"
          role="tablist"
          aria-label="환경 설정 메뉴"
          onKeyDown={handleViewKeyDown}
        >
          <button
            type="button"
            role="tab"
            id="options-tab-settings"
            aria-controls="options-panel"
            aria-selected={view === "settings"}
            tabIndex={view === "settings" ? 0 : -1}
            className="view-button"
            onClick={() => handleViewChange("settings")}
          >
            설정
          </button>
          <button
            type="button"
            role="tab"
            id="options-tab-diagnostics"
            aria-controls="options-panel"
            aria-selected={view === "diagnostics"}
            tabIndex={view === "diagnostics" ? 0 : -1}
            className="view-button"
            onClick={() => handleViewChange("diagnostics")}
          >
            수집 진단
          </button>
        </div>
      </header>

      <div
        id="options-panel"
        role="tabpanel"
        aria-labelledby={`options-tab-${view}`}
      >
        {view === "settings" ? (
          <SettingsView
            resultMessage={message === SETTINGS_DEFAULT_MESSAGE ? "" : message}
            resultIsError={messageIsError}
            settings={settings}
            numberDrafts={numberDrafts}
            numberFieldErrors={numberFieldErrors}
            filenamePatternError={filenamePatternError}
            presetDraft={presetDraft}
            hasFieldErrors={hasFieldErrors}
            isDirty={isDirty}
            isSaving={isSaving}
            updateField={updateField}
            handleNumberDraftChange={handleNumberDraftChange}
            handleNumberDraftBlur={handleNumberDraftBlur}
            handleSegmentPresetChange={handleSegmentPresetChange}
            setFilenamePatternError={setFilenamePatternError}
            handlePresetDraftChange={handlePresetDraftChange}
            handleAddPreset={handleAddPreset}
            handleUpdatePreset={handleUpdatePreset}
            handleRemovePreset={handleRemovePreset}
            handleSave={() => {
              void handleSave();
            }}
            handleReset={() => {
              void handleReset();
            }}
          />
        ) : (
          <section className="diagnostics-panel">
            <section>
              <div className="diagnostics-header">
                <div>
                  <h2>현재 수집 상태</h2>
                  <p>선택한 중계 탭 기준입니다.</p>
                </div>
                <span className={`status-badge ${snapshot?.status ?? "idle"}`}>
                  {snapshot
                    ? getCaptureStatusLabel(snapshot.status)
                    : "연결 전"}
                </span>
              </div>

              <dl className="meta-grid">
                <div className="meta-row">
                  <dt>작동 상태</dt>
                  <dd>
                    {unsupported
                      ? "지원되지 않음"
                      : tabReady
                        ? "연결됨"
                        : "대기 중"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>회의 이름</dt>
                  <dd>{snapshot?.committeeName || snapshot?.title || "-"}</dd>
                </div>
                <div className="meta-row">
                  <dt>모인 자막</dt>
                  <dd>{snapshot?.subtitleCount ?? 0}문장</dd>
                </div>
                <div className="meta-row">
                  <dt>글자 수</dt>
                  <dd>{snapshot?.charCount ?? 0}자</dd>
                </div>
                <div className="meta-row">
                  <dt>수집 방식</dt>
                  <dd>{getCaptureModeSummary(snapshot)}</dd>
                </div>
                <div className="meta-row">
                  <dt>페이지 구조</dt>
                  <dd>{snapshot?.diagnostics.structureWarning || "-"}</dd>
                </div>
                <div className="meta-row">
                  <dt>최근 저장</dt>
                  <dd>
                    {snapshot?.lastPersistedAt
                      ? new Date(snapshot.lastPersistedAt).toLocaleString(
                          "ko-KR",
                        )
                      : "-"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>세그먼트 전환</dt>
                  <dd>
                    {snapshot?.diagnostics.segmentRollover
                      ? snapshot.diagnostics.segmentRollover.inFlight
                        ? "전환 중"
                        : "대기"
                      : "-"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>롤오버 이벤트 버퍼</dt>
                  <dd>
                    {snapshot?.diagnostics.segmentRollover
                      ? `${snapshot.diagnostics.segmentRollover.queueSize} / ${snapshot.diagnostics.segmentRollover.queueMax}`
                      : "-"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>롤오버 중 버린 이벤트(누적)</dt>
                  <dd>
                    {snapshot?.diagnostics.segmentRollover
                      ? `${snapshot.diagnostics.segmentRollover.droppedTotal}건`
                      : "-"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>저장 가능 상태</dt>
                  <dd>
                    {snapshot?.diagnostics.persistabilityHint ||
                      snapshot?.diagnostics.persistabilityState ||
                      "-"}
                  </dd>
                </div>
              </dl>
            </section>

            <section>
              <div className="diagnostics-header">
                <div>
                  <h2>최근 저장 복구</h2>
                  <p>브라우저가 갑자기 닫힌 뒤 자동으로 복구한 기록입니다.</p>
                </div>
              </div>
              <dl className="meta-grid">
                <div className="meta-row">
                  <dt>마지막 확인</dt>
                  <dd>
                    {persistReplayDiagnostics.lastReplayAt
                      ? new Date(
                          persistReplayDiagnostics.lastReplayAt,
                        ).toLocaleString("ko-KR")
                      : "-"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>복구된 기록</dt>
                  <dd>{persistReplayDiagnostics.lastReplayReplayedCount}건</dd>
                </div>
                <div className="meta-row">
                  <dt>정리된 이전 수집</dt>
                  <dd>{persistReplayDiagnostics.lastCleanupClosedCount}건</dd>
                </div>
                <div className="meta-row">
                  <dt>실패한 복구</dt>
                  <dd>
                    {persistReplayDiagnostics.lastReplayFailedCount +
                      persistReplayDiagnostics.lastCleanupFailedCount}
                    건
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>대기 중인 복구</dt>
                  <dd>
                    {queuedExitCount === null ? "-" : `${queuedExitCount}건`}
                  </dd>
                </div>
                {visibleDeadLetterSessionIds.length > 0 && (
                  <div className="meta-row">
                    <dt>재시도 중단된 복구</dt>
                    <dd>
                      {visibleDeadLetterSessionIds.length}건 (
                      {visibleDeadLetterSessionIds.slice(0, 3).join(", ")}
                      {visibleDeadLetterSessionIds.length > 3 ? " 외" : ""})
                    </dd>
                  </div>
                )}
                <div className="meta-row">
                  <dt>마지막 종료 전 저장</dt>
                  <dd>
                    {persistReplayDiagnostics.lastPageExitPersistAttemptAt
                      ? new Date(
                          persistReplayDiagnostics.lastPageExitPersistAttemptAt,
                        ).toLocaleString("ko-KR")
                      : "-"}
                  </dd>
                </div>
                <div className="meta-row">
                  <dt>종료 전 저장 내용</dt>
                  <dd>
                    {persistReplayDiagnostics.lastPageExitPersistSessionId ??
                      "-"}{" "}
                    / {persistReplayDiagnostics.lastPageExitPersistEntryCount}
                  </dd>
                </div>
                {visibleDiagnosticsErrors.map((row) => (
                  <div className="meta-row" key={row.label}>
                    <dt>{row.label}</dt>
                    <dd>{row.value}</dd>
                  </div>
                ))}
              </dl>
              <div className="retry-row">
                <button
                  type="button"
                  onClick={handleReplayRetry}
                  disabled={isRetryingReplay || queuedExitCount === 0}
                >
                  {isRetryingReplay ? "복구 재시도 중..." : "복구 다시 시도"}
                </button>
                {replayRetryMessage ? (
                  <p className="retry-message">{replayRetryMessage}</p>
                ) : null}
              </div>
            </section>

            {requiresReload ? (
              <div className="warning-box">
                확장 설치 전부터 열려 있던 탭이면 새로고침이 필요할 수 있습니다.
              </div>
            ) : null}

            <footer className="actions">
              <button onClick={handleDiagnosticsRefresh}>다시 확인</button>
              <button
                className="secondary"
                onClick={() => handleViewChange("settings")}
              >
                설정으로
              </button>
            </footer>
          </section>
        )}
      </div>
    </main>
  );
}
