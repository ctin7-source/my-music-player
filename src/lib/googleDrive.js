const CLIENT_ID = import.meta.env.VITE_GOOGLE_CLIENT_ID;
const SCOPES =
  "https://www.googleapis.com/auth/drive.readonly https://www.googleapis.com/auth/drive.file";

const TOKEN_KEY = "gdrive_access_token";
const EXPIRY_KEY = "gdrive_token_expiry";

let tokenClient = null;

export function getSavedToken() {
  const token = localStorage.getItem(TOKEN_KEY);
  const expiry = Number(localStorage.getItem(EXPIRY_KEY) || 0);
  if (token && Date.now() < expiry - 60_000) {
    return token;
  }
  return null;
}

export function clearSavedToken() {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(EXPIRY_KEY);
}

export function logoutGoogle(accessToken) {
  clearSavedToken();
  if (accessToken && window.google?.accounts?.oauth2?.revoke) {
    try {
      window.google.accounts.oauth2.revoke(accessToken, () => {});
    } catch {
      // Игнорируем ошибку отзыва, локальный токен уже очищен
    }
  }
}

export function requestGoogleToken(prompt = "select_account") {
  return new Promise((resolve, reject) => {
    if (!window.google?.accounts?.oauth2) {
      reject(
        new Error(
          "Google Identity Services ещё загружается. Подожди секунду и попробуй снова."
        )
      );
      return;
    }

    tokenClient = window.google.accounts.oauth2.initTokenClient({
      client_id: CLIENT_ID,
      scope: SCOPES,
      callback: (response) => {
        if (response.error) {
          reject(new Error(response.error));
          return;
        }
        const expiresInMs = (Number(response.expires_in) || 3600) * 1000;
        localStorage.setItem(TOKEN_KEY, response.access_token);
        localStorage.setItem(EXPIRY_KEY, String(Date.now() + expiresInMs));
        resolve(response.access_token);
      },
    });

    tokenClient.requestAccessToken({ prompt });
  });
}

/**
 * Получает email авторизованного пользователя через Google Drive API (about.get)
 */
export async function fetchGoogleUserEmail(accessToken) {
  const url =
    "https://www.googleapis.com/drive/v3/about?fields=user(emailAddress,displayName)";
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    clearSavedToken();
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
  return email.trim().toLowerCase();
}

export async function fetchDriveFileBlob(fileId, accessToken) {
  const url = `https://www.googleapis.com/drive/v3/files/${fileId}?alt=media`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });

  if (res.status === 401) {
    clearSavedToken();
    throw new Error("AUTH_EXPIRED");
  }
  if (!res.ok) {
    throw new Error(`Ошибка загрузки файла с Google Диска (${res.status})`);
  }
  return await res.blob();
}
