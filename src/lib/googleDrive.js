const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const SCOPES =
  "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";

const KEY_ACCESS_TOKEN = "access_token";
const KEY_EXPIRES_AT = "expires_at";
const KEY_USER_EMAIL = "user_email";
const KEY_USER_NAME = "user_name";

// Старые ключи — очищаем при выходе/обновлении
const LEGACY_TOKEN_KEY = "gdrive_access_token";
const LEGACY_EXPIRY_KEY = "gdrive_token_expiry";

let silentRefreshPromise = null;

export function getSavedSession() {
  const userEmail = (localStorage.getItem(KEY_USER_EMAIL) || "")
    .trim()
    .toLowerCase();
  const userName = (localStorage.getItem(KEY_USER_NAME) || "").trim();
  const accessToken =
    localStorage.getItem(KEY_ACCESS_TOKEN) ||
    localStorage.getItem(LEGACY_TOKEN_KEY) ||
    null;
  const expiresAt = Number(
    localStorage.getItem(KEY_EXPIRES_AT) ||
      localStorage.getItem(LEGACY_EXPIRY_KEY) ||
      0
  );
  const isTokenValid = Boolean(accessToken && Date.now() < expiresAt - 60_000);

  return {
    userEmail: userEmail || null,
    userName: userName || "",
    accessToken: isTokenValid ? accessToken : null,
    expiresAt,
    isTokenValid,
  };
}

export function getSavedToken() {
  return getSavedSession().accessToken;
}

export function saveUserSession({ email, name }) {
  if (email) {
    localStorage.setItem(KEY_USER_EMAIL, email.trim().toLowerCase());
  }
  if (typeof name === "string" && name.trim()) {
    localStorage.setItem(KEY_USER_NAME, name.trim());
  }
}

export function saveToken(accessToken, expiresInSec = 3600) {
  const expiresAt = Date.now() + (Number(expiresInSec) || 3600) * 1000;
  localStorage.setItem(KEY_ACCESS_TOKEN, accessToken);
  localStorage.setItem(KEY_EXPIRES_AT, String(expiresAt));
  localStorage.removeItem(LEGACY_TOKEN_KEY);
  localStorage.removeItem(LEGACY_EXPIRY_KEY);
  return { accessToken, expiresAt };
}

export function clearTokenOnly() {
  localStorage.removeItem(KEY_ACCESS_TOKEN);
  localStorage.removeItem(KEY_EXPIRES_AT);
  localStorage.removeItem(LEGACY_TOKEN_KEY);
  localStorage.removeItem(LEGACY_EXPIRY_KEY);
}

export function clearSavedToken() {
  clearTokenOnly();
}

export function logoutGoogle(accessToken) {
  clearTokenOnly();
  localStorage.removeItem(KEY_USER_EMAIL);
  localStorage.removeItem(KEY_USER_NAME);

  if (accessToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(accessToken, () => {});
    } catch {
      // Локальная сессия уже очищена
    }
  }
}

export function waitForGoogleGIS(timeoutMs = 3000) {
  return new Promise((resolve) => {
    if (window.google?.accounts?.oauth2) {
      resolve(true);
      return;
    }
    const startedAt = Date.now();
    const timer = setInterval(() => {
      if (window.google?.accounts?.oauth2) {
        clearInterval(timer);
        resolve(true);
      } else if (Date.now() - startedAt >= timeoutMs) {
        clearInterval(timer);
        resolve(false);
      }
    }, 100);
  });
}

export async function requestGoogleToken(options = "select_account") {
  const config =
    typeof options === "string"
      ? { prompt: options, hint: "", timeoutMs: 60_000 }
      : {
          prompt: options?.prompt ?? "select_account",
          hint: options?.hint ?? "",
          timeoutMs: options?.timeoutMs ?? 60_000,
        };

  const ready = await waitForGoogleGIS(3000);
  if (!ready || !window.google?.accounts?.oauth2) {
    throw new Error("Google Identity Services не успел загрузиться");
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error("TOKEN_TIMEOUT"));
    }, config.timeoutMs);

    const finishOk = (token) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(token);
    };

    const finishErr = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };

    try {
      const clientConfig = {
        client_id: CLIENT_ID,
        scope: SCOPES,
        callback: (response) => {
          if (response.error) {
            finishErr(new Error(response.error));
            return;
          }
          saveToken(response.access_token, response.expires_in);
          finishOk(response.access_token);
        },
        error_callback: (err) => {
          finishErr(new Error(err?.type || "POPUP_BLOCKED"));
        },
      };

      if (config.hint) {
        clientConfig.hint = config.hint;
      }

      const tokenClient =
        window.google.accounts.oauth2.initTokenClient(clientConfig);
      tokenClient.requestAccessToken({ prompt: config.prompt });
    } catch (err) {
      finishErr(err);
    }
  });
}

/**
 * Тихое обновление Google-токена в фоне (без повторного окна входа).
 * Дедуплицировано: параллельные запросы ждут один общий промис.
 */
export function refreshTokenSilently(hintEmail = "") {
  if (silentRefreshPromise) return silentRefreshPromise;

  silentRefreshPromise = requestGoogleToken({
    prompt: "",
    hint: hintEmail || getSavedSession().userEmail || "",
    timeoutMs: 6000,
  }).finally(() => {
    silentRefreshPromise = null;
  });

  return silentRefreshPromise;
}

/**
 * Получает email и имя пользователя через Google Drive API (about.get)
 */
export async function fetchGoogleUserEmail(accessToken, timeoutMs = 4000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const url =
      "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)";
    const res = await fetch(url, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
      signal: controller.signal,
    });

    if (res.status === 401) {
      clearTokenOnly();
      throw new Error("AUTH_EXPIRED");
    }
    if (!res.ok) {
      throw new Error(`Не удалось получить email из Google (${res.status})`);
    }

    const data = await res.json();
    const email = data?.user?.emailAddress;
    if (!email) {
      throw new Error("Google не вернул email пользователя");
    }

    return {
      email: email.trim().toLowerCase(),
      displayName: (data?.user?.displayName || "").trim(),
    };
  } catch (err) {
    if (err.name === "AbortError") {
      throw new Error("Превышено время ожидания ответа Google");
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Определяет корректный MIME-тип аудио по заголовкам байтов (magic bytes).
 * Критично для Android Chrome, который молчит при application/octet-stream.
 */
export function detectAudioMimeType(buffer, headerContentType = "") {
  if (buffer && buffer.byteLength >= 12) {
    const b = new Uint8Array(buffer, 0, 16);

    // M4A / MP4 (bytes 4..7 == 'ftyp')
    if (b[4] === 0x66 && b[5] === 0x74 && b[6] === 0x79 && b[7] === 0x70) {
      return "audio/mp4";
    }
    // MP3 (ID3 или MPEG frame sync)
    if (
      (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) ||
      (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)
    ) {
      return "audio/mpeg";
    }
    // OGG / Opus ('OggS')
    if (b[0] === 0x4f && b[1] === 0x67 && b[2] === 0x67 && b[3] === 0x53) {
      return "audio/ogg";
    }
    // FLAC ('fLaC')
    if (b[0] === 0x66 && b[1] === 0x4c && b[2] === 0x61 && b[3] === 0x43) {
      return "audio/flac";
    }
    // WAV ('RIFF' ... 'WAVE')
    if (
      b[0] === 0x52 &&
      b[1] === 0x49 &&
      b[2] === 0x46 &&
      b[3] === 0x46 &&
      b[8] === 0x57 &&
      b[9] === 0x41 &&
      b[10] === 0x56 &&
      b[11] === 0x45
    ) {
      return "audio/wav";
    }
    // WebM / Matroska (EBML)
    if (b[0] === 0x1a && b[1] === 0x45 && b[2] === 0xdf && b[3] === 0xa3) {
      return "audio/webm";
    }
  }

  const normalized = (headerContentType || "").split(";")[0].trim().toLowerCase();
  if (
    normalized.startsWith("audio/") &&
    normalized !== "audio/octet-stream"
  ) {
    return normalized;
  }

  // По умолчанию M4A (формат Telegram-бота)
  return "audio/mp4";
}

export async function fetchDriveFileBuffer(fileId, accessToken) {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    clearTokenOnly();
    throw new Error("AUTH_EXPIRED");
  }
  if (!res.ok) {
    throw new Error(`Ошибка загрузки файла с Google Диска (${res.status})`);
  }

  const contentType = res.headers.get("Content-Type") || "";
  const buffer = await res.arrayBuffer();
  return { buffer, contentType };
}
