import { validateFilenamePattern } from "../../shared/filename-pattern";
import type {
  AssemblyPreset,
  ExtensionSettings,
  SegmentPreset,
} from "../../storage/types";
import { ADVANCED_NUMBER_FIELDS } from "../settings-fields";
import { SettingInputCard } from "./SettingInputCard";
import { SettingToggleCard } from "./SettingToggleCard";
import { SettingsSection } from "./SettingsSection";
import {
  EMPTY_PRESET_DRAFT,
  SEGMENT_PRESET_OPTIONS,
  getFieldDescription,
  getFieldLabel,
  getFieldMax,
  getFieldMin,
  getFieldUnit,
  getToggleCopy,
  type NumberDraftState,
  type NumberField,
  type NumberFieldErrorState,
} from "./settings-helpers";

export function SettingsView(props: {
  settings: ExtensionSettings;
  numberDrafts: NumberDraftState;
  numberFieldErrors: NumberFieldErrorState;
  filenamePatternError?: string;
  presetDraft: typeof EMPTY_PRESET_DRAFT;
  hasFieldErrors: boolean;
  isDirty: boolean;
  isSaving: boolean;
  /** 마지막 저장·추가 결과. 없으면 변경 여부만 표시한다. */
  resultMessage: string;
  resultIsError: boolean;
  updateField: <K extends keyof ExtensionSettings>(
    key: K,
    value: ExtensionSettings[K],
  ) => void;
  handleNumberDraftChange: (field: NumberField, value: string) => void;
  handleNumberDraftBlur: (field: NumberField) => void;
  handleSegmentPresetChange: (preset: SegmentPreset) => void;
  setFilenamePatternError: (error: string | undefined) => void;
  handlePresetDraftChange: <K extends keyof typeof EMPTY_PRESET_DRAFT>(
    key: K,
    value: (typeof EMPTY_PRESET_DRAFT)[K],
  ) => void;
  handleAddPreset: () => void;
  handleUpdatePreset: <K extends keyof AssemblyPreset>(
    presetId: string,
    key: K,
    value: AssemblyPreset[K],
  ) => void;
  handleRemovePreset: (presetId: string) => void;
  handleSave: () => void;
  handleReset: () => void;
}) {
  const {
    settings,
    numberDrafts,
    numberFieldErrors,
    filenamePatternError,
    presetDraft,
    hasFieldErrors,
    isDirty,
    isSaving,
    resultMessage,
    resultIsError,
    updateField,
    handleNumberDraftChange,
    handleNumberDraftBlur,
    handleSegmentPresetChange,
    setFilenamePatternError,
    handlePresetDraftChange,
    handleAddPreset,
    handleUpdatePreset,
    handleRemovePreset,
    handleSave,
    handleReset,
  } = props;

  const presets = settings.presets ?? [];
  const autoStartCopy = getToggleCopy("autoStartEnabled");
  const autoSaveCopy = getToggleCopy("runningAutoSaveEnabled");
  const autoScrollCopy = getToggleCopy("autoScroll");
  const unconfirmedCopy = getToggleCopy("filterUnconfirmedEnabled");
  const speakerPanelCopy = getToggleCopy("panelSpeakerHighlightEnabled");
  const narrowCopy = getToggleCopy("panelNarrowEnabled");
  const exportTimeCopy = getToggleCopy("txtExportTimestampsEnabled");
  const exportSpeakerCopy = getToggleCopy("txtExportSpeakerEnabled");
  const exportNotesCopy = getToggleCopy("txtExportEntryNotesEnabled");
  const noiseCopy = getToggleCopy("noiseFilterEnabled");
  const debugCopy = getToggleCopy("debugLogging");

  const renderNumberField = (field: NumberField, fullWidth = false) => {
    const fieldUnit = getFieldUnit(field);
    const inputId = `setting-${field}`;
    const fieldError = numberFieldErrors[field];
    const minimum = getFieldMin(field);
    const maximum = getFieldMax(field);
    return (
      <SettingInputCard
        key={field}
        title={getFieldLabel(field)}
        description={getFieldDescription(field)}
        error={fieldError}
        fullWidth={fullWidth}
        htmlFor={inputId}
      >
        <div className="number-input-row">
          <input
            type="number"
            id={inputId}
            min={minimum}
            max={maximum}
            step={1}
            aria-label={getFieldLabel(field)}
            value={numberDrafts[field]}
            aria-invalid={Boolean(fieldError)}
            aria-describedby={
              [
                maximum === undefined ? "" : `${inputId}-range`,
                fieldError ? `${inputId}-error` : "",
              ]
                .filter(Boolean)
                .join(" ") || undefined
            }
            onChange={(event) =>
              handleNumberDraftChange(field, event.target.value)
            }
            onBlur={() => handleNumberDraftBlur(field)}
          />
          {fieldUnit ? <span className="input-suffix">{fieldUnit}</span> : null}
        </div>
        {maximum === undefined ? null : (
          <small id={`${inputId}-range`}>
            허용 범위 {minimum.toLocaleString("ko-KR")}~
            {maximum.toLocaleString("ko-KR")}
            {fieldUnit ? ` ${fieldUnit}` : ""}
          </small>
        )}
      </SettingInputCard>
    );
  };

  let statusText = "모든 변경사항이 저장되었습니다.";
  let statusTone: "" | "pending" | "error" = "";
  if (isSaving) {
    statusText = "설정을 저장하고 있습니다.";
  } else if (resultMessage) {
    statusText = resultMessage;
    statusTone = resultIsError ? "error" : "";
  } else if (hasFieldErrors) {
    statusText = "잘못된 입력을 먼저 고쳐주세요.";
    statusTone = "error";
  } else if (isDirty) {
    statusText = "저장하지 않은 변경사항이 있습니다.";
    statusTone = "pending";
  }

  return (
    <>
      <div className="settings-stack">
        <SettingsSection title="수집" lead="중계 플레이어에서 자막을 모을 때">
          <SettingToggleCard
            title={autoStartCopy.title}
            description={autoStartCopy.description}
            caution={autoStartCopy.caution}
            checked={settings.autoStartEnabled}
            onChange={(checked) => updateField("autoStartEnabled", checked)}
          />
          <SettingToggleCard
            title={autoSaveCopy.title}
            description={autoSaveCopy.description}
            checked={settings.runningAutoSaveEnabled}
            onChange={(checked) =>
              updateField("runningAutoSaveEnabled", checked)
            }
          />
          {renderNumberField("runningAutoSaveDebounceMs")}
          <SettingToggleCard
            title={autoScrollCopy.title}
            description={autoScrollCopy.description}
            checked={settings.autoScroll}
            onChange={(checked) => updateField("autoScroll", checked)}
          />
          <SettingToggleCard
            title={unconfirmedCopy.title}
            description={unconfirmedCopy.description}
            checked={settings.filterUnconfirmedEnabled}
            onChange={(checked) =>
              updateField("filterUnconfirmedEnabled", checked)
            }
          />
        </SettingsSection>

        <SettingsSection
          title="화면 · 발언자"
          lead="패널·기록 화면에 보이는 방식"
        >
          <SettingToggleCard
            title={speakerPanelCopy.title}
            description={speakerPanelCopy.description}
            checked={Boolean(settings.panelSpeakerHighlightEnabled)}
            onChange={(checked) =>
              updateField("panelSpeakerHighlightEnabled", checked)
            }
            fullWidth
          />
          <SettingToggleCard
            title={narrowCopy.title}
            description={narrowCopy.description}
            checked={Boolean(settings.panelNarrowEnabled)}
            onChange={(checked) => updateField("panelNarrowEnabled", checked)}
            fullWidth
          />
          <p className="settings-section-note full-width">
            두 설정은 중계 페이지 패널에서도 바꿀 수 있습니다.
          </p>
        </SettingsSection>

        <SettingsSection
          title="복사 · 파일 이름"
          lead="복사 버튼과 저장 파일 이름"
        >
          {renderNumberField("recentCopyLineCount")}
          <SettingInputCard
            title={getFieldLabel("filenamePattern")}
            description={getFieldDescription("filenamePattern")}
            error={filenamePatternError}
            fullWidth
            htmlFor="setting-filenamePattern"
          >
            <input
              type="text"
              id="setting-filenamePattern"
              aria-label={getFieldLabel("filenamePattern")}
              aria-invalid={Boolean(filenamePatternError)}
              aria-describedby={
                filenamePatternError
                  ? "setting-filenamePattern-error"
                  : undefined
              }
              value={settings.filenamePattern}
              onChange={(event) => {
                updateField("filenamePattern", event.target.value);
                setFilenamePatternError(undefined);
              }}
              onBlur={() =>
                setFilenamePatternError(
                  validateFilenamePattern(settings.filenamePattern),
                )
              }
            />
          </SettingInputCard>
        </SettingsSection>

        <SettingsSection
          title="내보내기 내용"
          lead="파일·복사본에 넣을 정보 (기본은 자막 본문만)"
        >
          <SettingToggleCard
            title={exportTimeCopy.title}
            description={exportTimeCopy.description}
            checked={settings.txtExportTimestampsEnabled}
            onChange={(checked) =>
              updateField("txtExportTimestampsEnabled", checked)
            }
          />
          <SettingToggleCard
            title={exportSpeakerCopy.title}
            description={exportSpeakerCopy.description}
            checked={Boolean(settings.txtExportSpeakerEnabled)}
            onChange={(checked) =>
              updateField("txtExportSpeakerEnabled", checked)
            }
          />
          <SettingToggleCard
            title={exportNotesCopy.title}
            description={exportNotesCopy.description}
            checked={Boolean(settings.txtExportEntryNotesEnabled)}
            onChange={(checked) =>
              updateField("txtExportEntryNotesEnabled", checked)
            }
          />
          <p className="settings-section-note full-width">
            기록 백업(JSON)에는 발언자 정보가 복원용으로 항상 들어갑니다. 중계
            페이지 패널의 「저장·복사에 발언자 포함」과 같은 설정입니다.
          </p>
        </SettingsSection>

        <section className="settings-section">
          <details className="advanced-card">
            <summary>
              <span className="advanced-summary-title">고급</span>
              <span className="advanced-summary-description">
                대부분 기본값으로 충분합니다. 자막 제외·로그·긴 회의 나누기를
                조정합니다.
              </span>
            </summary>
            <div className="advanced-grid">
              <SettingToggleCard
                title={noiseCopy.title}
                description={noiseCopy.description}
                checked={settings.noiseFilterEnabled}
                onChange={(checked) =>
                  updateField("noiseFilterEnabled", checked)
                }
              />
              <SettingToggleCard
                title={debugCopy.title}
                description={debugCopy.description}
                checked={settings.debugLogging}
                onChange={(checked) => updateField("debugLogging", checked)}
              />
              <div className="setting-card choice-card">
                <div>
                  <strong>긴 회의 나누기</strong>
                  <span>회의가 길면 파일을 나누어 저장합니다.</span>
                </div>
                <div
                  className="preset-grid"
                  role="radiogroup"
                  aria-label="긴 회의 나누기"
                >
                  {SEGMENT_PRESET_OPTIONS.map((preset) => (
                    <label key={preset.value} className="preset-option">
                      <input
                        type="radio"
                        name="segment-preset"
                        checked={settings.segmentPreset === preset.value}
                        onChange={() => handleSegmentPresetChange(preset.value)}
                      />
                      <strong>{preset.label}</strong>
                      <span>{preset.description}</span>
                    </label>
                  ))}
                </div>
              </div>
              {ADVANCED_NUMBER_FIELDS.map((field) => renderNumberField(field))}
              <p className="settings-section-note full-width">
                숫자를 직접 바꾸면 「직접 설정」으로 전환됩니다.
              </p>
            </div>
          </details>
        </section>

        <SettingsSection
          title="자주 쓰는 회의 프리셋"
          lead="자주 보는 회의를 저장해 두면 팝업에서 바로 열 수 있습니다"
        >
          {presets.length ? (
            presets.map((preset) => (
              <fieldset className="preset-edit-row" key={preset.id}>
                <legend>{preset.name || "새 프리셋"}</legend>
                <div className="preset-fields">
                  <label>
                    <span>이름</span>
                    <input
                      type="text"
                      value={preset.name}
                      onChange={(event) =>
                        handleUpdatePreset(
                          preset.id,
                          "name",
                          event.target.value,
                        )
                      }
                      aria-label="프리셋 이름"
                    />
                  </label>
                  <label>
                    <span>중계 주소</span>
                    <input
                      type="url"
                      value={preset.url}
                      onChange={(event) =>
                        handleUpdatePreset(preset.id, "url", event.target.value)
                      }
                      aria-label="프리셋 URL"
                    />
                  </label>
                  <label>
                    <span>위원회명</span>
                    <input
                      type="text"
                      value={preset.committeeName}
                      onChange={(event) =>
                        handleUpdatePreset(
                          preset.id,
                          "committeeName",
                          event.target.value,
                        )
                      }
                      aria-label="프리셋 위원회명"
                    />
                  </label>
                </div>
                <div className="preset-actions">
                  <label className="preset-mini-toggle">
                    <input
                      type="checkbox"
                      checked={preset.autoStartEnabled}
                      onChange={(event) =>
                        handleUpdatePreset(
                          preset.id,
                          "autoStartEnabled",
                          event.target.checked,
                        )
                      }
                    />
                    자동 시작
                  </label>
                  <label className="preset-mini-toggle">
                    <input
                      type="checkbox"
                      checked={preset.noiseFilterEnabled}
                      onChange={(event) =>
                        handleUpdatePreset(
                          preset.id,
                          "noiseFilterEnabled",
                          event.target.checked,
                        )
                      }
                    />
                    잡음 줄 제외
                  </label>
                  <button
                    className="secondary preset-delete"
                    type="button"
                    onClick={() => handleRemovePreset(preset.id)}
                  >
                    삭제
                  </button>
                </div>
              </fieldset>
            ))
          ) : (
            <p className="settings-section-note">
              저장된 프리셋이 없습니다. 아래에서 추가하세요.
            </p>
          )}
          <fieldset className="preset-edit-row">
            <legend>새 프리셋</legend>
            <div className="preset-fields">
              <label>
                <span>이름</span>
                <input
                  type="text"
                  value={presetDraft.name}
                  onChange={(event) =>
                    handlePresetDraftChange("name", event.target.value)
                  }
                  placeholder="프리셋 이름"
                />
              </label>
              <label>
                <span>중계 주소</span>
                <input
                  type="url"
                  value={presetDraft.url}
                  onChange={(event) =>
                    handlePresetDraftChange("url", event.target.value)
                  }
                  placeholder="https://assembly.webcast.go.kr/main/player..."
                />
              </label>
              <label>
                <span>위원회명</span>
                <input
                  type="text"
                  value={presetDraft.committeeName}
                  onChange={(event) =>
                    handlePresetDraftChange("committeeName", event.target.value)
                  }
                  placeholder="위원회명"
                />
              </label>
            </div>
            <div className="preset-actions">
              <label className="preset-mini-toggle">
                <input
                  type="checkbox"
                  checked={presetDraft.autoStartEnabled}
                  onChange={(event) =>
                    handlePresetDraftChange(
                      "autoStartEnabled",
                      event.target.checked,
                    )
                  }
                />
                자동 시작
              </label>
              <label className="preset-mini-toggle">
                <input
                  type="checkbox"
                  checked={presetDraft.noiseFilterEnabled}
                  onChange={(event) =>
                    handlePresetDraftChange(
                      "noiseFilterEnabled",
                      event.target.checked,
                    )
                  }
                />
                잡음 줄 제외
              </label>
              <button type="button" onClick={handleAddPreset}>
                프리셋 추가
              </button>
            </div>
          </fieldset>
        </SettingsSection>
      </div>

      <footer className="actions settings-actions">
        <p
          className={`settings-save-status${statusTone ? ` ${statusTone}` : ""}`}
          role="status"
          aria-live="polite"
        >
          {statusText}
        </p>
        <button
          type="button"
          onClick={handleSave}
          disabled={hasFieldErrors || isSaving || !isDirty}
        >
          {isSaving ? "저장 중…" : "저장"}
        </button>
        <button className="secondary" type="button" onClick={handleReset}>
          기본값으로 되돌리기
        </button>
      </footer>
    </>
  );
}
