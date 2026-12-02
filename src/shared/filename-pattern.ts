import { DEFAULT_EXTENSION_SETTINGS } from "./constants";

const FILENAME_PATTERN_INVALID_CHAR_REGEX = /[\\/*?:"<>|]/;
const FILENAME_PATTERN_INVALID_CHAR_GLOBAL_REGEX = /[\\/*?:"<>|]/g;
const ALLOWED_FILENAME_PLACEHOLDERS = [
  "{date}",
  "{time}",
  "{committee}",
] as const;

export function validateFilenamePattern(pattern: string): string | undefined {
  const trimmed = pattern.trim();
  if (!trimmed) {
    return "값을 입력하세요.";
  }

  if (FILENAME_PATTERN_INVALID_CHAR_REGEX.test(trimmed)) {
    return "파일 이름에 사용할 수 없는 문자가 포함되어 있습니다.";
  }

  const normalized = ALLOWED_FILENAME_PLACEHOLDERS.reduce(
    (value, placeholder) => value.replaceAll(placeholder, ""),
    trimmed,
  );
  if (/[{}]/.test(normalized)) {
    return "지원하지 않는 치환자가 포함되어 있습니다.";
  }

  return undefined;
}

export function sanitizeFilenamePattern(
  pattern: unknown,
  fallback = DEFAULT_EXTENSION_SETTINGS.filenamePattern,
): string {
  if (typeof pattern !== "string") {
    return fallback;
  }

  const trimmed = pattern.trim();
  return validateFilenamePattern(trimmed) ? fallback : trimmed;
}

/**
 * Windows 다운로드가 거부·변형하는 이름(末尾 마침표·공백, 제어문자)까지 제거한다.
 * `..` 자체는 경로 구분자가 아니므로 별도 처리하지 않는다.
 */
const FILENAME_TRAILING_DOTS_SPACES_REGEX = /[. ]+$/;

function stripControlCharacters(value: string): string {
  let result = "";
  for (const character of value) {
    const code = character.codePointAt(0) ?? 0;
    if ((code >= 0x00 && code <= 0x1f) || code === 0x7f) {
      continue;
    }
    result += character;
  }
  return result;
}

export function sanitizeFilenameBasename(value: string): string {
  return stripControlCharacters(value)
    .replace(FILENAME_PATTERN_INVALID_CHAR_GLOBAL_REGEX, "")
    .replace(FILENAME_TRAILING_DOTS_SPACES_REGEX, "")
    .trim();
}
