import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Menu,
  LogOut,
  LogIn,
  Users,
  User,
  Music,
  Heart,
  X,
} from "lucide-react";
import { supabase } from "./lib/supabase";
import {
  clearTokenOnly,
  fetchGoogleUserEmail,
  getSavedSession,
  logoutGoogle,
  refreshTokenSilently,
  requestGoogleToken,
  saveUserSession,
} from "./lib/googleDrive";
import {
  downloadAndCacheAudio,
  getAllCachedTrackIds,
  getAudioObjectUrl,
  getCachedAudio,
  getCoverObjectUrl,
  removeCachedAudio,
  requestPersistentStorage,
} from "./lib/mediaCache";
import AuthScreen from "./components/AuthScreen";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import VolumeBar from "./components/VolumeBar";
import PlayerBar from "./components/PlayerBar";
import LyricsView from "./components/LyricsView";

const FADE_OUT_SECONDS = 4;
const AUTH_CHECK_TIMEOUT_MS = 3000;
const MAKEUP_GAIN_VALUE = 1.25;
const VOLUME_STORAGE_KEY = "player_volume";
const DEFAULT_RESTORE_VOLUME = 0.7;
const PLAYBACK_SYNC_INTERVAL_MS = 5000;
const SEEK_SYNC_DEBOUNCE_MS = 350;
const DEVICE_ID_STORAGE_KEY = "music_player_device_id";

// Ключи локального кэша метаданных, чтобы список треков открывался и без интернета
const CACHED_TRACKS_STORAGE_KEY = "offline_tracks_metadata_v1";
const CACHED_USERS_STORAGE_KEY = "offline_allowed_users_v1";
const CACHED_LIKES_STORAGE_KEY = "offline_liked_ids_v1";

function isMobileViewport() {
  return typeof window !== "undefined" && window.innerWidth < 768;
}

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
}

function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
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

function getMaxShuffleBufferSize(playlistLength) {
  return Math.max(1, Math.floor(playlistLength * 0.7));
}

function readJsonFromStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function getInitialVolume() {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw !== null && raw !== "") {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed >= 0 && parsed <= 1) {
        return parsed;
      }
    }
  } catch {
    // Игнорируем ошибку доступа к localStorage
  }
  return isMobileViewport() ? 1 : 0.8;
}

function getOrCreateDeviceId() {
  try {
    const existing = sessionStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(DEVICE_ID_STORAGE_KEY, generated);
    return generated;
  } catch {
    return `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

function buildRemoteStateKey(row) {
  if (!row) return "";
  const pos = Number.isFinite(Number(row.position_sec))
    ? Number(row.position_sec).toFixed(1)
    : "0.0";
  return `${row.device_id || ""}|${row.track_id || ""}|${row.updated_at || ""}|${pos}`;
}

function seekAudioSafely(audio, targetTime) {
  if (!audio) return;
  const safeTarget =
    Number.isFinite(targetTime) && targetTime > 0 ? targetTime : 0;

  const applySeek = () => {
    const dur = audio.duration;
    const clamped =
      Number.isFinite(dur) && dur > 0
        ? Math.max(0, Math.min(safeTarget, Math.max(0, dur - 0.25)))
        : safeTarget;
    try {
      audio.currentTime = clamped;
    } catch {
      // Игнорируем временную невозможность перемотки до готовности потока
    }
  };

  if (audio.readyState >= 1) {
    applySeek();
  } else {
    audio.addEventListener("loadedmetadata", applySeek, { once: true });
  }
}

export default function App() {
  const initialSession = useMemo(() => {
    const s = getSavedSession();
    const validEmail = isValidEmail(s.userEmail)
      ? normalizeEmail(s.userEmail)
      : null;
    if (!validEmail && s.userEmail) {
      logoutGoogle(null);
    }
    return { ...s, userEmail: validEmail };
  }, []);

  const deviceIdRef = useRef(getOrCreateDeviceId());

  const [authStatus, setAuthStatus] = useState(() =>
    initialSession.userEmail ? "allowed" : "unauthenticated"
  );
  const [authError, setAuthError] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [accessToken, setAccessToken] = useState(
    () => initialSession.accessToken
  );
  const [currentUserEmail, setCurrentUserEmail] = useState(
    () => initialSession.userEmail
  );
  const [savedUserName, setSavedUserName] = useState(
    () => initialSession.userName
  );
  const [allowedUsers, setAllowedUsers] = useState(() =>
    initialSession.userEmail
      ? readJsonFromStorage(CACHED_USERS_STORAGE_KEY, [])
      : []
  );
  const [needsDriveReauth, setNeedsDriveReauth] = useState(
    () => Boolean(initialSession.userEmail) && !initialSession.isTokenValid
  );
  const [isReauthingDrive, setIsReauthingDrive] = useState(false);

  // Единая нормализованная переменная email вошедшего пользователя (строго в нижнем регистре)
  // Используется для «Мои треки», user_likes, записи/чтения playback_state и Realtime-подписки
  const ownerEmail = useMemo(() => {
    const fromState = normalizeEmail(currentUserEmail);
    if (isValidEmail(fromState)) return fromState;
    const fromStorage = normalizeEmail(getSavedSession().userEmail);
    return isValidEmail(fromStorage) ? fromStorage : "";
  }, [currentUserEmail]);

  // Мобильная навигация: шторка меню и выпадающий список друзей
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileFriendsOpen, setIsMobileFriendsOpen] = useState(false);

  // Данные плеера (при наличии сохранённой сессии сразу подхватываем кэш метаданных для офлайна)
  const [rawTracks, setRawTracks] = useState(() =>
    initialSession.userEmail
      ? readJsonFromStorage(CACHED_TRACKS_STORAGE_KEY, [])
      : []
  );
  const [likedIds, setLikedIds] = useState(() =>
    initialSession.userEmail
      ? new Set(readJsonFromStorage(CACHED_LIKES_STORAGE_KEY, []))
      : new Set()
  );
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  const [activeView, setActiveView] = useState({ type: "my" });
  const [currentTrackId, setCurrentTrackId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // Восстанавливаем сохранённую громкость из localStorage (player_volume)
  const [volume, setVolume] = useState(() => getInitialVolume());

  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("all");
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);

  // Офлайн-хранилище IndexedDB: Set сохранённых ID треков и Set скачиваемых прямо сейчас
  const [cachedIds, setCachedIds] = useState(new Set());
  const [downloadingIds, setDownloadingIds] = useState(new Set());

  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Два <audio> элемента: основной (с crossOrigin="anonymous" + Web Audio API)
  // и резервный (без crossOrigin и без Web Audio API для безопасного CORS-fallback)
  const primaryAudioRef = useRef(null);
  const fallbackAudioRef = useRef(null);
  const audioRef = useRef(null);

  // Узлы Web Audio API (эквалайзер «Поп» + компрессор + выходной GainNode)
  const audioCtxRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const boundAudioElRef = useRef(null);
  const eqInputNodeRef = useRef(null);
  const makeupGainNodeRef = useRef(null);
  const outputGainNodeRef = useRef(null);
  const isCorsFallbackRef = useRef(false);
  const currentSourceUrlRef = useRef(null);

  // Громкость и память громкости до Mute
  const volumeRef = useRef(volume);
  const lastVolumeRef = useRef(volume > 0 ? volume : DEFAULT_RESTORE_VOLUME);

  // Состояние текущего воспроизведения и умного перемешивания
  const objectUrlRef = useRef(null);
  const shuffleRef = useRef(shuffle);
  const activePlaylistRef = useRef([]);
  const shuffleHistoryRef = useRef([]);
  const playHistoryRef = useRef([]);
  const playRequestIdRef = useRef(0);
  const playPromiseRef = useRef(null);
  const isTrackLoadingRef = useRef(false);

  // Ссылки для синхронизации воспроизведения между устройствами (Supabase Realtime + опрос)
  const rawTracksRef = useRef(rawTracks);
  const currentTrackIdRef = useRef(currentTrackId);
  const isPlayingRef = useRef(isPlaying);
  const ownerEmailRef = useRef(ownerEmail);
  const isApplyingRemoteSyncRef = useRef(false);
  const hasRestoredInitialPlaybackRef = useRef(false);
  const pendingRemoteSyncRef = useRef(null);
  const pendingSeekSecRef = useRef(null);
  const seekSyncTimerRef = useRef(null);
  const lastAppliedRemoteKeyRef = useRef("");
  const applyRemotePlaybackStateRef = useRef(null);

  useEffect(() => {
    rawTracksRef.current = rawTracks;
  }, [rawTracks]);

  useEffect(() => {
    currentTrackIdRef.current = currentTrackId;
  }, [currentTrackId]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    ownerEmailRef.current = ownerEmail;
  }, [ownerEmail]);

  useEffect(() => {
    volumeRef.current = volume;
    if (volume > 0) {
      lastVolumeRef.current = volume;
    }
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [volume]);

  useEffect(() => {
    shuffleRef.current = shuffle;
  }, [shuffle]);

  // Запрос Persistent Storage и загрузка списка ID скачанных в IndexedDB треков при запуске
  const syncCachedTrackIds = useCallback(async () => {
    const ids = await getAllCachedTrackIds();
    setCachedIds(new Set(ids));
  }, []);

  useEffect(() => {
    requestPersistentStorage();
    syncCachedTrackIds();
  }, [syncCachedTrackIds]);

  // Актуальный email пользователя для всех запросов к playback_state
  const resolveOwnerEmail = useCallback(() => {
    const fromRef = normalizeEmail(ownerEmailRef.current);
    if (isValidEmail(fromRef)) return fromRef;
    const fromStorage = normalizeEmail(getSavedSession().userEmail);
    return isValidEmail(fromStorage) ? fromStorage : "";
  }, []);

  // Отправка актуального состояния воспроизведения в Supabase (playback_state)
  const pushPlaybackState = useCallback(
    async ({ trackId, positionSec, playing }) => {
      const email = resolveOwnerEmail();
      if (!email || !trackId || isApplyingRemoteSyncRef.current) {
        if (!email) {
          console.error(
            "Не удалось записать playback_state: отсутствует owner_email вошедшего пользователя."
          );
        }
        return;
      }

      const safePos =
        Number.isFinite(positionSec) && positionSec >= 0 ? positionSec : 0;

      // Сбрасываем ключ последнего применённого удалённого состояния, так как это устройство стало ведущим
      lastAppliedRemoteKeyRef.current = "";

      try {
        const { error } = await supabase.from("playback_state").upsert(
          {
            owner_email: email,
            track_id: String(trackId),
            position_sec: safePos,
            is_playing: Boolean(playing),
            device_id: deviceIdRef.current,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "owner_email" }
        );

        if (error) {
          console.error(
            "Ошибка записи в Supabase playback_state (upsert):",
            error
          );
        }
      } catch (err) {
        console.error("Исключение при записи в Supabase playback_state:", err);
      }
    },
    [resolveOwnerEmail]
  );

  // Загрузка списка треков, друзей и лайков из Supabase
  const loadLibrary = useCallback(
    async (userEmail) => {
      const email = normalizeEmail(userEmail);
      if (!isValidEmail(email)) return;

      setIsLoading(true);
      setStatusMessage("");

      try {
        const [tracksRes, usersRes, likesRes] = await Promise.all([
          supabase
            .from("tracks")
            .select("*")
            .order("created_at", { ascending: false }),
          supabase.from("allowed_users").select("*"),
          supabase
            .from("user_likes")
            .select("track_id")
            .eq("user_email", email),
        ]);

        if (usersRes.data) {
          setAllowedUsers(usersRes.data);
          try {
            localStorage.setItem(
              CACHED_USERS_STORAGE_KEY,
              JSON.stringify(usersRes.data)
            );
          } catch {
            // Игнорируем переполнение localStorage
          }
          const me = usersRes.data.find(
            (u) => normalizeEmail(u.email) === email
          );
          if (me) {
            const displayName = getUserDisplayName(me);
            setSavedUserName(displayName);
            saveUserSession({ email, name: displayName });
          }
        }

        if (tracksRes.error) {
          setStatusMessage(
            "Ошибка загрузки базы Supabase (доступны скачанные офлайн-треки): " +
              tracksRes.error.message
          );
          await syncCachedTrackIds();
          return;
        }

        const loadedTracks = tracksRes.data || [];
        setRawTracks(loadedTracks);
        try {
          localStorage.setItem(
            CACHED_TRACKS_STORAGE_KEY,
            JSON.stringify(loadedTracks)
          );
        } catch {
          // Игнорируем переполнение localStorage
        }

        let nextLikedList = [];
        if (!likesRes.error && Array.isArray(likesRes.data)) {
          setUseUserLikesTable(true);
          nextLikedList = likesRes.data.map((row) => row.track_id);
        } else {
          setUseUserLikesTable(false);
          nextLikedList = loadedTracks
            .filter((t) => t.is_liked)
            .map((t) => t.id);
        }
        setLikedIds(new Set(nextLikedList));
        try {
          localStorage.setItem(
            CACHED_LIKES_STORAGE_KEY,
            JSON.stringify(nextLikedList)
          );
        } catch {
          // Игнорируем переполнение localStorage
        }

        await syncCachedTrackIds();
      } catch (err) {
        await syncCachedTrackIds();
        setStatusMessage(
          "Офлайн-режим: список загружен из памяти устройства (" +
            (err?.message || "нет сети") +
            ")"
        );
      } finally {
        setIsLoading(false);
      }
    },
    [syncCachedTrackIds]
  );

  // Проверка email в таблице allowed_users (таймаут 3 секунды)
  const checkAllowedUser = useCallback(async (email) => {
    const normalized = normalizeEmail(email);
    const { data, error } = await withTimeout(
      supabase.from("allowed_users").select("*"),
      AUTH_CHECK_TIMEOUT_MS,
      "AUTH_TIMEOUT"
    );

    if (error) {
      throw new Error("Ошибка проверки доступа в Supabase: " + error.message);
    }

    const list = data || [];
    const matched = list.find((u) => normalizeEmail(u.email) === normalized);
    return { list, matched };
  }, []);

  // Проверка нового входа через токен Google
  const verifySessionWithToken = useCallback(
    async (token) => {
      setAuthStatus("checking");
      setAuthError("");

      try {
        const { email: rawEmail, displayName } = await fetchGoogleUserEmail(
          token,
          AUTH_CHECK_TIMEOUT_MS
        );
        const normalizedEmail = normalizeEmail(rawEmail);
        ownerEmailRef.current = normalizedEmail;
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
            ? "Превышено время проверки доступа (3 сек). Проверь интернет и попробуй снова."
            : err.message
        );
        setAuthStatus("unauthenticated");
      }
    },
    [checkAllowedUser, loadLibrary]
  );

  // Старт приложения
  useEffect(() => {
    let active = true;
    const session = getSavedSession();
    const sessionEmail = normalizeEmail(session.userEmail);

    if (!isValidEmail(sessionEmail)) {
      setAuthStatus("unauthenticated");
      return () => {
        active = false;
      };
    }

    ownerEmailRef.current = sessionEmail;
    loadLibrary(sessionEmail);

    checkAllowedUser(sessionEmail)
      .then(({ list, matched }) => {
        if (!active) return;
        if (!matched) {
          logoutGoogle(null);
          setAuthStatus("denied");
          return;
        }
        const resolvedName = getUserDisplayName(matched);
        setAllowedUsers(list);
        setSavedUserName(resolvedName);
        saveUserSession({ email: sessionEmail, name: resolvedName });
      })
      .catch(() => {
        // Офлайн или таймаут: оставляем в плеере для работы локального кэша
      });

    if (!session.isTokenValid) {
      refreshTokenSilently(sessionEmail)
        .then((newToken) => {
          if (!active) return;
          setAccessToken(newToken);
          setNeedsDriveReauth(false);
        })
        .catch(() => {
          if (!active) return;
          setNeedsDriveReauth(true);
        });
    }

    return () => {
      active = false;
    };
  }, [checkAllowedUser, loadLibrary]);

  // Тихое фоновое обновление токена за 2 минуты до истечения
  useEffect(() => {
    if (authStatus !== "allowed" || !ownerEmail) return;
    const session = getSavedSession();
    if (!session.isTokenValid || !session.expiresAt) return;

    const refreshDelay = Math.max(
      10_000,
      session.expiresAt - Date.now() - 120_000
    );

    const timer = setTimeout(() => {
      refreshTokenSilently(ownerEmail)
        .then((newToken) => {
          setAccessToken(newToken);
          setNeedsDriveReauth(false);
        })
        .catch(() => {
          setNeedsDriveReauth(true);
        });
    }, refreshDelay);

    return () => clearTimeout(timer);
  }, [authStatus, accessToken, ownerEmail]);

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
    setStatusMessage("");
    try {
      let token;
      try {
        token = await requestGoogleToken({
          prompt: "",
          hint: ownerEmail || "",
          timeoutMs: 15_000,
        });
      } catch {
        token = await requestGoogleToken({
          prompt: "select_account",
          hint: ownerEmail || "",
          timeoutMs: 60_000,
        });
      }
      setAccessToken(token);
      setNeedsDriveReauth(false);
    } catch (err) {
      setStatusMessage("Не удалось обновить доступ к Диску: " + err.message);
    } finally {
      setIsReauthingDrive(false);
    }
  };

  // Закрытие и сброс Web Audio API при выходе
  const teardownAudioGraph = useCallback(() => {
    if (sourceNodeRef.current) {
      try {
        sourceNodeRef.current.disconnect();
      } catch {
        // Игнорируем ошибку отключения
      }
      sourceNodeRef.current = null;
    }
    boundAudioElRef.current = null;
    eqInputNodeRef.current = null;
    makeupGainNodeRef.current = null;
    outputGainNodeRef.current = null;

    if (audioCtxRef.current) {
      try {
        audioCtxRef.current.close();
      } catch {
        // Игнорируем ошибку закрытия AudioContext
      }
      audioCtxRef.current = null;
    }
  }, []);

  const handleLogout = () => {
    if (seekSyncTimerRef.current) {
      clearTimeout(seekSyncTimerRef.current);
      seekSyncTimerRef.current = null;
    }

    playRequestIdRef.current += 1;
    isTrackLoadingRef.current = false;
    playPromiseRef.current = null;
    isCorsFallbackRef.current = false;
    currentSourceUrlRef.current = null;
    hasRestoredInitialPlaybackRef.current = false;
    pendingRemoteSyncRef.current = null;
    pendingSeekSecRef.current = null;
    lastAppliedRemoteKeyRef.current = "";
    ownerEmailRef.current = "";
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setIsMobileMenuOpen(false);
    setIsMobileFriendsOpen(false);

    [primaryAudioRef.current, fallbackAudioRef.current].forEach((el) => {
      if (el) {
        el.pause();
        el.removeAttribute("src");
        el.load();
      }
    });
    audioRef.current = null;
    teardownAudioGraph();

    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    localStorage.removeItem(CACHED_TRACKS_STORAGE_KEY);
    localStorage.removeItem(CACHED_USERS_STORAGE_KEY);
    localStorage.removeItem(CACHED_LIKES_STORAGE_KEY);

    logoutGoogle(accessToken);
    setAccessToken(null);
    setCurrentUserEmail(null);
    setSavedUserName("");
    setAllowedUsers([]);
    setRawTracks([]);
    setLikedIds(new Set());
    setDownloadingIds(new Set());
    setCurrentTrackId(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
    setIsLyricsOpen(false);
    setNeedsDriveReauth(false);
    setActiveView({ type: "my" });
    setStatusMessage("");
    setAuthError("");
    setAuthStatus("unauthenticated");
  };

  const tracks = useMemo(() => {
    return rawTracks.map((t) => ({
      ...t,
      is_liked: likedIds.has(t.id),
    }));
  }, [rawTracks, likedIds]);

  const currentTrack = useMemo(
    () => tracks.find((t) => String(t.id) === String(currentTrackId)) || null,
    [tracks, currentTrackId]
  );

  const currentUserName = useMemo(() => {
    const me = allowedUsers.find(
      (u) => normalizeEmail(u.email) === ownerEmail
    );
    if (me) return getUserDisplayName(me);
    return savedUserName;
  }, [allowedUsers, ownerEmail, savedUserName]);

  const myTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter((t) => normalizeEmail(t.owner_email) === ownerEmail);
  }, [tracks, ownerEmail]);

  const likedTracks = useMemo(
    () => tracks.filter((t) => t.is_liked),
    [tracks]
  );

  const friends = useMemo(() => {
    return allowedUsers
      .filter((u) => {
        const em = normalizeEmail(u.email);
        return em && em !== ownerEmail;
      })
      .map((u) => {
        const em = normalizeEmail(u.email);
        const count = tracks.filter(
          (t) => normalizeEmail(t.owner_email) === em
        ).length;
        return {
          email: em,
          name: getUserDisplayName(u),
          count,
        };
      });
  }, [allowedUsers, ownerEmail, tracks]);

  const visibleTracks = useMemo(() => {
    if (activeView.type === "my") return myTracks;
    if (activeView.type === "liked") return likedTracks;
    if (activeView.type === "friend") {
      return tracks.filter(
        (t) => normalizeEmail(t.owner_email) === activeView.email
      );
    }
    return myTracks;
  }, [activeView, myTracks, likedTracks, tracks]);

  useEffect(() => {
    activePlaylistRef.current =
      visibleTracks.length > 0 ? visibleTracks : tracks;
  }, [visibleTracks, tracks]);

  const sectionMeta = useMemo(() => {
    if (activeView.type === "friend") {
      return {
        title: `Друзья · ${activeView.name}`,
        empty: `У пользователя ${activeView.name} пока нет загруженных треков.`,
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
        "В «Моих треках» пока нет музыки. Загрузи треки через Telegram-бота или проверь owner_email в Supabase.",
    };
  }, [activeView]);

  // Сброс буфера перемешивания и стека истории при смене вкладки / раздела
  const handleSelectView = useCallback((view) => {
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setActiveView(view);
    setIsMobileFriendsOpen(false);
    setIsMobileMenuOpen(false);
  }, []);

  // Сброс буфера перемешивания и стека истории при включении/выключении Shuffle
  const handleToggleShuffle = useCallback(() => {
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setShuffle((prev) => !prev);
  }, []);

  // Инициализация Web Audio API:
  // primaryAudio -> Эквалайзер «Поп» -> DynamicsCompressorNode -> GainNode (1.25) -> outputGain -> destination
  const ensureAudioGraph = useCallback(() => {
    const audio = primaryAudioRef.current;
    if (!audio) return false;

    try {
      if (!audioCtxRef.current) {
        const AudioContextClass =
          window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return false;

        const ctx = new AudioContextClass();

        // Фиксированный эквалайзер «Поп» (подключается ДО компрессора)
        const lowShelf = ctx.createBiquadFilter();
        lowShelf.type = "lowshelf";
        lowShelf.frequency.value = 100; // ~60–150 Гц
        lowShelf.gain.value = 3.5; // +3…+4 дБ

        const lowMid = ctx.createBiquadFilter();
        lowMid.type = "peaking";
        lowMid.frequency.value = 500; // ~500 Гц
        lowMid.Q.value = 1.0;
        lowMid.gain.value = -1.5; // -1.5 дБ

        const highShelf = ctx.createBiquadFilter();
        highShelf.type = "highshelf";
        highShelf.frequency.value = 6000; // ~4–12 кГц
        highShelf.gain.value = 3.5; // +3…+4 дБ

        // Выравнивание громкости: компрессор
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -24;
        compressor.knee.value = 30;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;

        // Выходное усиление после компрессора (1.25)
        const makeupGain = ctx.createGain();
        makeupGain.gain.value = MAKEUP_GAIN_VALUE;

        // Пользовательская громкость и плавное затухание за 4 секунды до конца
        const outputGain = ctx.createGain();
        outputGain.gain.value = volumeRef.current;

        lowShelf.connect(lowMid);
        lowMid.connect(highShelf);
        highShelf.connect(compressor);
        compressor.connect(makeupGain);
        makeupGain.connect(outputGain);
        outputGain.connect(ctx.destination);

        audioCtxRef.current = ctx;
        eqInputNodeRef.current = lowShelf;
        makeupGainNodeRef.current = makeupGain;
        outputGainNodeRef.current = outputGain;
      }

      if (!sourceNodeRef.current || boundAudioElRef.current !== audio) {
        if (sourceNodeRef.current) {
          try {
            sourceNodeRef.current.disconnect();
          } catch {
            // Игнорируем ошибку отключения старого узла
          }
        }
        const source = audioCtxRef.current.createMediaElementSource(audio);
        source.connect(eqInputNodeRef.current);
        sourceNodeRef.current = source;
        boundAudioElRef.current = audio;
      }

      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }

      return true;
    } catch (err) {
      console.warn(
        "Web Audio API недоступен, используется обычный <audio>:",
        err
      );
      return false;
    }
  }, []);

  // Синхронное применение актуальной громкости и плавного fade-out ко всем <audio> и Web Audio API
  const applyVolumeWithFade = useCallback(({ immediate = false } = {}) => {
    const activeAudio = audioRef.current || primaryAudioRef.current;
    const primaryAudio = primaryAudioRef.current;
    const fallbackAudio = fallbackAudioRef.current;

    let fadeFactor = 1;
    if (activeAudio) {
      const dur = activeAudio.duration;
      const cur = activeAudio.currentTime;
      if (Number.isFinite(dur) && dur > FADE_OUT_SECONDS * 2) {
        const remaining = dur - cur;
        if (remaining <= FADE_OUT_SECONDS) {
          fadeFactor = Math.max(0, remaining / FADE_OUT_SECONDS);
        }
      }
    }

    const baseVolume = Math.max(0, Math.min(1, volumeRef.current));
    const targetLinear = Math.max(0, Math.min(1, baseVolume * fadeFactor));

    // 1. Синхронизируем primaryAudio и цепочку Web Audio API
    if (
      !isCorsFallbackRef.current &&
      outputGainNodeRef.current &&
      audioCtxRef.current &&
      boundAudioElRef.current === primaryAudio
    ) {
      if (primaryAudio) {
        primaryAudio.muted = false;
        primaryAudio.volume = 1;
      }
      const now = audioCtxRef.current.currentTime;
      if (immediate) {
        outputGainNodeRef.current.gain.cancelScheduledValues(now);
        outputGainNodeRef.current.gain.setValueAtTime(targetLinear, now);
      } else {
        outputGainNodeRef.current.gain.setTargetAtTime(targetLinear, now, 0.04);
      }
    } else if (primaryAudio) {
      primaryAudio.muted = baseVolume === 0;
      primaryAudio.volume = targetLinear;
    }

    // 2. Синхронно обновляем резервный fallbackAudio
    if (fallbackAudio) {
      fallbackAudio.muted = baseVolume === 0;
      fallbackAudio.volume = targetLinear;
    }
  }, []);

  useEffect(() => {
    applyVolumeWithFade({ immediate: true });
  }, [volume, applyVolumeWithFade]);

  // Синхронизация начальной ссылки audioRef и громкости после входа
  useEffect(() => {
    if (authStatus !== "allowed") return;
    if (!audioRef.current && primaryAudioRef.current) {
      audioRef.current = primaryAudioRef.current;
    }
    applyVolumeWithFade({ immediate: true });
  }, [authStatus, applyVolumeWithFade]);

  // Изменение громкости с ползунка (с сохранением в localStorage и lastVolumeRef)
  const handleVolumeChange = useCallback(
    (nextVol) => {
      const numeric = Number(nextVol);
      const clamped = Number.isFinite(numeric)
        ? Math.max(0, Math.min(1, numeric))
        : DEFAULT_RESTORE_VOLUME;

      if (clamped > 0) {
        lastVolumeRef.current = clamped;
      }

      volumeRef.current = clamped;
      setVolume(clamped);

      try {
        localStorage.setItem(VOLUME_STORAGE_KEY, String(clamped));
      } catch {
        // Игнорируем ошибку записи localStorage
      }

      applyVolumeWithFade({ immediate: true });
    },
    [applyVolumeWithFade]
  );

  // Mute / Unmute: запоминает последнюю громкость (> 0) и возвращает именно её, а не 100%
  const handleToggleMute = useCallback(() => {
    const currentVol = volumeRef.current;
    let nextVolume;

    if (currentVol > 0) {
      lastVolumeRef.current = currentVol;
      nextVolume = 0;
    } else {
      nextVolume =
        lastVolumeRef.current > 0
          ? lastVolumeRef.current
          : DEFAULT_RESTORE_VOLUME;
    }

    volumeRef.current = nextVolume;
    setVolume(nextVolume);

    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(nextVolume));
    } catch {
      // Игнорируем ошибку записи localStorage
    }

    applyVolumeWithFade({ immediate: true });
  }, [applyVolumeWithFade]);

  // Запись трека в стек истории («Назад») и 70%-ный буфер перемешивания
  const recordTrackHistory = useCallback(
    (trackId, { fromHistory = false } = {}) => {
      if (!trackId) return;

      if (!fromHistory) {
        const stack = playHistoryRef.current;
        if (stack[stack.length - 1] !== trackId) {
          stack.push(trackId);
          if (stack.length > 500) {
            playHistoryRef.current = stack.slice(-500);
          }
        }
      }

      if (shuffleRef.current) {
        const activePlaylist = activePlaylistRef.current;
        const maxSize = getMaxShuffleBufferSize(activePlaylist.length);
        const nextBuf = shuffleHistoryRef.current.filter(
          (id) => id !== trackId
        );
        nextBuf.push(trackId);
        shuffleHistoryRef.current = nextBuf.slice(-maxSize);
      }
    },
    []
  );

  // Безопасный CORS-fallback: отключает Web Audio и перезапускает трек на чистом <audio> без crossOrigin
  const activateCorsFallback = useCallback(
    async (sourceUrl, requestId, resumePositionSec = 0) => {
      const fallbackAudio = fallbackAudioRef.current;
      const primaryAudio = primaryAudioRef.current;
      if (!fallbackAudio || !sourceUrl) return;
      if (isCorsFallbackRef.current) return;
      if (requestId !== playRequestIdRef.current) return;

      console.warn(
        "Ошибка загрузки аудио с crossOrigin/Web Audio (CORS) — переключаюсь на обычный <audio> без crossOrigin."
      );

      isCorsFallbackRef.current = true;
      audioRef.current = fallbackAudio;

      if (primaryAudio) {
        primaryAudio.pause();
        primaryAudio.removeAttribute("src");
        primaryAudio.load();
      }

      const effectiveVolume = Math.max(0, Math.min(1, volumeRef.current));
      fallbackAudio.src = sourceUrl;
      fallbackAudio.muted = effectiveVolume === 0;
      fallbackAudio.volume = effectiveVolume;

      if (resumePositionSec > 0) {
        seekAudioSafely(fallbackAudio, resumePositionSec);
      }

      try {
        const playPromise = fallbackAudio.play();
        playPromiseRef.current = playPromise;
        if (playPromise !== undefined) {
          await playPromise;
        }
        if (requestId === playRequestIdRef.current) {
          setIsPlaying(true);
          setStatusMessage("");
          if (currentTrackIdRef.current) {
            pushPlaybackState({
              trackId: currentTrackIdRef.current,
              positionSec: fallbackAudio.currentTime || resumePositionSec,
              playing: true,
            });
          }
        }
      } catch (err) {
        if (requestId !== playRequestIdRef.current) return;
        if (err?.name === "AbortError") return;
        setIsPlaying(false);
        setStatusMessage(
          "Ошибка воспроизведения: " + (err?.message || String(err))
        );
      } finally {
        if (requestId === playRequestIdRef.current) {
          playPromiseRef.current = null;
          isTrackLoadingRef.current = false;
        }
      }
    },
    [pushPlaybackState]
  );

  /**
   * Загрузка аудио для воспроизведения:
   * 1. Сначала мгновенно проверяем IndexedDB (getCachedAudio) — работает полностью офлайн.
   * 2. Если трека нет в IndexedDB — загружаем с Google Диска с тихим обновлением токена при 401.
   */
  const loadAudioWithSilentRefresh = useCallback(
    async (track) => {
      const trackIdStr = String(track.id);

      // Шаг 1: мгновенное локальное воспроизведение из IndexedDB без интернета и Google Диска
      const localBlob = await getCachedAudio(trackIdStr);
      if (localBlob) {
        return URL.createObjectURL(localBlob);
      }

      // Шаг 2: загрузка с Google Диска
      const session = getSavedSession();
      let token = accessToken || session.accessToken;

      try {
        return await getAudioObjectUrl(trackIdStr, track.drive_audio_id, token);
      } catch (err) {
        if (err.message !== "AUTH_REQUIRED" && err.message !== "AUTH_EXPIRED") {
          throw err;
        }

        try {
          const freshToken = await refreshTokenSilently(resolveOwnerEmail());
          setAccessToken(freshToken);
          setNeedsDriveReauth(false);
          return await getAudioObjectUrl(
            trackIdStr,
            track.drive_audio_id,
            freshToken
          );
        } catch {
          setNeedsDriveReauth(true);
          throw new Error(
            "Нужно обновить доступ к Google Диску — нажми «Войти» вверху экрана."
          );
        }
      }
    },
    [accessToken, resolveOwnerEmail]
  );

  /**
   * Применение удалённого состояния воспроизведения (с другого устройства или при первом входе):
   * подгружает трек (сначала из IndexedDB, иначе с Google Диска) и ставит на паузу
   * на точной секунде position_sec.
   */
  const applyRemotePlaybackState = useCallback(
    async (remoteState) => {
      if (!remoteState || !remoteState.track_id) return;

      const remoteKey = buildRemoteStateKey(remoteState);
      if (remoteKey && remoteKey === lastAppliedRemoteKeyRef.current) {
        return;
      }

      const targetTrackId = String(remoteState.track_id);
      const targetPos =
        Number.isFinite(Number(remoteState.position_sec)) &&
        Number(remoteState.position_sec) >= 0
          ? Number(remoteState.position_sec)
          : 0;

      const list = rawTracksRef.current || [];
      const foundTrack = list.find((t) => String(t.id) === targetTrackId);

      // Если список треков ещё не загрузился из Supabase — откладываем применение
      if (!foundTrack) {
        pendingRemoteSyncRef.current = remoteState;
        return;
      }

      lastAppliedRemoteKeyRef.current = remoteKey;
      pendingRemoteSyncRef.current = null;
      const requestId = ++playRequestIdRef.current;
      isApplyingRemoteSyncRef.current = true;
      isTrackLoadingRef.current = true;

      try {
        // Безопасно дожидаемся активного play(), чтобы избежать ошибки Chrome play()/pause()
        if (playPromiseRef.current) {
          try {
            await playPromiseRef.current;
          } catch {
            // Игнорируем отменённый play()
          }
          playPromiseRef.current = null;
        }

        if (requestId !== playRequestIdRef.current) return;

        // Если на этом устройстве уже загружен тот же самый трек — просто ставим на паузу и перематываем
        if (
          String(currentTrackIdRef.current) === targetTrackId &&
          currentSourceUrlRef.current &&
          audioRef.current
        ) {
          audioRef.current.pause();
          seekAudioSafely(audioRef.current, targetPos);
          setCurrentTime(targetPos);
          setIsPlaying(false);
          applyVolumeWithFade({ immediate: true });
          return;
        }

        // Останавливаем оба тега <audio> перед подгрузкой нового трека
        [primaryAudioRef.current, fallbackAudioRef.current].forEach((el) => {
          if (el) el.pause();
        });

        setCurrentTrackId(foundTrack.id);
        setCurrentTime(targetPos);
        setDuration(Number(foundTrack.duration) || 0);
        setIsPlaying(false);
        pendingSeekSecRef.current = {
          trackId: String(foundTrack.id),
          positionSec: targetPos,
        };

        // Пытаемся подгрузить аудио (сначала IndexedDB, иначе Google Диск)
        let url = null;
        try {
          url = await loadAudioWithSilentRefresh(foundTrack);
        } catch {
          // Если токен Диска истёк и трек не скачан — оставляем карточку трека и сохранённую секунду;
          // при нажатии Play трек догрузится и встанет на targetPos через pendingSeekSecRef.
          currentSourceUrlRef.current = null;
          return;
        }

        if (requestId !== playRequestIdRef.current) {
          if (url && url.startsWith("blob:")) URL.revokeObjectURL(url);
          return;
        }

        if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = url.startsWith("blob:") ? url : null;
        currentSourceUrlRef.current = url;

        const targetAudio = primaryAudioRef.current || fallbackAudioRef.current;
        if (!targetAudio) return;

        isCorsFallbackRef.current = targetAudio !== primaryAudioRef.current;
        audioRef.current = targetAudio;
        targetAudio.src = url;
        targetAudio.load();
        seekAudioSafely(targetAudio, targetPos);
        applyVolumeWithFade({ immediate: true });
        pendingSeekSecRef.current = null;
      } finally {
        if (requestId === playRequestIdRef.current) {
          isTrackLoadingRef.current = false;
        }
        isApplyingRemoteSyncRef.current = false;
      }
    },
    [applyVolumeWithFade, loadAudioWithSilentRefresh]
  );

  useEffect(() => {
    applyRemotePlaybackStateRef.current = applyRemotePlaybackState;
  }, [applyRemotePlaybackState]);

  // Если удалённое событие пришло до загрузки треков — применяем его, как только треки появились
  useEffect(() => {
    if (
      authStatus === "allowed" &&
      rawTracks.length > 0 &&
      pendingRemoteSyncRef.current
    ) {
      const pending = pendingRemoteSyncRef.current;
      pendingRemoteSyncRef.current = null;
      applyRemotePlaybackState(pending);
    }
  }, [authStatus, rawTracks, applyRemotePlaybackState]);

  // Первичное восстановление последней позиции из playback_state при открытии плеера
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !ownerEmail ||
      rawTracks.length === 0 ||
      hasRestoredInitialPlaybackRef.current
    ) {
      return;
    }

    hasRestoredInitialPlaybackRef.current = true;
    let active = true;

    supabase
      .from("playback_state")
      .select("*")
      .eq("owner_email", ownerEmail)
      .maybeSingle()
      .then(({ data, error }) => {
        if (error) {
          console.error(
            "Ошибка первичного чтения playback_state из Supabase:",
            error
          );
          return;
        }
        if (!active || !data || !data.track_id) return;
        // Если пользователь уже успел сам запустить какой-то трек — не перебиваем его
        if (
          currentTrackIdRef.current ||
          isPlayingRef.current ||
          playRequestIdRef.current > 0
        ) {
          return;
        }
        applyRemotePlaybackStateRef.current?.(data);
      })
      .catch((err) => {
        console.error("Исключение при первичном чтении playback_state:", err);
      });

    return () => {
      active = false;
    };
  }, [authStatus, ownerEmail, rawTracks.length]);

  // Подписка на изменения playback_state в реальном времени (Supabase Realtime)
  useEffect(() => {
    if (authStatus !== "allowed" || !ownerEmail) return;

    const channel = supabase
      .channel(`playback-state-${ownerEmail}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "playback_state",
          filter: `owner_email=eq.${ownerEmail}`,
        },
        (payload) => {
          const row = payload?.new;
          if (!row || !row.track_id) return;
          // Игнорируем собственные обновления от текущей вкладки/устройства
          if (row.device_id === deviceIdRef.current) return;
          applyRemotePlaybackStateRef.current?.(row);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authStatus, ownerEmail]);

  // Запасной опрос playback_state раз в 5 секунд (когда музыка на текущем устройстве стоит на паузе),
  // чтобы второе устройство гарантированно подхватывало трек и секунду даже при задержке WebSocket Realtime
  useEffect(() => {
    if (authStatus !== "allowed" || !ownerEmail || isPlaying) return;

    let active = true;

    const pollRemotePlaybackState = async () => {
      if (
        !active ||
        isPlayingRef.current ||
        isTrackLoadingRef.current ||
        isApplyingRemoteSyncRef.current
      ) {
        return;
      }

      const activeAudio = audioRef.current;
      if (activeAudio && !activeAudio.paused) return;

      try {
        const { data, error } = await supabase
          .from("playback_state")
          .select("*")
          .eq("owner_email", ownerEmail)
          .maybeSingle();

        if (error) {
          console.error(
            "Ошибка фонового опроса playback_state из Supabase:",
            error
          );
          return;
        }

        if (!active || !data || !data.track_id) return;
        if (data.device_id === deviceIdRef.current) return;

        const remoteKey = buildRemoteStateKey(data);
        if (remoteKey && remoteKey === lastAppliedRemoteKeyRef.current) {
          return;
        }

        applyRemotePlaybackStateRef.current?.(data);
      } catch (err) {
        console.error("Исключение при фоновом опросе playback_state:", err);
      }
    };

    const timer = setInterval(
      pollRemotePlaybackState,
      PLAYBACK_SYNC_INTERVAL_MS
    );

    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        pollRemotePlaybackState();
      }
    };
    document.addEventListener("visibilitychange", onVisibilityChange);

    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [authStatus, ownerEmail, isPlaying]);

  // Периодическая синхронизация позиции каждые 5 секунд во время воспроизведения
  useEffect(() => {
    if (authStatus !== "allowed" || !isPlaying || !currentTrackId) return;

    const timer = setInterval(() => {
      const audio = audioRef.current;
      if (!audio || audio.paused || isTrackLoadingRef.current) return;
      pushPlaybackState({
        trackId: currentTrackIdRef.current,
        positionSec: audio.currentTime,
        playing: true,
      });
    }, PLAYBACK_SYNC_INTERVAL_MS);

    return () => clearInterval(timer);
  }, [authStatus, isPlaying, currentTrackId, pushPlaybackState]);

  /**
   * Кнопка скачивания/удаления трека в постоянное хранилище IndexedDB (стиль Яндекс Музыки).
   */
  const handleToggleDownload = useCallback(
    async (track) => {
      if (!track) return;
      const trackIdStr = String(track.id);

      if (downloadingIds.has(trackIdStr)) return;

      // Повторный клик по зелёной иконке удаляет трек из IndexedDB
      if (cachedIds.has(trackIdStr)) {
        try {
          await removeCachedAudio(trackIdStr);
          setCachedIds((prev) => {
            const next = new Set(prev);
            next.delete(trackIdStr);
            return next;
          });
        } catch (err) {
          setStatusMessage(
            "Не удалось удалить трек из кэша: " + (err?.message || String(err))
          );
        }
        return;
      }

      // Скачивание трека в IndexedDB
      setDownloadingIds((prev) => new Set(prev).add(trackIdStr));
      setStatusMessage("");

      try {
        await requestPersistentStorage();

        const session = getSavedSession();
        let token = accessToken || session.accessToken;

        try {
          await downloadAndCacheAudio(trackIdStr, track.drive_audio_id, token);
        } catch (err) {
          if (
            err.message !== "AUTH_REQUIRED" &&
            err.message !== "AUTH_EXPIRED"
          ) {
            throw err;
          }

          try {
            const freshToken = await refreshTokenSilently(resolveOwnerEmail());
            setAccessToken(freshToken);
            setNeedsDriveReauth(false);
            await downloadAndCacheAudio(
              trackIdStr,
              track.drive_audio_id,
              freshToken
            );
          } catch {
            setNeedsDriveReauth(true);
            throw new Error(
              "Нужно обновить доступ к Google Диску для скачивания трека."
            );
          }
        }

        setCachedIds((prev) => new Set(prev).add(trackIdStr));
      } catch (err) {
        setStatusMessage(
          "Ошибка скачивания трека: " + (err?.message || String(err))
        );
      } finally {
        setDownloadingIds((prev) => {
          const next = new Set(prev);
          next.delete(trackIdStr);
          return next;
        });
      }
    },
    [accessToken, cachedIds, downloadingIds, resolveOwnerEmail]
  );

  // Запуск конкретного трека
  const playTrack = useCallback(
    async (track, options = {}) => {
      if (!track) return;
      const primaryAudio = primaryAudioRef.current;
      const fallbackAudio = fallbackAudioRef.current;
      if (!primaryAudio && !fallbackAudio) return;

      const requestId = ++playRequestIdRef.current;
      isTrackLoadingRef.current = true;
      currentSourceUrlRef.current = null;

      // Если есть отложенная стартовая секунда (например, после синхронизации без токена Диска)
      let startSec = Number.isFinite(options.startTime) ? options.startTime : 0;
      if (
        startSec === 0 &&
        pendingSeekSecRef.current &&
        pendingSeekSecRef.current.trackId === String(track.id)
      ) {
        startSec = pendingSeekSecRef.current.positionSec || 0;
      }
      pendingSeekSecRef.current = null;

      currentTrackIdRef.current = track.id;
      setCurrentTrackId(track.id);
      setCurrentTime(startSec);
      setDuration(Number(track.duration) || 0);
      setStatusMessage("");

      recordTrackHistory(track.id, options);

      // Фиксируем выбранный трек в playback_state сразу при запуске, не дожидаясь окончания загрузки файла
      pushPlaybackState({
        trackId: track.id,
        positionSec: startSec,
        playing: true,
      });

      // Останавливаем резервный элемент, если прошлый трек играл в fallback-режиме
      if (fallbackAudio) {
        fallbackAudio.pause();
        fallbackAudio.removeAttribute("src");
        fallbackAudio.load();
      }

      // 1. Синхронно внутри клика инициализируем/возобновляем AudioContext (ctx.resume())
      // и вызываем только audio.load() без гонки play()/pause()
      const webAudioReady = ensureAudioGraph();
      const targetAudio =
        webAudioReady && primaryAudio ? primaryAudio : fallbackAudio;
      isCorsFallbackRef.current = !(webAudioReady && primaryAudio);
      audioRef.current = targetAudio;

      applyVolumeWithFade({ immediate: true });
      targetAudio.load();

      try {
        const url = await loadAudioWithSilentRefresh(track);

        if (requestId !== playRequestIdRef.current) {
          if (url.startsWith("blob:")) URL.revokeObjectURL(url);
          return;
        }

        if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = url.startsWith("blob:") ? url : null;
        currentSourceUrlRef.current = url;

        // 2. Подставляем готовый URL, выставляем актуальную громкость и запускаем воспроизведение
        targetAudio.src = url;
        if (startSec > 0) {
          seekAudioSafely(targetAudio, startSec);
        }

        if (
          !isCorsFallbackRef.current &&
          audioCtxRef.current?.state === "suspended"
        ) {
          await audioCtxRef.current.resume().catch(() => {});
        }
        applyVolumeWithFade({ immediate: true });

        const playPromise = targetAudio.play();
        playPromiseRef.current = playPromise;

        if (playPromise !== undefined) {
          await playPromise;
        }

        if (requestId !== playRequestIdRef.current) return;

        setIsPlaying(true);

        // Обновляем playback_state после фактического старта аудио
        pushPlaybackState({
          trackId: track.id,
          positionSec: targetAudio.currentTime || startSec,
          playing: true,
        });
      } catch (err) {
        if (requestId !== playRequestIdRef.current) return;
        if (err?.name === "AbortError") return;

        // Если возникла ошибка загрузки/CORS при использовании primaryAudio с crossOrigin —
        // автоматически переключаемся на обычный <audio> без crossOrigin
        if (
          !isCorsFallbackRef.current &&
          currentSourceUrlRef.current &&
          (err?.name === "NotSupportedError" || primaryAudio?.error)
        ) {
          await activateCorsFallback(
            currentSourceUrlRef.current,
            requestId,
            startSec
          );
          return;
        }

        setIsPlaying(false);
        setStatusMessage(
          "Ошибка воспроизведения: " + (err?.message || String(err))
        );
      } finally {
        if (requestId === playRequestIdRef.current) {
          playPromiseRef.current = null;
          isTrackLoadingRef.current = false;
        }
      }
    },
    [
      ensureAudioGraph,
      loadAudioWithSilentRefresh,
      recordTrackHistory,
      activateCorsFallback,
      applyVolumeWithFade,
      pushPlaybackState,
    ]
  );

  const handleSelectTrack = (track) => {
    if (
      currentTrack?.id === track.id &&
      currentSourceUrlRef.current &&
      !isTrackLoadingRef.current
    ) {
      setIsLyricsOpen(true);
      return;
    }
    playTrack(track);
  };

  const handleTogglePlay = useCallback(async () => {
    const audio = audioRef.current || primaryAudioRef.current;
    if (!audio || !currentTrack) return;

    if (isTrackLoadingRef.current) return;

    if (!currentSourceUrlRef.current) {
      playTrack(currentTrack);
      return;
    }

    // При клике Play обязательно возобновляем AudioContext, если активна Web Audio цепочка
    if (!isCorsFallbackRef.current && audio === primaryAudioRef.current) {
      ensureAudioGraph();
      if (audioCtxRef.current?.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    }

    applyVolumeWithFade({ immediate: true });

    if (audio.paused) {
      try {
        const playPromise = audio.play();
        playPromiseRef.current = playPromise;
        if (playPromise !== undefined) {
          await playPromise;
        }
        setIsPlaying(true);
        pushPlaybackState({
          trackId: currentTrack.id,
          positionSec: audio.currentTime,
          playing: true,
        });
      } catch (err) {
        if (err?.name !== "AbortError") {
          setStatusMessage(
            "Ошибка воспроизведения: " + (err?.message || String(err))
          );
        }
      } finally {
        playPromiseRef.current = null;
      }
    } else {
      if (playPromiseRef.current) {
        try {
          await playPromiseRef.current;
        } catch {
          // Игнорируем отменённый play()
        }
      }
      if (!isTrackLoadingRef.current) {
        audio.pause();
        setIsPlaying(false);
        pushPlaybackState({
          trackId: currentTrack.id,
          positionSec: audio.currentTime,
          playing: false,
        });
      }
    }
  }, [
    currentTrack,
    ensureAudioGraph,
    applyVolumeWithFade,
    playTrack,
    pushPlaybackState,
  ]);

  // Следующий трек (с умным Shuffle и 70%-ным буфером истории)
  const handleNext = useCallback(() => {
    const activePlaylist = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (activePlaylist.length === 0) return;

    if (repeatMode === "one" && currentTrack) {
      playTrack(currentTrack, { fromHistory: true });
      return;
    }

    if (shuffle) {
      if (activePlaylist.length === 1) {
        if (repeatMode !== "off") {
          playTrack(activePlaylist[0], { fromHistory: true });
        } else {
          setIsPlaying(false);
        }
        return;
      }

      if (
        playHistoryRef.current.length === 0 &&
        currentTrack &&
        activePlaylist.some((t) => t.id === currentTrack.id)
      ) {
        playHistoryRef.current.push(currentTrack.id);
      }

      const maxBufferSize = getMaxShuffleBufferSize(activePlaylist.length);
      const playlistIdSet = new Set(activePlaylist.map((t) => t.id));

      let recentIds = shuffleHistoryRef.current.filter((id) =>
        playlistIdSet.has(id)
      );
      if (currentTrack && playlistIdSet.has(currentTrack.id)) {
        recentIds = recentIds.filter((id) => id !== currentTrack.id);
        recentIds.push(currentTrack.id);
      }
      if (recentIds.length > maxBufferSize) {
        recentIds = recentIds.slice(-maxBufferSize);
      }
      shuffleHistoryRef.current = recentIds;

      const historySet = new Set(recentIds);
      let candidates = activePlaylist.filter(
        (t) => !historySet.has(t.id) && t.id !== currentTrack?.id
      );

      // Когда все доступные треки побывали в буфере — очищаем буфер,
      // но оставляем в нём последний сыгранный трек, чтобы он не повторился дважды подряд
      if (candidates.length === 0) {
        shuffleHistoryRef.current = currentTrack ? [currentTrack.id] : [];
        candidates = activePlaylist.filter((t) => t.id !== currentTrack?.id);
      }

      if (candidates.length === 0) {
        candidates = activePlaylist;
      }

      const nextTrack =
        candidates[Math.floor(Math.random() * candidates.length)];
      playTrack(nextTrack);
      return;
    }

    const curIdx = activePlaylist.findIndex((t) => t.id === currentTrack?.id);
    const nextIdx = curIdx + 1;
    if (nextIdx < activePlaylist.length) {
      playTrack(activePlaylist[nextIdx]);
    } else if (repeatMode === "all") {
      playTrack(activePlaylist[0]);
    } else {
      setIsPlaying(false);
    }
  }, [visibleTracks, tracks, repeatMode, shuffle, currentTrack, playTrack]);

  // Предыдущий трек (в режиме Shuffle возвращает реально предыдущий трек из playHistoryRef)
  const handlePrev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      applyVolumeWithFade();
      if (currentTrackIdRef.current) {
        pushPlaybackState({
          trackId: currentTrackIdRef.current,
          positionSec: 0,
          playing: !audio.paused,
        });
      }
      return;
    }

    const activePlaylist = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (activePlaylist.length === 0) return;

    if (shuffle) {
      const stack = playHistoryRef.current;

      while (stack.length > 0 && stack[stack.length - 1] === currentTrack?.id) {
        stack.pop();
      }

      let prevTrack = null;
      while (stack.length > 0 && !prevTrack) {
        const prevId = stack.pop();
        if (prevId === currentTrack?.id) continue;
        prevTrack =
          activePlaylist.find((t) => t.id === prevId) ||
          tracks.find((t) => t.id === prevId) ||
          null;
      }

      if (prevTrack) {
        stack.push(prevTrack.id);
        playTrack(prevTrack, { fromHistory: true });
        return;
      }

      if (currentTrack) {
        stack.push(currentTrack.id);
      }
      if (audio) {
        audio.currentTime = 0;
        setCurrentTime(0);
        applyVolumeWithFade();
      }
      return;
    }

    const curIdx = activePlaylist.findIndex((t) => t.id === currentTrack?.id);
    const prevIdx = curIdx <= 0 ? activePlaylist.length - 1 : curIdx - 1;
    playTrack(activePlaylist[prevIdx]);
  }, [
    visibleTracks,
    tracks,
    shuffle,
    currentTrack,
    playTrack,
    applyVolumeWithFade,
    pushPlaybackState,
  ]);

  const handleSeek = useCallback(
    (time) => {
      const audio = audioRef.current;
      if (!audio || isTrackLoadingRef.current) return;

      const safeTime = Number.isFinite(time) && time >= 0 ? time : 0;
      audio.currentTime = safeTime;
      setCurrentTime(safeTime);
      applyVolumeWithFade();

      // Отложенная отправка перемотки в playback_state, чтобы не спамить при перетаскивании ползунка
      if (seekSyncTimerRef.current) {
        clearTimeout(seekSyncTimerRef.current);
      }
      const trackId = currentTrackIdRef.current;
      if (trackId) {
        seekSyncTimerRef.current = setTimeout(() => {
          seekSyncTimerRef.current = null;
          pushPlaybackState({
            trackId,
            positionSec: safeTime,
            playing: isPlayingRef.current,
          });
        }, SEEK_SYNC_DEBOUNCE_MS);
      }
    },
    [applyVolumeWithFade, pushPlaybackState]
  );

  const handleToggleLike = async (track) => {
    const nextLiked = !likedIds.has(track.id);

    setLikedIds((prev) => {
      const next = new Set(prev);
      if (nextLiked) next.add(track.id);
      else next.delete(track.id);
      try {
        localStorage.setItem(
          CACHED_LIKES_STORAGE_KEY,
          JSON.stringify([...next])
        );
      } catch {
        // Игнорируем переполнение localStorage
      }
      return next;
    });

    let error = null;
    if (useUserLikesTable && ownerEmail) {
      if (nextLiked) {
        const res = await supabase.from("user_likes").upsert(
          { user_email: ownerEmail, track_id: track.id },
          { onConflict: "user_email,track_id" }
        );
        error = res.error;
      } else {
        const res = await supabase
          .from("user_likes")
          .delete()
          .eq("user_email", ownerEmail)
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

    if (error) {
      setStatusMessage("Не удалось сохранить лайк: " + error.message);
      loadLibrary(ownerEmail);
    }
  };

  // Сохранение найденного/отредактированного текста (Шаг 4) в состояние и локальный офлайн-кэш
  const handleLyricsLoaded = useCallback((trackId, lyrics) => {
    setRawTracks((prev) => {
      const updated = prev.map((t) =>
        String(t.id) === String(trackId) ? { ...t, lyrics } : t
      );
      try {
        localStorage.setItem(
          CACHED_TRACKS_STORAGE_KEY,
          JSON.stringify(updated)
        );
      } catch {
        // Игнорируем переполнение localStorage
      }
      return updated;
    });
  }, []);

  const cycleRepeat = () => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  };

  // Media Session API (экран блокировки Android и мультимедийные клавиши Windows 10)
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !("mediaSession" in navigator) ||
      !currentTrack
    ) {
      return;
    }

    let active = true;
    const updateMetadata = async () => {
      let artwork = [];
      if (currentTrack.drive_cover_id) {
        const coverUrl = await getCoverObjectUrl(
          currentTrack.drive_cover_id,
          accessToken
        );
        if (active && coverUrl) {
          artwork = [
            { src: coverUrl, sizes: "192x192", type: "image/jpeg" },
            { src: coverUrl, sizes: "512x512", type: "image/jpeg" },
          ];
        }
      }
      if (!active) return;

      navigator.mediaSession.metadata = new MediaMetadata({
        title: currentTrack.title,
        artist: currentTrack.artist,
        album: "MyMusicPlayer",
        artwork,
      });
    };

    updateMetadata();

    const setHandler = (action, fn) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        // Игнорируем неподдерживаемые действия
      }
    };

    setHandler("play", () => handleTogglePlay());
    setHandler("pause", () => handleTogglePlay());
    setHandler("previoustrack", () => handlePrev());
    setHandler("nexttrack", () => handleNext());
    setHandler("seekto", (details) => {
      if (details.seekTime !== undefined) handleSeek(details.seekTime);
    });

    return () => {
      active = false;
    };
  }, [
    authStatus,
    currentTrack,
    accessToken,
    handleTogglePlay,
    handlePrev,
    handleNext,
    handleSeek,
  ]);

  useEffect(() => {
    if (authStatus === "allowed" && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    }
  }, [authStatus, isPlaying]);

  useEffect(() => {
    if (
      authStatus === "allowed" &&
      "mediaSession" in navigator &&
      "setPositionState" in navigator.mediaSession &&
      Number.isFinite(duration) &&
      duration > 0
    ) {
      try {
        navigator.mediaSession.setPositionState({
          duration,
          playbackRate: 1,
          position: Math.max(0, Math.min(currentTime, duration)),
        });
      } catch {
        // Игнорируем расхождения при смене трека
      }
    }
  }, [authStatus, currentTime, duration]);

  // События обоих <audio> элементов (обрабатываем только активный) + защита от CORS
  useEffect(() => {
    const elements = [primaryAudioRef.current, fallbackAudioRef.current].filter(
      Boolean
    );
    if (elements.length === 0) return;

    const cleanups = elements.map((el) => {
      const onTimeUpdate = () => {
        if (el !== audioRef.current) return;
        setCurrentTime(el.currentTime);
        applyVolumeWithFade();
      };
      const onLoadedMetadata = () => {
        if (el !== audioRef.current) return;
        setDuration(el.duration || 0);
      };
      const onEnded = () => {
        if (el !== audioRef.current) return;
        if (!isTrackLoadingRef.current) {
          handleNext();
        }
      };
      const onPlay = () => {
        if (el !== audioRef.current) return;
        setIsPlaying(true);
      };
      const onPause = () => {
        if (el !== audioRef.current) return;
        setIsPlaying(false);
      };
      const onError = () => {
        if (el !== audioRef.current) return;
        if (!currentSourceUrlRef.current) return;

        // Автоматический CORS-fallback при ошибке загрузки на primaryAudio с crossOrigin="anonymous"
        if (el === primaryAudioRef.current && !isCorsFallbackRef.current) {
          activateCorsFallback(
            currentSourceUrlRef.current,
            playRequestIdRef.current,
            el.currentTime || 0
          );
          return;
        }

        setIsPlaying(false);
        setStatusMessage("Не удалось загрузить аудиофайл для воспроизведения.");
      };

      el.addEventListener("timeupdate", onTimeUpdate);
      el.addEventListener("loadedmetadata", onLoadedMetadata);
      el.addEventListener("ended", onEnded);
      el.addEventListener("play", onPlay);
      el.addEventListener("pause", onPause);
      el.addEventListener("error", onError);

      return () => {
        el.removeEventListener("timeupdate", onTimeUpdate);
        el.removeEventListener("loadedmetadata", onLoadedMetadata);
        el.removeEventListener("ended", onEnded);
        el.removeEventListener("play", onPlay);
        el.removeEventListener("pause", onPause);
        el.removeEventListener("error", onError);
      };
    });

    return () => {
      cleanups.forEach((fn) => fn());
    };
  }, [authStatus, handleNext, applyVolumeWithFade, activateCorsFallback]);

  if (authStatus !== "allowed" || !ownerEmail) {
    return (
      <AuthScreen
        status={authStatus === "allowed" ? "unauthenticated" : authStatus}
        userEmail={ownerEmail || currentUserEmail}
        error={authError}
        isAuthenticating={isAuthenticating}
        onLogin={handleLogin}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="fixed inset-0 flex flex-col bg-[#0F0F0F] text-[#F5F5F5] overflow-hidden">
      {/* Основной <audio> для Web Audio API (эквалайзер «Поп» + компрессор) */}
      <audio
        ref={primaryAudioRef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
      />
      {/* Резервный <audio> без crossOrigin и Web Audio API для CORS-fallback */}
      <audio ref={fallbackAudioRef} preload="auto" playsInline />

      {/* Мобильная верхняя навигация (< 768px): Меню, Друзья, Войти/Выйти + вкладки */}
      <div className="flex flex-col md:hidden shrink-0 bg-[#181818] border-b border-[#2A2A2A]">
        {/* Строка 1: ☰ Меню | 👥 Друзья | Войти / Выйти */}
        <header className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#2A2A2A]">
          <div className="flex items-center gap-2 min-w-0">
            <button
              type="button"
              onClick={() => {
                setIsMobileFriendsOpen(false);
                setIsMobileMenuOpen(true);
              }}
              aria-label="Открыть меню"
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#0F0F0F] border border-[#2A2A2A] text-xs font-medium text-[#FFFFFF] hover:bg-[#202020] shrink-0"
            >
              <Menu size={15} strokeWidth={1.75} />
              <span>Меню</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsMobileMenuOpen(false);
                setIsMobileFriendsOpen((prev) => !prev);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 border border-[#2A2A2A] text-xs font-medium transition-colors truncate ${
                isMobileFriendsOpen || activeView.type === "friend"
                  ? "bg-[#FFFFFF] text-[#0F0F0F]"
                  : "bg-[#0F0F0F] text-[#F5F5F5] hover:bg-[#202020]"
              }`}
            >
              <Users size={14} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">
                {activeView.type === "friend" ? activeView.name : "Друзья"}
              </span>
              <span
                className={`text-[11px] tabular-nums shrink-0 ${
                  isMobileFriendsOpen || activeView.type === "friend"
                    ? "text-[#0F0F0F]/70"
                    : "text-[#8A8A8A]"
                }`}
              >
                {friends.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {(!accessToken || needsDriveReauth) && (
              <button
                type="button"
                onClick={handleReauthDrive}
                disabled={isReauthingDrive}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-[#FFFFFF] text-[#0F0F0F] text-xs font-medium hover:bg-[#E0E0E0] disabled:opacity-50"
              >
                <LogIn size={13} strokeWidth={2} />
                <span>{isReauthingDrive ? "..." : "Войти"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-[#0F0F0F] border border-[#2A2A2A] text-xs font-medium text-[#F5F5F5] hover:bg-[#202020] hover:text-[#FFFFFF]"
            >
              <LogOut size={13} strokeWidth={1.75} />
              <span>Выйти</span>
            </button>
          </div>
        </header>

        {/* Выпадающий список друзей на мобильном (открывается по тапу на «Друзья») */}
        {isMobileFriendsOpen && (
          <div className="bg-[#0F0F0F] border-b border-[#2A2A2A] max-h-60 overflow-y-auto">
            <div className="flex items-center justify-between px-3 py-2 border-b border-[#2A2A2A] bg-[#181818]">
              <span className="text-[11px] uppercase tracking-wider text-[#8A8A8A]">
                Библиотеки друзей ({friends.length})
              </span>
              <button
                type="button"
                onClick={() => setIsMobileFriendsOpen(false)}
                aria-label="Закрыть список друзей"
                className="p-1 text-[#8A8A8A] hover:text-[#FFFFFF]"
              >
                <X size={14} />
              </button>
            </div>

            {friends.length === 0 ? (
              <div className="px-3 py-3 text-xs text-[#8A8A8A]">
                В списке друзей пока никого нет.
              </div>
            ) : (
              friends.map((friend) => {
                const isSelected =
                  activeView.type === "friend" &&
                  activeView.email === friend.email;
                return (
                  <button
                    key={friend.email}
                    type="button"
                    onClick={() =>
                      handleSelectView({
                        type: "friend",
                        email: friend.email,
                        name: friend.name,
                      })
                    }
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 text-xs border-b border-[#2A2A2A] last:border-b-0 text-left transition-colors ${
                      isSelected
                        ? "bg-[#181818] text-[#FFFFFF] font-semibold"
                        : "bg-[#0F0F0F] text-[#F5F5F5] hover:bg-[#181818]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <User
                        size={14}
                        strokeWidth={1.75}
                        className="text-[#8A8A8A] shrink-0"
                      />
                      <span className="truncate">{friend.name}</span>
                    </span>
                    <span className="text-[11px] text-[#8A8A8A] tabular-nums shrink-0">
                      {friend.count} трек.
                    </span>
                  </button>
                );
              })
            )}
          </div>
        )}

        {/* Строка 2: Быстрые вкладки «Мои треки» и «Любимое» */}
        <nav className="grid grid-cols-2">
          <button
            type="button"
            onClick={() => handleSelectView({ type: "my" })}
            className={`flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium border-r border-[#2A2A2A] transition-colors ${
              activeView.type === "my"
                ? "bg-[#0F0F0F] text-[#FFFFFF]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Music size={14} strokeWidth={1.75} />
            <span>Мои треки</span>
            <span className="text-[11px] text-[#8A8A8A] tabular-nums">
              {myTracks.length}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSelectView({ type: "liked" })}
            className={`flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium transition-colors ${
              activeView.type === "liked"
                ? "bg-[#0F0F0F] text-[#FFFFFF]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5]"
            }`}
          >
            <Heart size={14} strokeWidth={1.75} />
            <span>Любимое</span>
            <span className="text-[11px] text-[#8A8A8A] tabular-nums">
              {likedTracks.length}
            </span>
          </button>
        </nav>
      </div>

      {/* Рабочая область: 3 колонки на ПК, список треков + шторка на телефоне */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <Sidebar
          activeView={activeView}
          onSelectView={handleSelectView}
          myCount={myTracks.length}
          likedCount={likedTracks.length}
          friends={friends}
          currentUserName={currentUserName}
          currentUserEmail={ownerEmail}
          needsDriveReauth={!accessToken || needsDriveReauth}
          isReauthingDrive={isReauthingDrive}
          onReauthDrive={handleReauthDrive}
          onRefresh={() => loadLibrary(ownerEmail)}
          onLogout={handleLogout}
          isLoading={isLoading}
          isMobileOpen={isMobileMenuOpen}
          onCloseMobile={() => setIsMobileMenuOpen(false)}
        />

        <TrackList
          tracks={visibleTracks}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          cachedIds={cachedIds}
          downloadingIds={downloadingIds}
          accessToken={accessToken}
          sectionTitle={sectionMeta.title}
          emptyMessage={sectionMeta.empty}
          needsDriveReauth={needsDriveReauth}
          isReauthingDrive={isReauthingDrive}
          onReauthDrive={handleReauthDrive}
          onSelectTrack={handleSelectTrack}
          onToggleLike={handleToggleLike}
          onToggleDownload={handleToggleDownload}
          statusMessage={statusMessage}
        />

        <VolumeBar volume={volume} onChange={handleVolumeChange} />
      </div>

      {/* Нижняя панель управления с плавным прогресс-баром 60 FPS и кнопкой скачивания */}
      <PlayerBar
        audioRef={audioRef}
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        volume={volume}
        shuffle={shuffle}
        repeatMode={repeatMode}
        accessToken={accessToken}
        isLyricsOpen={isLyricsOpen}
        isTrackCached={Boolean(
          currentTrack && cachedIds.has(String(currentTrack.id))
        )}
        isTrackDownloading={Boolean(
          currentTrack && downloadingIds.has(String(currentTrack.id))
        )}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onToggleMute={handleToggleMute}
        onToggleShuffle={handleToggleShuffle}
        onCycleRepeat={cycleRepeat}
        onToggleLike={handleToggleLike}
        onToggleDownload={handleToggleDownload}
        onToggleLyrics={() => setIsLyricsOpen((v) => !v)}
      />

      {/* Полноэкранный режим текста песни (Шаг 4: караоке + умная очистка lrclib) */}
      {isLyricsOpen && currentTrack && (
        <LyricsView
          audioRef={audioRef}
          isPlaying={isPlaying}
          track={currentTrack}
          currentTime={currentTime}
          onSeek={handleSeek}
          onClose={() => setIsLyricsOpen(false)}
          onLyricsLoaded={handleLyricsLoaded}
        />
      )}
    </div>
  );
}