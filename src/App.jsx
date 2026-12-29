import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
import {
  clearTokenOnly,
  fetchGoogleUserEmail,
  getSavedSession,
  logoutGoogle,
  requestGoogleToken,
  saveUserSession,
} from "./lib/googleDrive";
import {
  clearCoverMemoryCache,
  downloadAndCacheTrack,
  getAllCachedTrackIds,
  removeCachedAudio,
  requestPersistentStorage,
} from "./lib/mediaCache";
import useAudioEngine from "./hooks/useAudioEngine";
import usePlaybackSync from "./hooks/usePlaybackSync";
import AuthScreen from "./components/AuthScreen";
import MobileHeader from "./components/MobileHeader";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import VolumeBar from "./components/VolumeBar";
import PlayerBar from "./components/PlayerBar";
import LyricsView from "./components/LyricsView";
import PlayerBars from "./components/PlayerBars";

const AUTH_CHECK_TIMEOUT_MS = 3000;
const OFFLINE_TRACKS_KEY = "offline_cached_tracks_v1";
const OFFLINE_LIKES_KEY = "offline_cached_likes_v1";
const OFFLINE_USERS_KEY = "offline_cached_users_v1";

const LAST_CLOUD_TAB_KEY = "last_cloud_tab";
const LAST_YANDEX_TAB_KEY = "last_yandex_tab";
const LAST_ACTIVE_VIEW_KEY = "last_active_view";

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizeEmail(email));
}

function normalizeSource(source) {
  return (source || "").trim().toLowerCase();
}

function isCloudViewType(type) {
  return type === "my" || type === "liked";
}

function isYandexViewType(type) {
  return type === "yandex_wave" || type === "yandex_likes";
}

function readLastCloudTab() {
  try {
    const saved = localStorage.getItem(LAST_CLOUD_TAB_KEY);
    return saved === "liked" ? "liked" : "my";
  } catch {
    return "my";
  }
}

function readLastYandexTab() {
  try {
    const saved = localStorage.getItem(LAST_YANDEX_TAB_KEY);
    return saved === "yandex_likes" ? "yandex_likes" : "yandex_wave";
  } catch {
    return "yandex_wave";
  }
}

function readLastActiveView() {
  try {
    const raw = localStorage.getItem(LAST_ACTIVE_VIEW_KEY);
    if (!raw) return { type: readLastCloudTab() };
    const parsed = JSON.parse(raw);
    if (
      parsed &&
      typeof parsed === "object" &&
      ["my", "liked", "yandex_wave", "yandex_likes", "deleted"].includes(
        parsed.type
      )
    ) {
      return { type: parsed.type };
    }
    if (
      parsed &&
      parsed.type === "friend" &&
      typeof parsed.email === "string" &&
      parsed.email.trim()
    ) {
      const email = normalizeEmail(parsed.email);
      return {
        type: "friend",
        email,
        name: (parsed.name || "").trim() || email,
      };
    }
  } catch {
    // Игнорируем повреждённое значение в localStorage
  }
  return { type: readLastCloudTab() };
}

function persistActiveView(view) {
  if (!view || typeof view !== "object" || !view.type) return;
  try {
    localStorage.setItem(LAST_ACTIVE_VIEW_KEY, JSON.stringify(view));
    if (isCloudViewType(view.type)) {
      localStorage.setItem(LAST_CLOUD_TAB_KEY, view.type);
    } else if (isYandexViewType(view.type)) {
      localStorage.setItem(LAST_YANDEX_TAB_KEY, view.type);
    }
  } catch {
    // Игнорируем ошибку записи localStorage
  }
}

function getUserDisplayName(userRow) {
  const name = (userRow?.name || userRow?.display_name || "").trim();
  if (name) return name;
  const email = normalizeEmail(userRow?.email);
  return email ? email.split("@")[0] : "Друг";
}

function withTimeout(promise, ms, errorMessage = "TIMEOUT") {
  return Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(errorMessage)), ms)
    ),
  ]);
}

function readJsonFromStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) ?? fallback : fallback;
  } catch {
    return fallback;
  }
}

function writeJsonToStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Игнорируем переполнение localStorage
  }
}


// Автоматическая установка иконки вкладки (убирает ошибку /favicon.ico 404 на GitHub Pages)
if (typeof document !== "undefined") {
  let link = document.querySelector("link[rel~='icon']");
  if (!link) {
    link = document.createElement("link");
    link.rel = "icon";
    document.head.appendChild(link);
  }
  link.type = "image/png";
  link.href = `${import.meta.env.BASE_URL || "./"}icon-512.png`;
}

export default function App() {
  const initialSession = useMemo(() => {
    const s = getSavedSession();
    const validEmail = isValidEmail(s.userEmail)
      ? normalizeEmail(s.userEmail)
      : null;
    if (!validEmail && s.userEmail) logoutGoogle(null);
    return { ...s, userEmail: validEmail };
  }, []);

  const [authStatus, setAuthStatus] = useState(() =>
    initialSession.userEmail ? "allowed" : "unauthenticated"
  );
  const [authError, setAuthError] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [accessToken, setAccessToken] = useState(() => initialSession.accessToken);
  const [currentUserEmail, setCurrentUserEmail] = useState(
    () => initialSession.userEmail
  );
  const [savedUserName, setSavedUserName] = useState(() => initialSession.userName);
  const [allowedUsers, setAllowedUsers] = useState(() =>
    readJsonFromStorage(OFFLINE_USERS_KEY, [])
  );
  const [needsDriveReauth, setNeedsDriveReauth] = useState(false);
  const [isReauthingDrive, setIsReauthingDrive] = useState(false);
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [rawTracks, setRawTracks] = useState(() =>
    readJsonFromStorage(OFFLINE_TRACKS_KEY, [])
  );
  const [likedIds, setLikedIds] = useState(
    () => new Set(readJsonFromStorage(OFFLINE_LIKES_KEY, []))
  );
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  const [activeView, setActiveView] = useState(() => readLastActiveView());
  const activeViewRef = useRef(activeView);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Офлайн-кэш IndexedDB, копирование треков друга и модальные окна (PlayerBars)
  const [cachedIds, setCachedIds] = useState(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState(() => new Set());
  const [copyingFriendIds, setCopyingFriendIds] = useState(() => new Set());
  const [cloudDeleteTrack, setCloudDeleteTrack] = useState(null);
  const [isDeletingFromCloud, setIsDeletingFromCloud] = useState(false);
  const [editingLyricsTrack, setEditingLyricsTrack] = useState(null);

  // Раздел «Удалённое» и «Моя волна»
  const [ignoredTracks, setIgnoredTracks] = useState([]);
  const [isLoadingIgnored, setIsLoadingIgnored] = useState(false);
  const [restoringIgnoredIds, setRestoringIgnoredIds] = useState(() => new Set());
  const [isRefreshingWave, setIsRefreshingWave] = useState(false);
  const [waveStatusText, setWaveStatusText] = useState("");
  const [savingWaveIds, setSavingWaveIds] = useState(() => new Set());

  const wavePollTimerRef = useRef(null);
  const waveBaselineCountRef = useRef(0);
  const statusClearTimerRef = useRef(null);
  const waveStatusClearTimerRef = useRef(null);

  const setManagedStatusMessage = useCallback((msg, autoClearMs = 0) => {
    if (statusClearTimerRef.current) {
      clearTimeout(statusClearTimerRef.current);
      statusClearTimerRef.current = null;
    }
    setStatusMessage(msg);
    if (msg && autoClearMs > 0) {
      statusClearTimerRef.current = setTimeout(() => {
        statusClearTimerRef.current = null;
        setStatusMessage("");
      }, autoClearMs);
    }
  }, []);

  const setManagedWaveStatusText = useCallback((msg, autoClearMs = 0) => {
    if (waveStatusClearTimerRef.current) {
      clearTimeout(waveStatusClearTimerRef.current);
      waveStatusClearTimerRef.current = null;
    }
    setWaveStatusText(msg);
    if (msg && autoClearMs > 0) {
      waveStatusClearTimerRef.current = setTimeout(() => {
        waveStatusClearTimerRef.current = null;
        setWaveStatusText("");
      }, autoClearMs);
    }
  }, []);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  const resolveOwnerEmail = useCallback(() => {
    const candidate = currentUserEmail || getSavedSession().userEmail || "";
    const normalized = normalizeEmail(candidate);
    return isValidEmail(normalized) ? normalized : "";
  }, [currentUserEmail]);

  const ownerEmail = useMemo(() => resolveOwnerEmail(), [resolveOwnerEmail]);

  const tracks = useMemo(
    () => rawTracks.map((t) => ({ ...t, is_liked: likedIds.has(t.id) })),
    [rawTracks, likedIds]
  );

  const currentUserName = useMemo(() => {
    const me = allowedUsers.find((u) => normalizeEmail(u.email) === ownerEmail);
    return me ? getUserDisplayName(me) : savedUserName;
  }, [allowedUsers, ownerEmail, savedUserName]);

  const myTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter((t) => {
      if (normalizeEmail(t.owner_email) !== ownerEmail) return false;
      const src = normalizeSource(t.source);
      return !src || src === "youtube";
    });
  }, [tracks, ownerEmail]);

  const likedTracks = useMemo(() => tracks.filter((t) => t.is_liked), [tracks]);

  const yandexWaveTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) =>
        normalizeEmail(t.owner_email) === ownerEmail &&
        normalizeSource(t.source) === "yandex_wave"
    );
  }, [tracks, ownerEmail]);

  const yandexLikesTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) =>
        normalizeEmail(t.owner_email) === ownerEmail &&
        normalizeSource(t.source) === "yandex_likes"
    );
  }, [tracks, ownerEmail]);

  // O(N) отпечатки всех собственных треков владельца для мгновенной проверки дубликатов в библиотеке друга
  const ownedFingerprints = useMemo(() => {
    const set = new Set();
    if (!ownerEmail) return set;
    for (const t of rawTracks) {
      if (normalizeEmail(t.owner_email) !== ownerEmail) continue;
      if (t.drive_audio_id) set.add(`drive:${t.drive_audio_id}`);
      if (t.youtube_id) set.add(`yt:${t.youtube_id}`);
      if (t.yandex_track_id) set.add(`ym:${t.yandex_track_id}`);
    }
    return set;
  }, [rawTracks, ownerEmail]);

  // O(N) подсчёт количества треков каждого друга за один проход без вложенных tracks.filter
  const friends = useMemo(() => {
    const countByOwner = new Map();
    for (const t of rawTracks) {
      const em = normalizeEmail(t.owner_email);
      if (em && em !== ownerEmail) {
        countByOwner.set(em, (countByOwner.get(em) || 0) + 1);
      }
    }

    return allowedUsers
      .filter((u) => {
        const em = normalizeEmail(u.email);
        return em && em !== ownerEmail;
      })
      .map((u) => {
        const em = normalizeEmail(u.email);
        return {
          email: em,
          name: getUserDisplayName(u),
          count: countByOwner.get(em) || 0,
        };
      });
  }, [allowedUsers, ownerEmail, rawTracks]);

  const visibleTracks = useMemo(() => {
    if (activeView.type === "my") return myTracks;
    if (activeView.type === "liked") return likedTracks;
    if (activeView.type === "yandex_wave") return yandexWaveTracks;
    if (activeView.type === "yandex_likes") return yandexLikesTracks;
    if (activeView.type === "friend") {
      return tracks.filter(
        (t) => normalizeEmail(t.owner_email) === activeView.email
      );
    }
    return myTracks;
  }, [
    activeView,
    myTracks,
    likedTracks,
    yandexWaveTracks,
    yandexLikesTracks,
    tracks,
  ]);
  const sectionMeta = useMemo(() => {
    if (activeView.type === "friend") {
      return {
        title: `Друзья · ${activeView.name}`,
        empty: `У пользователя ${activeView.name} пока нет загруженных треков.`,
      };
    }
    if (activeView.type === "yandex_wave") {
      return {
        title: null,
        empty:
          "В «Моей волне» пока нет треков. Нажми «Обновить Волну (+5 треков)» ниже.",
      };
    }
    if (activeView.type === "yandex_likes") {
      return {
        title: null,
        empty:
          "В разделе «ЯНДЕКС · Мои треки» пока пусто. Сохрани треки из «Моей волны».",
      };
    }
    if (activeView.type === "deleted") {
      return {
        title: "Удалённое",
        empty:
          "Список «Удалённое» пуст. Треки, удалённые из облака удержанием кнопки скачивания, появятся здесь.",
      };
    }
    if (activeView.type === "liked") {
      return {
        title: null,
        empty:
          "В «Любимом» пока пусто. Нажми на сердце у любого своего трека или трека друга.",
      };
    }
    return {
      title: null,
      empty:
        "В «Моих треках» пока нет музыки. Загрузи треки через Telegram-бота.",
    };
  }, [activeView]);

  const handleApplyRemoteActiveView = useCallback((remoteView) => {
    if (!remoteView || !remoteView.type) return;
    setActiveView((prev) => {
      if (
        prev?.type === remoteView.type &&
        (prev?.email || "") === (remoteView.email || "")
      ) {
        return prev;
      }
      return remoteView;
    });
    persistActiveView(remoteView);
  }, []);

  const syncPushRef = useRef(() => {});

  const audio = useAudioEngine({
    authStatus,
    tracks,
    visibleTracks,
    activeView,
    accessToken,
    onSyncPush: (payload) => syncPushRef.current(payload),
    onDriveAuthRequired: () => setNeedsDriveReauth(true),
    onStatusMessage: setManagedStatusMessage,
    onOpenLyrics: () => setIsLyricsOpen(true),
  });

  const sync = usePlaybackSync({
    authStatus,
    ownerEmail,
    rawTracks,
    activeView,
    onApplyRemoteActiveView: handleApplyRemoteActiveView,
    currentTrackId: audio.currentTrackId,
    isPlaying: audio.isPlaying,
    loadedTrackIdRef: audio.loadedTrackIdRef,
    currentSourceUrlRef: audio.currentSourceUrlRef,
    getActiveAudio: audio.getActiveAudio,
    loadRemoteTrackPaused: audio.loadRemoteTrackPaused,
    applyRemotePositionToCurrent: audio.applyRemotePositionToCurrent,
  });

  syncPushRef.current = sync.pushPlaybackState;

  useEffect(() => {
    let active = true;
    requestPersistentStorage();
    getAllCachedTrackIds().then((ids) => {
      if (active) setCachedIds(new Set(ids.map(String)));
    });
    return () => {
      active = false;
      if (wavePollTimerRef.current) clearInterval(wavePollTimerRef.current);
      if (statusClearTimerRef.current) {
        clearTimeout(statusClearTimerRef.current);
      }
      if (waveStatusClearTimerRef.current) {
        clearTimeout(waveStatusClearTimerRef.current);
      }
    };
  }, []);

  const loadIgnoredTracks = useCallback(async (userEmail) => {
    const email = normalizeEmail(userEmail);
    if (!isValidEmail(email)) return [];

    setIsLoadingIgnored(true);
    try {
      let { data, error } = await supabase
        .from("ignored_tracks")
        .select("*")
        .eq("owner_email", email)
        .order("created_at", { ascending: false });

      if (error) {
        const res = await supabase
          .from("ignored_tracks")
          .select("*")
          .eq("owner_email", email);
        data = res.data;
        error = res.error;
      }

      if (error) return [];
      const dbRows = Array.isArray(data) ? data : [];
      setIgnoredTracks((prev) => {
        const now = Date.now();
        const pending = prev.filter((item) => {
          if (!item._isOptimistic || now - (item._addedAt || 0) > 60_000) {
            return false;
          }
          return !dbRows.some(
            (r) =>
              (item.youtube_id && r.youtube_id === item.youtube_id) ||
              (item.yandex_track_id &&
                String(r.yandex_track_id) === String(item.yandex_track_id))
          );
        });
        return [...pending, ...dbRows];
      });
      return dbRows;
    } catch {
      return [];
    } finally {
      setIsLoadingIgnored(false);
    }
  }, []);

  const loadLibrary = useCallback(
    async (userEmail) => {
      const email = normalizeEmail(userEmail);
      if (!isValidEmail(email)) return null;

      setIsLoading(true);
      setManagedStatusMessage("");
      loadIgnoredTracks(email);

      try {
        const [tracksRes, usersRes, likesRes] = await Promise.all([
          supabase
            .from("tracks")
            .select("*")
            .order("created_at", { ascending: false }),
          supabase.from("allowed_users").select("*"),
          supabase.from("user_likes").select("track_id").eq("user_email", email),
        ]);

        if (usersRes.data) {
          setAllowedUsers(usersRes.data);
          writeJsonToStorage(OFFLINE_USERS_KEY, usersRes.data);
          const me = usersRes.data.find((u) => normalizeEmail(u.email) === email);
          if (me) {
            const name = getUserDisplayName(me);
            setSavedUserName(name);
            saveUserSession({ email, name });
          }
        }

        if (tracksRes.error) {
          setManagedStatusMessage(
            "Ошибка загрузки Supabase: " + tracksRes.error.message
          );
          return null;
        }
        const loadedTracks = tracksRes.data || [];
        setRawTracks(loadedTracks);
        writeJsonToStorage(OFFLINE_TRACKS_KEY, loadedTracks);

        if (!likesRes.error && Array.isArray(likesRes.data)) {
          setUseUserLikesTable(true);
          const ids = likesRes.data.map((r) => r.track_id);
          setLikedIds(new Set(ids));
          writeJsonToStorage(OFFLINE_LIKES_KEY, ids);
        } else {
          setUseUserLikesTable(false);
          const ids = loadedTracks.filter((t) => t.is_liked).map((t) => t.id);
          setLikedIds(new Set(ids));
          writeJsonToStorage(OFFLINE_LIKES_KEY, ids);
        }

        const cached = await getAllCachedTrackIds();
        setCachedIds(new Set(cached.map(String)));
        return loadedTracks;
      } catch (err) {
        setManagedStatusMessage(
          "Офлайн-режим или ошибка сети: " + (err?.message || String(err))
        );
        return null;
      } finally {
        setIsLoading(false);
      }
    },
    [loadIgnoredTracks, setManagedStatusMessage]
  );

  useEffect(() => {
    if (authStatus === "allowed" && activeView.type === "deleted" && ownerEmail) {
      loadIgnoredTracks(ownerEmail);
    }
  }, [authStatus, activeView.type, ownerEmail, loadIgnoredTracks]);

  const checkAllowedUser = useCallback(async (email) => {
    const normalized = normalizeEmail(email);
    const { data, error } = await withTimeout(
      supabase.from("allowed_users").select("*"),
      AUTH_CHECK_TIMEOUT_MS,
      "AUTH_TIMEOUT"
    );
    if (error) throw new Error("Ошибка проверки доступа: " + error.message);
    const list = data || [];
    return { list, matched: list.find((u) => normalizeEmail(u.email) === normalized) };
  }, []);

  const verifySessionWithToken = useCallback(
    async (token) => {
      setAuthStatus("checking");
      setAuthError("");
      try {
        const { email, displayName } = await fetchGoogleUserEmail(
          token,
          AUTH_CHECK_TIMEOUT_MS
        );
        const normalizedEmail = normalizeEmail(email);
        setCurrentUserEmail(normalizedEmail);

        const { list, matched } = await checkAllowedUser(normalizedEmail);
        if (!matched) {
          setAllowedUsers([]);
          setAuthStatus("denied");
          return;
        }

        const resolvedName = getUserDisplayName(matched) || displayName;
        saveUserSession({ email: normalizedEmail, name: resolvedName });
        setSavedUserName(resolvedName);
        setAllowedUsers(list);
        writeJsonToStorage(OFFLINE_USERS_KEY, list);
        setNeedsDriveReauth(false);
        setAuthStatus("allowed");
        await loadLibrary(normalizedEmail);
      } catch (err) {
        if (err.message === "AUTH_EXPIRED") {
          clearTokenOnly();
          setAccessToken(null);
          setAuthStatus("unauthenticated");
          return;
        }
        setAuthError(
          err.message === "AUTH_TIMEOUT"
            ? "Превышено время проверки доступа (3 сек). Проверь интернет."
            : err.message
        );
        setAuthStatus("unauthenticated");
      }
    },
    [checkAllowedUser, loadLibrary]
  );

  useEffect(() => {
    let active = true;
    const session = getSavedSession();
    if (!isValidEmail(session.userEmail)) {
      setAuthStatus("unauthenticated");
      return () => {
        active = false;
      };
    }

    const email = normalizeEmail(session.userEmail);
    loadLibrary(email);

    checkAllowedUser(email)
      .then(({ list, matched }) => {
        if (!active) return;
        if (!matched) {
          logoutGoogle(null);
          setAuthStatus("denied");
          return;
        }
        const resolvedName = getUserDisplayName(matched);
        setAllowedUsers(list);
        writeJsonToStorage(OFFLINE_USERS_KEY, list);
        setSavedUserName(resolvedName);
        saveUserSession({ email, name: resolvedName });
      })
      .catch(() => {
        // В офлайне оставляем пользователя в плеере
      });

    return () => {
      active = false;
    };
  }, [checkAllowedUser, loadLibrary]);

  const handleLogin = async () => {
    setIsAuthenticating(true);
    setAuthError("");
    try {
      const token = await requestGoogleToken({
        prompt: "select_account",
        timeoutMs: 60_000,
      });
      setAccessToken(token);
      await verifySessionWithToken(token);
    } catch (err) {
      setAuthError("Не удалось войти через Google: " + err.message);
      setAuthStatus("unauthenticated");
    } finally {
      setIsAuthenticating(false);
    }
  };

  const handleReauthDrive = async () => {
    setIsReauthingDrive(true);
    setManagedStatusMessage("");
    try {
      const token = await requestGoogleToken({
        prompt: "select_account",
        hint: resolveOwnerEmail(),
        timeoutMs: 60_000,
      });
      setAccessToken(token);
      setNeedsDriveReauth(false);
    } catch (err) {
      setManagedStatusMessage("Не удалось войти в Google Диск: " + err.message);
    } finally {
      setIsReauthingDrive(false);
    }
  };

  const handleHardRefresh = useCallback(async () => {
    setIsLoading(true);
    try {
      if (typeof window !== "undefined" && "caches" in window) {
        const names = await caches.keys();
        await Promise.all(names.map((name) => caches.delete(name)));
      }
      if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
        const regs = await navigator.serviceWorker.getRegistrations();
        await Promise.all(
          regs.map(async (reg) => {
            try {
              await reg.update();
            } catch {
              // Игнорируем ошибку update
            }
            try {
              await reg.unregister();
            } catch {
              // Игнорируем ошибку unregister
            }
          })
        );
      }
    } catch (err) {
      console.warn("Ошибка очистки кэша PWA:", err);
    } finally {
      window.location.reload();
    }
  }, []);
  const handleLogout = () => {
    setIsMobileMenuOpen(false);
    setCloudDeleteTrack(null);
    setEditingLyricsTrack(null);
    setIsRefreshingWave(false);
    setManagedWaveStatusText("");
    setManagedStatusMessage("");
    if (wavePollTimerRef.current) {
      clearInterval(wavePollTimerRef.current);
      wavePollTimerRef.current = null;
    }

    audio.resetAudioState();
    sync.resetSyncState();
    clearCoverMemoryCache();
    logoutGoogle(accessToken);

    setAccessToken(null);
    setCurrentUserEmail(null);
    setSavedUserName("");
    setAllowedUsers([]);
    setRawTracks([]);
    setIgnoredTracks([]);
    setLikedIds(new Set());
    setCopyingFriendIds(new Set());
    setIsLyricsOpen(false);
    setNeedsDriveReauth(false);
    setActiveView({ type: "my" });
    setAuthError("");
    setAuthStatus("unauthenticated");
  };

  const handleSelectView = useCallback((view) => {
    if (!view || !view.type) return;
    const prevType = activeViewRef.current?.type;
    let resolvedView = view;

    if (isCloudViewType(view.type) && !isCloudViewType(prevType)) {
      resolvedView = { type: readLastCloudTab() };
    } else if (isYandexViewType(view.type) && !isYandexViewType(prevType)) {
      resolvedView = { type: readLastYandexTab() };
    }

    setActiveView(resolvedView);
    persistActiveView(resolvedView);
    setIsMobileMenuOpen(false);
    syncPushRef.current({ activeView: resolvedView });
  }, []);

  const handleRefreshWave = useCallback(async () => {
    const email = resolveOwnerEmail();
    if (!email || isRefreshingWave) return;

    setIsRefreshingWave(true);
    setManagedWaveStatusText("Запрашиваем +5 свежих треков у бота...");
    setManagedStatusMessage("");
    waveBaselineCountRef.current = yandexWaveTracks.length;

    if (wavePollTimerRef.current) {
      clearInterval(wavePollTimerRef.current);
      wavePollTimerRef.current = null;
    }

    try {
      const { error } = await supabase.from("yandex_wave_requests").upsert(
        {
          owner_email: email,
          status: "pending",
          requested_at: new Date().toISOString(),
        },
        { onConflict: "owner_email" }
      );
      if (error) throw new Error(error.message);

      setManagedWaveStatusText("Бот подбирает и загружает 5 свежих треков...");
      let attempts = 0;

      wavePollTimerRef.current = setInterval(async () => {
        attempts += 1;
        const freshTracks = await loadLibrary(email);
        if (Array.isArray(freshTracks)) {
          const newCount = freshTracks.filter(
            (t) =>
              normalizeEmail(t.owner_email) === email &&
              normalizeSource(t.source) === "yandex_wave"
          ).length;
          if (newCount > waveBaselineCountRef.current) {
            clearInterval(wavePollTimerRef.current);
            wavePollTimerRef.current = null;
            setIsRefreshingWave(false);
            setManagedWaveStatusText("Волна обновлена!", 4000);
            return;
          }
        }
        if (attempts >= 10) {
          clearInterval(wavePollTimerRef.current);
          wavePollTimerRef.current = null;
          setIsRefreshingWave(false);
          setManagedWaveStatusText("Список обновлён.", 4000);
        }
      }, 6000);
    } catch (err) {
      setIsRefreshingWave(false);
      setManagedWaveStatusText("");
      setManagedStatusMessage(
        "Не удалось обновить Волну: " + (err?.message || String(err))
      );
    }
  }, [
    resolveOwnerEmail,
    isRefreshingWave,
    yandexWaveTracks.length,
    loadLibrary,
    setManagedWaveStatusText,
    setManagedStatusMessage,
  ]);

  const handleSaveWaveTrack = useCallback(
    async (track) => {
      if (!track || normalizeSource(track.source) !== "yandex_wave") return;
      const key = String(track.id);
      setSavingWaveIds((prev) => new Set(prev).add(key));

      try {
        const { error } = await supabase
          .from("tracks")
          .update({ source: "yandex_likes" })
          .eq("id", track.id);
        if (error) throw new Error(error.message);

        setRawTracks((prev) => {
          const updated = prev.map((t) =>
            String(t.id) === key ? { ...t, source: "yandex_likes" } : t
          );
          writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
          return updated;
        });
      } catch (err) {
        setManagedStatusMessage(
          "Не удалось сохранить трек из Волны: " + (err?.message || String(err))
        );
      } finally {
        setSavingWaveIds((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [setManagedStatusMessage]
  );

  /**
   * Копирование трека из библиотеки друга в «Облачный диск -> Мои треки»
   * с проверкой дубликатов по drive_audio_id, youtube_id и yandex_track_id.
   */
  const handleAddFriendTrack = useCallback(
    async (track) => {
      const email = resolveOwnerEmail();
      if (!track || !email) return null;
      const trackKey = String(track.id);
      if (copyingFriendIds.has(trackKey)) return null;

      const copies = rawTracks.filter((t) => {
        if (normalizeEmail(t.owner_email) !== email) return false;
        if (track.drive_audio_id && t.drive_audio_id === track.drive_audio_id) return true;
        if (track.youtube_id && t.youtube_id === track.youtube_id) return true;
        if (track.yandex_track_id && String(t.yandex_track_id) === String(track.yandex_track_id)) return true;
        return false;
      });

      setCopyingFriendIds((prev) => new Set(prev).add(trackKey));
      try {
        if (copies.length > 0) {
          const ids = copies.map((c) => c.id);
          const idSet = new Set(ids.map(String));
          const { error } = await supabase.from("tracks").delete().in("id", ids);
          if (error) throw new Error(error.message);
          if (audio.currentTrackId && idSet.has(String(audio.currentTrackId))) {
            audio.resetAudioState();
            setIsLyricsOpen(false);
          }
          setRawTracks((prev) => {
            const updated = prev.filter((t) => !idSet.has(String(t.id)));
            writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
            return updated;
          });
          for (const cid of ids) {
            await removeCachedAudio(String(cid)).catch(() => {});
            audio.evictTrackFromBlobCache(String(cid));
          }
          return null;
        }

        const payload = {
          owner_email: email,
          title: track.title || "Без названия",
          artist: track.artist || "Неизвестный исполнитель",
          drive_audio_id: track.drive_audio_id || null,
          drive_cover_id: track.drive_cover_id || null,
          youtube_id: track.youtube_id || null,
          yandex_track_id: track.yandex_track_id || null,
          lyrics: track.lyrics || null,
          source: "youtube",
          is_liked: false,
        };
        if (track.duration != null) payload.duration = track.duration;
        const { data, error } = await supabase.from("tracks").insert(payload).select().single();
        if (error) throw new Error(error.message);
        if (data) {
          setRawTracks((prev) => {
            const updated = [data, ...prev];
            writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
            return updated;
          });
        }
        return data || null;
      } catch (err) {
        setManagedStatusMessage("Ошибка: " + (err?.message || String(err)), 4000);
        return null;
      } finally {
        setCopyingFriendIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [resolveOwnerEmail, copyingFriendIds, rawTracks, audio, setManagedStatusMessage]
  );

  const handleToggleDownload = useCallback(
    async (track) => {
      if (!track) return;
      const trackKey = String(track.id);
      if (downloadingIds.has(trackKey)) return;

      if (cachedIds.has(trackKey)) {
        try {
          await removeCachedAudio(trackKey);
          setCachedIds((prev) => {
            const next = new Set(prev);
            next.delete(trackKey);
            return next;
          });
          audio.evictTrackFromBlobCache(trackKey);
        } catch (err) {
          setManagedStatusMessage(
            "Не удалось удалить трек из памяти: " +
              (err?.message || String(err))
          );
        }
        return;
      }

      if (!track.drive_audio_id) {
        setManagedStatusMessage("У трека отсутствует файл на Google Диске.");
        return;
      }

      setManagedStatusMessage("");
      setDownloadingIds((prev) => new Set(prev).add(trackKey));

      try {
        await downloadAndCacheTrack(trackKey, track.drive_audio_id, accessToken, {
          ownerEmail: resolveOwnerEmail(),
          onTokenUpdated: (freshToken) => {
            setAccessToken(freshToken);
            setNeedsDriveReauth(false);
          },
          allowAuthPrompt: true,
        });
        setCachedIds((prev) => new Set(prev).add(trackKey));
      } catch (err) {
        setManagedStatusMessage(
          "Ошибка скачивания: " + (err?.message || String(err))
        );
      } finally {
        setDownloadingIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [
      cachedIds,
      downloadingIds,
      accessToken,
      resolveOwnerEmail,
      audio,
      setManagedStatusMessage,
    ]
  );

  const handleRequestCloudDelete = useCallback(
    (track) => {
      if (!track) return;
      const key = String(track.id);
      if (downloadingIds.has(key) || cachedIds.has(key)) return;
      setCloudDeleteTrack(track);
    },
    [cachedIds, downloadingIds]
  );

  const handleConfirmCloudDelete = useCallback(async () => {
    if (!cloudDeleteTrack || isDeletingFromCloud) return;
    const track = cloudDeleteTrack;
    const trackKey = String(track.id);
    const deleteOwner = normalizeEmail(track.owner_email) || resolveOwnerEmail();

    setIsDeletingFromCloud(true);
    setManagedStatusMessage("");

    try {
      await supabase.from("drive_delete_queue").insert({
        owner_email: deleteOwner,
        drive_audio_id: track.drive_audio_id || null,
        drive_cover_id: track.drive_cover_id || null,
        youtube_id: track.youtube_id || null,
        yandex_track_id: track.yandex_track_id || null,
        title: track.title || null,
        artist: track.artist || null,
      });

      const { error } = await supabase.from("tracks").delete().eq("id", track.id);
      if (error) throw new Error(error.message);

      setIgnoredTracks((prev) => [
        {
          id: `pending_${trackKey}_${Date.now()}`,
          owner_email: deleteOwner,
          youtube_id: track.youtube_id || null,
          yandex_track_id: track.yandex_track_id || null,
          title: track.title || "Без названия",
          artist: track.artist || "Неизвестный исполнитель",
          source:
            track.source || (track.yandex_track_id ? "yandex_likes" : "youtube"),
          created_at: new Date().toISOString(),
          _isOptimistic: true,
          _addedAt: Date.now(),
        },
        ...prev,
      ]);

      if (String(audio.currentTrackId) === trackKey) {
        audio.resetAudioState();
        setIsLyricsOpen(false);
      }

      setRawTracks((prev) => {
        const updated = prev.filter((t) => String(t.id) !== trackKey);
        writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
        return updated;
      });

      setLikedIds((prev) => {
        if (!prev.has(track.id)) return prev;
        const next = new Set(prev);
        next.delete(track.id);
        writeJsonToStorage(OFFLINE_LIKES_KEY, Array.from(next));
        return next;
      });

      await removeCachedAudio(trackKey).catch(() => {});
      setCachedIds((prev) => {
        if (!prev.has(trackKey)) return prev;
        const next = new Set(prev);
        next.delete(trackKey);
        return next;
      });
      audio.evictTrackFromBlobCache(trackKey);
      setCloudDeleteTrack(null);
    } catch (err) {
      setManagedStatusMessage(
        "Не удалось удалить трек: " + (err?.message || String(err))
      );
    } finally {
      setIsDeletingFromCloud(false);
    }
  }, [
    cloudDeleteTrack,
    isDeletingFromCloud,
    resolveOwnerEmail,
    audio,
    setManagedStatusMessage,
  ]);
  const handleRestoreIgnoredTrack = useCallback(
    async (row) => {
      if (!row?.id) return;
      const key = String(row.id);
      if (restoringIgnoredIds.has(key)) return;

      setRestoringIgnoredIds((prev) => new Set(prev).add(key));
      try {
        if (row._isOptimistic) {
          const email = resolveOwnerEmail();
          if (email && row.youtube_id) {
            await supabase
              .from("ignored_tracks")
              .delete()
              .eq("owner_email", email)
              .eq("youtube_id", row.youtube_id);
          } else if (email && row.yandex_track_id) {
            await supabase
              .from("ignored_tracks")
              .delete()
              .eq("owner_email", email)
              .eq("yandex_track_id", row.yandex_track_id);
          }
        } else {
          const { error } = await supabase
            .from("ignored_tracks")
            .delete()
            .eq("id", row.id);
          if (error) throw new Error(error.message);
        }
        setIgnoredTracks((prev) =>
          prev.filter((item) => String(item.id) !== key)
        );
      } catch (err) {
        setManagedStatusMessage(
          "Не удалось вернуть трек: " + (err?.message || String(err))
        );
      } finally {
        setRestoringIgnoredIds((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [restoringIgnoredIds, resolveOwnerEmail, setManagedStatusMessage]
  );

  const handleToggleLike = useCallback(
    async (track) => {
      const email = resolveOwnerEmail();
      const nextLiked = !likedIds.has(track.id);

      setLikedIds((prev) => {
        const next = new Set(prev);
        if (nextLiked) next.add(track.id);
        else next.delete(track.id);
        writeJsonToStorage(OFFLINE_LIKES_KEY, Array.from(next));
        return next;
      });

      let error = null;
      if (useUserLikesTable && email) {
        if (nextLiked) {
          const res = await supabase
            .from("user_likes")
            .upsert(
              { user_email: email, track_id: track.id },
              { onConflict: "user_email,track_id" }
            );
          error = res.error;
        } else {
          const res = await supabase
            .from("user_likes")
            .delete()
            .eq("user_email", email)
            .eq("track_id", track.id);
          error = res.error;
        }
      } else {
        const res = await supabase
          .from("tracks")
          .update({ is_liked: nextLiked })
          .eq("id", track.id);
        error = res.error;
      }

      if (nextLiked && normalizeSource(track.source) === "yandex_wave") {
        handleSaveWaveTrack(track);
      }
      if (error) {
        setManagedStatusMessage("Не удалось сохранить лайк: " + error.message);
        loadLibrary(email);
      }
    },
    [
      resolveOwnerEmail,
      likedIds,
      useUserLikesTable,
      handleSaveWaveTrack,
      loadLibrary,
      setManagedStatusMessage,
    ]
  );

  const handleLyricsLoaded = useCallback((trackId, lyrics) => {
    setRawTracks((prev) => {
      const updated = prev.map((t) =>
        String(t.id) === String(trackId) ? { ...t, lyrics } : t
      );
      writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
      return updated;
    });
  }, []);

  const handleOpenLyricsEditor = useCallback(
    (targetTrack) => {
      if (!targetTrack) return;
      if (
        ownerEmail &&
        targetTrack.owner_email &&
        normalizeEmail(targetTrack.owner_email) !== ownerEmail
      ) {
        return;
      }
      setEditingLyricsTrack(targetTrack);
    },
    [ownerEmail]
  );

  const currentTrackKey = audio.currentTrack
    ? String(audio.currentTrack.id)
    : "";

  const isCurrentTrackOwned = useMemo(() => {
    if (!audio.currentTrack || !ownerEmail) return true;
    const trackOwner = normalizeEmail(audio.currentTrack.owner_email);
    return !trackOwner || trackOwner === ownerEmail;
  }, [audio.currentTrack, ownerEmail]);

  if (authStatus !== "allowed" || !isValidEmail(ownerEmail)) {
    return (
      <AuthScreen
        status={authStatus === "allowed" ? "unauthenticated" : authStatus}
        userEmail={currentUserEmail}
        error={authError}
        isAuthenticating={isAuthenticating}
        onLogin={handleLogin}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="fixed inset-0 h-screen flex flex-col md:flex-row bg-[#121212] text-[#F5F5F5] overflow-hidden">
      <audio
        ref={audio.primaryAudioRef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
      />
      <audio ref={audio.fallbackAudioRef} preload="auto" playsInline />

      <MobileHeader
        activeView={activeView}
        onSelectView={handleSelectView}
        myCount={myTracks.length}
        likedCount={likedTracks.length}
        yandexWaveCount={yandexWaveTracks.length}
        yandexLikesCount={yandexLikesTracks.length}
        syncEnabled={sync.syncEnabled}
        isSyncingNow={sync.isSyncingNow}
        onToggleSyncEnabled={sync.handleToggleSyncEnabled}
        onSyncNow={sync.handleSyncNow}
        isMuted={audio.isMuted}
        onToggleMute={audio.handleToggleMute}
        onOpenMenu={() => setIsMobileMenuOpen(true)}
      />
      <Sidebar
        activeView={activeView}
        onSelectView={handleSelectView}
        myCount={myTracks.length}
        yandexWaveCount={yandexWaveTracks.length}
        yandexLikesCount={yandexLikesTracks.length}
        friends={friends}
        currentUserName={currentUserName}
        needsDriveReauth={needsDriveReauth}
        isReauthingDrive={isReauthingDrive}
        onReauthDrive={handleReauthDrive}
        onRefresh={handleHardRefresh}
        onLogout={handleLogout}
        isLoading={isLoading}
        syncEnabled={sync.syncEnabled}
        isSyncingNow={sync.isSyncingNow}
        onToggleSyncEnabled={sync.handleToggleSyncEnabled}
        onSyncNow={sync.handleSyncNow}
        volume={audio.volume}
        isMuted={audio.isMuted}
        onToggleMute={audio.handleToggleMute}
        isMobileOpen={isMobileMenuOpen}
        onCloseMobile={() => setIsMobileMenuOpen(false)}
      />

      <div className="flex-1 flex flex-col min-w-0 min-h-0 md:h-full overflow-hidden">
        <TrackList
          tracks={visibleTracks}
          currentTrack={audio.currentTrack}
          cachedIds={cachedIds}
          downloadingIds={downloadingIds}
          savingWaveIds={savingWaveIds}
          copyingFriendIds={copyingFriendIds}
          ownedFingerprints={ownedFingerprints}
          accessToken={accessToken}
          sectionTitle={sectionMeta.title}
          emptyMessage={sectionMeta.empty}
          activeView={activeView}
          onSelectView={handleSelectView}
          myCount={myTracks.length}
          likedCount={likedTracks.length}
          yandexWaveCount={yandexWaveTracks.length}
          yandexLikesCount={yandexLikesTracks.length}
          isYandexWaveView={activeView.type === "yandex_wave"}
          isRefreshingWave={isRefreshingWave}
          waveStatusText={waveStatusText}
          onRefreshWave={handleRefreshWave}
          onSaveWaveTrack={handleSaveWaveTrack}
          onAddFriendTrack={handleAddFriendTrack}
          isDeletedView={activeView.type === "deleted"}
          ignoredTracks={ignoredTracks}
          isLoadingIgnored={isLoadingIgnored}
          restoringIgnoredIds={restoringIgnoredIds}
          onRestoreIgnoredTrack={handleRestoreIgnoredTrack}
          onSelectTrack={audio.handleSelectTrack}
          onToggleLike={handleToggleLike}
          onToggleDownload={handleToggleDownload}
          onRequestCloudDelete={handleRequestCloudDelete}
          statusMessage={statusMessage}
        />

        <PlayerBar
          audioRef={audio.activeAudioProxyRef}
          getActiveAudio={audio.getActiveAudio}
          track={audio.currentTrack}
          isOwnerTrack={isCurrentTrackOwned}
          isPlaying={audio.isPlaying}
          currentTime={audio.currentTime}
          duration={audio.duration}
          shuffle={audio.shuffle}
          repeatMode={audio.repeatMode}
          accessToken={accessToken}
          isLyricsOpen={isLyricsOpen}
          isTrackCached={
            Boolean(currentTrackKey) && cachedIds.has(currentTrackKey)
          }
          isTrackDownloading={
            Boolean(currentTrackKey) && downloadingIds.has(currentTrackKey)
          }
          onTogglePlay={audio.handleTogglePlay}
          onPrev={audio.handlePrev}
          onNext={audio.handleNext}
          onSeekCommit={audio.handleSeekCommit}
          onToggleShuffle={() => audio.setShuffle((s) => !s)}
          onCycleRepeat={audio.cycleRepeat}
          onToggleLike={handleToggleLike}
          onToggleDownload={handleToggleDownload}
          onToggleLyrics={() => setIsLyricsOpen((v) => !v)}
          onOpenLyricsEditor={handleOpenLyricsEditor}
        />
      </div>

      <VolumeBar
        volume={audio.volume}
        isMuted={audio.isMuted}
        onChange={audio.setVolume}
        onToggleMute={audio.handleToggleMute}
      />

      {isLyricsOpen && audio.currentTrack && (
        <LyricsView
          audioRef={audio.activeAudioProxyRef}
          getActiveAudio={audio.getActiveAudio}
          isPlaying={audio.isPlaying}
          track={audio.currentTrack}
          isOwnerTrack={isCurrentTrackOwned}
          currentTime={audio.currentTime}
          duration={audio.duration}
          accessToken={accessToken}
          shuffle={audio.shuffle}
          repeatMode={audio.repeatMode}
          onTogglePlay={audio.handleTogglePlay}
          onPrev={audio.handlePrev}
          onNext={audio.handleNext}
          onSeekCommit={audio.handleSeekCommit}
          onToggleShuffle={() => audio.setShuffle((s) => !s)}
          onCycleRepeat={audio.cycleRepeat}
          onToggleLike={handleToggleLike}
          onClose={() => setIsLyricsOpen(false)}
          onOpenLyricsEditor={handleOpenLyricsEditor}
          onLyricsLoaded={handleLyricsLoaded}
        />
      )}

      <PlayerBars
        cloudDeleteTrack={cloudDeleteTrack}
        isDeletingFromCloud={isDeletingFromCloud}
        onCancelCloudDelete={() => setCloudDeleteTrack(null)}
        onConfirmCloudDelete={handleConfirmCloudDelete}
        editingLyricsTrack={editingLyricsTrack}
        audioRef={audio.activeAudioProxyRef}
        isPlaying={audio.isPlaying}
        onTogglePlay={audio.handleTogglePlay}
        onSeekCommit={audio.handleSeekCommit}
        onCloseLyricsEditor={() => setEditingLyricsTrack(null)}
        onLyricsSaved={handleLyricsLoaded}
      />
    </div>
  );
}
