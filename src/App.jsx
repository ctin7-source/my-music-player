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
  ArrowLeftRight,
  RefreshCw,
  Volume2,
  VolumeX,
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
import { cleanTrackMetadata } from "./lib/lyrics";
import AuthScreen from "./components/AuthScreen";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import VolumeBar from "./components/VolumeBar";
import PlayerBar from "./components/PlayerBar";
import LyricsView from "./components/LyricsView";

const FADE_OUT_SECONDS = 4;
const AUTH_CHECK_TIMEOUT_MS = 3000;
const SYNC_PLAYING_INTERVAL_MS = 3000;
const SYNC_POLL_PAUSED_INTERVAL_MS = 5000;
const MOBILE_MAX_VOLUME_SCALE = 0.82;

const VOLUME_STORAGE_KEY = "player_volume";
const SYNC_ENABLED_STORAGE_KEY = "player_sync_enabled";
const DEVICE_ID_SESSION_KEY = "player_device_id";
const OFFLINE_TRACKS_KEY = "offline_cached_tracks_v1";
const OFFLINE_LIKES_KEY = "offline_cached_likes_v1";
const OFFLINE_USERS_KEY = "offline_cached_users_v1";

/**
 * Определяет мобильное устройство (телефон/планшет или узкий экран < 768px).
 * На мобильных отключается Web Audio API и ограничивается потолок громкости 0.82.
 */
function isMobileDevice() {
  if (typeof navigator !== "undefined") {
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
      return true;
    }
  }
  return typeof window !== "undefined" && window.innerWidth < 768;
}

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
}

function isValidEmail(email) {
  const normalized = normalizeEmail(email);
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized);
}

function normalizeSource(source) {
  return (source || "").trim().toLowerCase();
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
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function writeJsonToStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Игнорируем переполнение localStorage или приватный режим браузера
  }
}

/**
 * Генерирует или возвращает уникальный device_id текущей вкладки из sessionStorage.
 */
function getOrCreateDeviceId() {
  try {
    const existing = sessionStorage.getItem(DEVICE_ID_SESSION_KEY);
    if (existing) return existing;
    const created =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
    sessionStorage.setItem(DEVICE_ID_SESSION_KEY, created);
    return created;
  } catch {
    return `dev_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  }
}

/**
 * Читает сохранённую громкость (0..1) из localStorage.
 */
function readSavedVolume() {
  try {
    const raw = localStorage.getItem(VOLUME_STORAGE_KEY);
    if (raw === null || raw === "") return 0.8;
    const parsed = Number(raw);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0.8;
  } catch {
    return 0.8;
  }
}

/**
 * Читает состояние переключателя синхронизации между устройствами из localStorage.
 */
function readSavedSyncEnabled() {
  try {
    const raw = localStorage.getItem(SYNC_ENABLED_STORAGE_KEY);
    if (raw === null) return true;
    return raw !== "false";
  } catch {
    return true;
  }
}

/**
 * Безопасно останавливает и полностью очищает элемент <audio>.
 */
function stopAndClearAudioElement(audio) {
  if (!audio) return;
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.src = "";
    audio.load();
  } catch {
    // Игнорируем ошибки сброса пустого аудиоэлемента
  }
}

export default function App() {
  const deviceIdRef = useRef(getOrCreateDeviceId());

  const initialSession = useMemo(() => {
    const s = getSavedSession();
    const validEmail = isValidEmail(s.userEmail) ? normalizeEmail(s.userEmail) : null;
    if (!validEmail && s.userEmail) {
      logoutGoogle(null);
    }
    return { ...s, userEmail: validEmail };
  }, []);

  // Авторизация и профиль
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
  const [needsDriveReauth, setNeedsDriveReauth] = useState(
    () => Boolean(initialSession.userEmail) && !initialSession.isTokenValid
  );
  const [isReauthingDrive, setIsReauthingDrive] = useState(false);

  // Мобильные всплывающие панели
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileFriendsOpen, setIsMobileFriendsOpen] = useState(false);
  const [isMobileSyncMenuOpen, setIsMobileSyncMenuOpen] = useState(false);

  // Библиотека треков и навигация (с офлайн-кэшем метаданных из localStorage)
  const [rawTracks, setRawTracks] = useState(() =>
    readJsonFromStorage(OFFLINE_TRACKS_KEY, [])
  );
  const [likedIds, setLikedIds] = useState(
    () => new Set(readJsonFromStorage(OFFLINE_LIKES_KEY, []))
  );
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  const [activeView, setActiveView] = useState({ type: "my" });

  // Состояние воспроизведения
  const [currentTrackId, setCurrentTrackId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // Громкость с сохранением в localStorage и запоминанием уровня до Mute
  const initialVolume = useMemo(() => readSavedVolume(), []);
  const [volume, setVolume] = useState(initialVolume);
  const lastVolumeRef = useRef(initialVolume > 0 ? initialVolume : 0.7);

  // Режимы воспроизведения и интерфейс
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("all");
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Офлайн-хранилище IndexedDB: ID скачанных треков и треков в процессе скачивания
  const [cachedIds, setCachedIds] = useState(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState(() => new Set());

  // Модальное окно подтверждения полного удаления трека из облака (по удержанию 800 мс)
  const [cloudDeleteTrack, setCloudDeleteTrack] = useState(null);
  const [isDeletingFromCloud, setIsDeletingFromCloud] = useState(false);

  // Раздел «Удалённое» (чёрный список ignored_tracks)
  const [ignoredTracks, setIgnoredTracks] = useState([]);
  const [isLoadingIgnored, setIsLoadingIgnored] = useState(false);
  const [restoringIgnoredIds, setRestoringIgnoredIds] = useState(
    () => new Set()
  );

  // Состояние Яндекс «Моей волны»
  const [isRefreshingWave, setIsRefreshingWave] = useState(false);
  const [waveStatusText, setWaveStatusText] = useState("");
  const [savingWaveIds, setSavingWaveIds] = useState(() => new Set());
  const wavePollTimerRef = useRef(null);
  const waveBaselineCountRef = useRef(0);

  // Синхронизация между устройствами (Supabase Realtime + фоновый опрос)
  const [syncEnabled, setSyncEnabled] = useState(() => readSavedSyncEnabled());
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  // Состояние CORS-fallback (true, если текущий трек переключён на резервный <audio> без crossOrigin)
  const [useFallbackAudio, setUseFallbackAudio] = useState(false);

  // Ссылки на аудиоэлементы, Web Audio API и кэш Blob URL
  const primaryAudioRef = useRef(null);
  const fallbackAudioRef = useRef(null);
  const activeAudioProxyRef = useRef(null);

  const audioCtxRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const eqLowNodeRef = useRef(null);
  const eqMidNodeRef = useRef(null);
  const eqHighNodeRef = useRef(null);
  const compressorNodeRef = useRef(null);
  const makeupGainNodeRef = useRef(null);
  const masterGainNodeRef = useRef(null);

  // Оперативный кэш Blob URL для воспроизведения без обрывов на телефоне
  const blobUrlCacheRef = useRef(new Map());
  const objectUrlRef = useRef(null);
  const currentSourceUrlRef = useRef(null);
  const loadedTrackIdRef = useRef(null);

  // Актуальные ref-снимки состояния для коллбэков и слушателей
  const useFallbackAudioRef = useRef(false);
  const volumeRef = useRef(volume);
  const isPlayingRef = useRef(false);
  const currentTrackIdRef = useRef(null);
  const rawTracksRef = useRef(rawTracks);
  const syncEnabledRef = useRef(syncEnabled);
  const accessTokenRef = useRef(accessToken);

  const playRequestIdRef = useRef(0);
  const playPromiseRef = useRef(null);
  const isTrackLoadingRef = useRef(false);
  const pendingSeekSecRef = useRef(null);

  // Smart Shuffle: буфер истории 70% + стек возврата для кнопки «Назад»
  const shuffleHistoryRef = useRef([]);
  const playHistoryRef = useRef([]);

  // Таймеры и защита от повторного применения одной и той же удалённой позиции
  const seekSyncDebounceRef = useRef(null);
  const lastRemoteAppliedKeyRef = useRef("");
  const initialSyncDoneRef = useRef(false);

  // Синхронизация ref-значений
  useEffect(() => {
    useFallbackAudioRef.current = useFallbackAudio;
    activeAudioProxyRef.current = useFallbackAudio
      ? fallbackAudioRef.current
      : primaryAudioRef.current;
  }, [useFallbackAudio, authStatus]);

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
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    currentTrackIdRef.current = currentTrackId;
  }, [currentTrackId]);

  useEffect(() => {
    rawTracksRef.current = rawTracks;
  }, [rawTracks]);

  useEffect(() => {
    syncEnabledRef.current = syncEnabled;
    try {
      localStorage.setItem(SYNC_ENABLED_STORAGE_KEY, String(syncEnabled));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [syncEnabled]);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  /**
   * Возвращает активный элемент <audio> (основной или CORS-резервный).
   */
  const getActiveAudio = useCallback(() => {
    const el = useFallbackAudioRef.current
      ? fallbackAudioRef.current
      : primaryAudioRef.current;
    activeAudioProxyRef.current = el;
    return el;
  }, []);

  /**
   * Единый источник owner_email (в нижнем регистре) для Supabase и playback_state.
   */
  const resolveOwnerEmail = useCallback(() => {
    const candidate = currentUserEmail || getSavedSession().userEmail || "";
    const normalized = normalizeEmail(candidate);
    return isValidEmail(normalized) ? normalized : "";
  }, [currentUserEmail]);

  const ownerEmail = useMemo(() => resolveOwnerEmail(), [resolveOwnerEmail]);

  /**
   * Безопасно освобождает временный blob: URL, если он не хранится в blobUrlCacheRef.
   */
  const revokeIfNotCached = useCallback((url) => {
    if (!url || !url.startsWith("blob:")) return;
    for (const cachedUrl of blobUrlCacheRef.current.values()) {
      if (cachedUrl === url) return;
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Игнорируем ошибки освобождения URL
    }
  }, []);

  /**
   * Удаляет трек из оперативного кэша Blob URL (например, после удаления из IndexedDB/облака).
   */
  const evictTrackFromBlobCache = useCallback((trackId) => {
    const key = String(trackId);
    const existing = blobUrlCacheRef.current.get(key);
    if (!existing) return;
    blobUrlCacheRef.current.delete(key);
    if (objectUrlRef.current !== existing) {
      try {
        URL.revokeObjectURL(existing);
      } catch {
        // Игнорируем ошибки освобождения URL
      }
    }
  }, []);

  /**
   * Сохраняет локальный Blob URL трека в оперативной памяти для воспроизведения без обрывов.
   */
  const setCachedBlobUrl = useCallback((trackId, blobUrl) => {
    const key = String(trackId);
    const prev = blobUrlCacheRef.current.get(key);
    if (prev && prev !== blobUrl && objectUrlRef.current !== prev) {
      try {
        URL.revokeObjectURL(prev);
      } catch {
        // Игнорируем
      }
    }
    blobUrlCacheRef.current.set(key, blobUrl);
  }, []);

  // Запрос Persistent Storage и чтение списка скачанных треков из IndexedDB при запуске
  useEffect(() => {
    let active = true;
    requestPersistentStorage();
    getAllCachedTrackIds().then((ids) => {
      if (active) {
        setCachedIds(new Set(ids.map((id) => String(id))));
      }
    });
    return () => {
      active = false;
    };
  }, []);

  // Очистка Blob URL и таймеров при размонтировании приложения
  useEffect(() => {
    return () => {
      if (wavePollTimerRef.current) {
        clearInterval(wavePollTimerRef.current);
      }
      if (seekSyncDebounceRef.current) {
        clearTimeout(seekSyncDebounceRef.current);
      }
      for (const url of blobUrlCacheRef.current.values()) {
        try {
          URL.revokeObjectURL(url);
        } catch {
          // Игнорируем
        }
      }
      blobUrlCacheRef.current.clear();
    };
  }, []);

  // Сброс буфера Smart Shuffle и стека «Назад» при смене вкладки или переключении Shuffle
  useEffect(() => {
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
  }, [shuffle, activeView]);

  /**
   * Web Audio API цепочка (только для ПК):
   * Эквалайзер «Поп» (lowshelf 100 Гц +3.5 дБ, peaking 500 Гц -1.5 дБ, highshelf 6 кГц +3.5 дБ)
   * -> DynamicsCompressorNode -> makeupGain (1.25) -> masterGain -> destination.
   * На мобильных устройствах полностью отключена ради чистого звука без треска.
   */
  const ensureDesktopAudioGraph = useCallback(() => {
    if (isMobileDevice() || useFallbackAudioRef.current) return;
    const audio = primaryAudioRef.current;
    if (!audio) return;

    try {
      if (!audioCtxRef.current) {
        const AudioContextClass =
          window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return;

        const ctx = new AudioContextClass();
        const source = ctx.createMediaElementSource(audio);

        // Эквалайзер «Поп»
        const eqLow = ctx.createBiquadFilter();
        eqLow.type = "lowshelf";
        eqLow.frequency.value = 100;
        eqLow.gain.value = 3.5;

        const eqMid = ctx.createBiquadFilter();
        eqMid.type = "peaking";
        eqMid.frequency.value = 500;
        eqMid.Q.value = 1.0;
        eqMid.gain.value = -1.5;

        const eqHigh = ctx.createBiquadFilter();
        eqHigh.type = "highshelf";
        eqHigh.frequency.value = 6000;
        eqHigh.gain.value = 3.5;

        // Компрессор выравнивания громкости
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -24;
        compressor.knee.value = 30;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;

        // Выходное усиление (+25%)
        const makeupGain = ctx.createGain();
        makeupGain.gain.value = 1.25;

        // Мастер-громкость и плавный fade-out
        const masterGain = ctx.createGain();
        masterGain.gain.value = volumeRef.current;

        source.connect(eqLow);
        eqLow.connect(eqMid);
        eqMid.connect(eqHigh);
        eqHigh.connect(compressor);
        compressor.connect(makeupGain);
        makeupGain.connect(masterGain);
        masterGain.connect(ctx.destination);

        audioCtxRef.current = ctx;
        sourceNodeRef.current = source;
        eqLowNodeRef.current = eqLow;
        eqMidNodeRef.current = eqMid;
        eqHighNodeRef.current = eqHigh;
        compressorNodeRef.current = compressor;
        makeupGainNodeRef.current = makeupGain;
        masterGainNodeRef.current = masterGain;
      }

      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    } catch (err) {
      console.warn("Web Audio API недоступен, используем нативный <audio>:", err);
    }
  }, []);

  /**
   * Синхронизирует громкость (с учётом 4-секундного fade-out и мобильного потолка 0.82)
   * одновременно для обоих тегов <audio> и Web Audio masterGain.
   */
  const applyVolumeWithFade = useCallback(() => {
    const activeAudio = getActiveAudio();
    const baseVolume = Math.max(0, Math.min(1, volumeRef.current));
    const isMuted = baseVolume === 0;
    const mobile = isMobileDevice();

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

    const effectiveVolume = Math.max(0, Math.min(1, baseVolume * fadeFactor));
    const hardwareVolume = mobile
      ? Math.max(0, Math.min(1, effectiveVolume * MOBILE_MAX_VOLUME_SCALE))
      : effectiveVolume;

    const usingWebAudio =
      !mobile &&
      !useFallbackAudioRef.current &&
      Boolean(masterGainNodeRef.current && audioCtxRef.current);

    if (primaryAudioRef.current) {
      primaryAudioRef.current.muted = isMuted;
      // При подключённом Web Audio API громкостью управляет masterGain, чтобы избежать двойного ослабления
      primaryAudioRef.current.volume = usingWebAudio ? 1 : hardwareVolume;
    }

    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.muted = isMuted;
      fallbackAudioRef.current.volume = hardwareVolume;
    }

    if (usingWebAudio && masterGainNodeRef.current && audioCtxRef.current) {
      masterGainNodeRef.current.gain.setTargetAtTime(
        isMuted ? 0 : effectiveVolume,
        audioCtxRef.current.currentTime,
        0.03
      );
    }
  }, [getActiveAudio]);

  useEffect(() => {
    applyVolumeWithFade();
  }, [volume, useFallbackAudio, authStatus, applyVolumeWithFade]);

  /**
   * Переключение Mute / Unmute: запоминает громкость до выключения и возвращает её обратно.
   */
  const handleToggleMute = useCallback(() => {
    if (volumeRef.current > 0) {
      lastVolumeRef.current = volumeRef.current;
      volumeRef.current = 0;
      setVolume(0);
    } else {
      const restored =
        lastVolumeRef.current > 0 && lastVolumeRef.current <= 1
          ? lastVolumeRef.current
          : 0.7;
      volumeRef.current = restored;
      setVolume(restored);
    }
  }, []);

  /**
   * Отправляет текущее состояние воспроизведения в таблицу playback_state Supabase.
   */
  const pushPlaybackState = useCallback(
    async ({
      trackId,
      positionSec,
      playing,
      useKeepalive = false,
    } = {}) => {
      if (!syncEnabledRef.current) return;
      const email = resolveOwnerEmail();
      if (!email) return;

      const resolvedTrackId =
        trackId !== undefined ? trackId : currentTrackIdRef.current;
      if (!resolvedTrackId) return;

      const activeAudio = getActiveAudio();
      const rawPos =
        positionSec !== undefined
          ? positionSec
          : activeAudio && Number.isFinite(activeAudio.currentTime)
          ? activeAudio.currentTime
          : 0;
      const safePos = Number.isFinite(rawPos) && rawPos >= 0 ? rawPos : 0;
      const safePlaying =
        playing !== undefined ? Boolean(playing) : isPlayingRef.current;

      const payload = {
        owner_email: email,
        track_id: String(resolvedTrackId),
        position_sec: safePos,
        is_playing: safePlaying,
        device_id: deviceIdRef.current,
        updated_at: new Date().toISOString(),
      };

      // При закрытии/сворачивании вкладки отправляем keepalive-запрос, чтобы браузер не оборвал сохранение
      if (
        useKeepalive &&
        typeof fetch === "function" &&
        import.meta.env.VITE_SUPABASE_URL &&
        import.meta.env.VITE_SUPABASE_ANON_KEY
      ) {
        try {
          const restUrl = `${import.meta.env.VITE_SUPABASE_URL}/rest/v1/playback_state?on_conflict=owner_email`;
          fetch(restUrl, {
            method: "POST",
            keepalive: true,
            headers: {
              "Content-Type": "application/json",
              apikey: import.meta.env.VITE_SUPABASE_ANON_KEY,
              Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}`,
              Prefer: "resolution=merge-duplicates,return=minimal",
            },
            body: JSON.stringify(payload),
          }).catch(() => {});
          return;
        } catch {
          // Фоллбэк на обычный клиент Supabase ниже
        }
      }

      try {
        const { error } = await supabase
          .from("playback_state")
          .upsert(payload, { onConflict: "owner_email" });

        if (error) {
          console.error("Ошибка записи playback_state в Supabase:", error);
        }
      } catch (err) {
        console.error("Исключение при записи playback_state:", err);
      }
    },
    [resolveOwnerEmail, getActiveAudio]
  );

  // Загрузка чёрного списка удалённых треков (ignored_tracks) текущего пользователя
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
        const fallbackRes = await supabase
          .from("ignored_tracks")
          .select("*")
          .eq("owner_email", email);
        data = fallbackRes.data;
        error = fallbackRes.error;
      }

      if (error) {
        console.warn("Ошибка загрузки ignored_tracks:", error);
        return [];
      }

      const dbRows = Array.isArray(data) ? data : [];
      setIgnoredTracks((prev) => {
        // Сохраняем свежие локальные (оптимистичные) записи, пока бот ещё не перенёс их из drive_delete_queue
        const now = Date.now();
        const pendingLocal = prev.filter((item) => {
          if (!item._isOptimistic) return false;
          if (now - (item._addedAt || 0) > 60_000) return false;
          return !dbRows.some(
            (dbRow) =>
              (item.youtube_id && dbRow.youtube_id === item.youtube_id) ||
              (item.yandex_track_id &&
                String(dbRow.yandex_track_id) ===
                  String(item.yandex_track_id)) ||
              (item.title &&
                dbRow.title === item.title &&
                (dbRow.artist || "") === (item.artist || ""))
          );
        });
        return [...pendingLocal, ...dbRows];
      });

      return dbRows;
    } catch (err) {
      console.warn("Исключение при чтении ignored_tracks:", err);
      return [];
    } finally {
      setIsLoadingIgnored(false);
    }
  }, []);

  // Загрузка списка треков, друзей и лайков из Supabase
  const loadLibrary = useCallback(async (userEmail) => {
    const email = normalizeEmail(userEmail);
    if (!isValidEmail(email)) return null;

    setIsLoading(true);
    setStatusMessage("");
    loadIgnoredTracks(email);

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
        writeJsonToStorage(OFFLINE_USERS_KEY, usersRes.data);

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
          "Ошибка загрузки базы Supabase: " + tracksRes.error.message
        );
        return null;
      }

      const loadedTracks = tracksRes.data || [];
      setRawTracks(loadedTracks);
      writeJsonToStorage(OFFLINE_TRACKS_KEY, loadedTracks);

      if (!likesRes.error && Array.isArray(likesRes.data)) {
        setUseUserLikesTable(true);
        const ids = likesRes.data.map((row) => row.track_id);
        setLikedIds(new Set(ids));
        writeJsonToStorage(OFFLINE_LIKES_KEY, ids);
      } else {
        setUseUserLikesTable(false);
        const ids = loadedTracks.filter((t) => t.is_liked).map((t) => t.id);
        setLikedIds(new Set(ids));
        writeJsonToStorage(OFFLINE_LIKES_KEY, ids);
      }

      const cached = await getAllCachedTrackIds();
      setCachedIds(new Set(cached.map((id) => String(id))));

      return loadedTracks;
    } catch (err) {
      setStatusMessage(
        "Офлайн-режим или ошибка сети: " + (err?.message || String(err))
      );
      return null;
    } finally {
      setIsLoading(false);
    }
  }, [loadIgnoredTracks]);

  // Обновляем список удалённых треков при открытии раздела «Удалённое»
  useEffect(() => {
    if (authStatus === "allowed" && activeView.type === "deleted" && ownerEmail) {
      loadIgnoredTracks(ownerEmail);
    }
  }, [authStatus, activeView.type, ownerEmail, loadIgnoredTracks]);

  // Проверка доступа email в allowed_users (таймаут 3 сек)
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
            ? "Превышено время проверки доступа (3 сек). Проверь интернет и попробуй снова."
            : err.message
        );
        setAuthStatus("unauthenticated");
      }
    },
    [checkAllowedUser, loadLibrary]
  );

  // Старт приложения: мгновенный вход по сохранённому email + фоновая проверка доступа и токена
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
        // В офлайне оставляем пользователя в плеере для воспроизведения кэшированных треков
      });

    if (!session.isTokenValid) {
      refreshTokenSilently(email)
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

  // Фоновое тихое обновление токена Google за 2 минуты до истечения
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
      const hintEmail = resolveOwnerEmail();
      let token;
      try {
        token = await requestGoogleToken({
          prompt: "",
          hint: hintEmail,
          timeoutMs: 15_000,
        });
      } catch {
        token = await requestGoogleToken({
          prompt: "select_account",
          hint: hintEmail,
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

  const handleLogout = () => {
    playRequestIdRef.current += 1;
    isTrackLoadingRef.current = false;
    playPromiseRef.current = null;

    setIsMobileMenuOpen(false);
    setIsMobileFriendsOpen(false);
    setIsMobileSyncMenuOpen(false);
    setCloudDeleteTrack(null);
    setIsRefreshingWave(false);
    setWaveStatusText("");
    if (wavePollTimerRef.current) {
      clearInterval(wavePollTimerRef.current);
      wavePollTimerRef.current = null;
    }

    stopAndClearAudioElement(primaryAudioRef.current);
    stopAndClearAudioElement(fallbackAudioRef.current);
    setUseFallbackAudio(false);
    useFallbackAudioRef.current = false;

    if (objectUrlRef.current) {
      revokeIfNotCached(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    currentSourceUrlRef.current = null;
    loadedTrackIdRef.current = null;
    initialSyncDoneRef.current = false;
    lastRemoteAppliedKeyRef.current = "";

    logoutGoogle(accessToken);
    setAccessToken(null);
    setCurrentUserEmail(null);
    setSavedUserName("");
    setAllowedUsers([]);
    setRawTracks([]);
    setIgnoredTracks([]);
    setLikedIds(new Set());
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

  // Производные списки треков с учётом персональных лайков и строгого разделения по источникам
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

  // «Мои треки»: строго YouTube и ручные загрузки (!source || source === 'youtube')
  const myTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter((t) => {
      if (normalizeEmail(t.owner_email) !== ownerEmail) return false;
      const src = normalizeSource(t.source);
      return !src || src === "youtube";
    });
  }, [tracks, ownerEmail]);

  // «Любимое»: все лайкнутые треки независимо от источника
  const likedTracks = useMemo(
    () => tracks.filter((t) => t.is_liked),
    [tracks]
  );

  // «ЯНДЕКС -> Моя волна»: source === 'yandex_wave'
  const yandexWaveTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) =>
        normalizeEmail(t.owner_email) === ownerEmail &&
        normalizeSource(t.source) === "yandex_wave"
    );
  }, [tracks, ownerEmail]);

  // «ЯНДЕКС -> Мои треки»: строго source === 'yandex_likes'
  const yandexLikesTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) =>
        normalizeEmail(t.owner_email) === ownerEmail &&
        normalizeSource(t.source) === "yandex_likes"
    );
  }, [tracks, ownerEmail]);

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
        title: "ЯНДЕКС · Моя волна",
        empty:
          "В «Моей волне» пока нет треков. Нажми «🌊 Обновить Волну (+5 треков)» выше.",
      };
    }
    if (activeView.type === "yandex_likes") {
      return {
        title: "ЯНДЕКС · Мои треки",
        empty:
          "В разделе «ЯНДЕКС · Мои треки» пока пусто. Перенеси треки или сохрани понравившиеся из «Моей волны».",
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
        "В «Моих треках» пока нет музыки. Загрузи треки через Telegram-бота или проверь owner_email в Supabase.",
    };
  }, [activeView]);

  const handleSelectView = useCallback((view) => {
    setActiveView(view);
    setIsMobileFriendsOpen(false);
    setIsMobileMenuOpen(false);
    setIsMobileSyncMenuOpen(false);
  }, []);

  /**
   * Запрос +5 свежих треков в «Мою волну» через таблицу yandex_wave_requests.
   */
  const handleRefreshWave = useCallback(async () => {
    const email = resolveOwnerEmail();
    if (!email || isRefreshingWave) return;

    setIsRefreshingWave(true);
    setWaveStatusText("Запрашиваем +5 свежих треков у бота...");
    setStatusMessage("");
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

      if (error) {
        throw new Error(error.message);
      }

      setWaveStatusText("Бот подбирает и загружает 5 свежих треков...");

      let attempts = 0;
      const maxAttempts = 10;

      wavePollTimerRef.current = setInterval(async () => {
        attempts += 1;
        const freshTracks = await loadLibrary(email);

        if (Array.isArray(freshTracks)) {
          const newWaveCount = freshTracks.filter(
            (t) =>
              normalizeEmail(t.owner_email) === email &&
              normalizeSource(t.source) === "yandex_wave"
          ).length;

          if (newWaveCount > waveBaselineCountRef.current) {
            clearInterval(wavePollTimerRef.current);
            wavePollTimerRef.current = null;
            setIsRefreshingWave(false);
            setWaveStatusText("Волна обновлена!");
            setTimeout(() => setWaveStatusText(""), 4000);
            return;
          }
        }

        if (attempts >= maxAttempts) {
          clearInterval(wavePollTimerRef.current);
          wavePollTimerRef.current = null;
          setIsRefreshingWave(false);
          setWaveStatusText("Список обновлён. Если треков нет — нажми «Обновить список».");
          setTimeout(() => setWaveStatusText(""), 5000);
        }
      }, 6000);
    } catch (err) {
      setIsRefreshingWave(false);
      setWaveStatusText("");
      setStatusMessage("Не удалось обновить Волну: " + (err?.message || String(err)));
    }
  }, [resolveOwnerEmail, isRefreshingWave, yandexWaveTracks.length, loadLibrary]);

  /**
   * Сохраняет трек из «Моей волны» в постоянную библиотеку (source -> 'yandex_likes').
   */
  const handleSaveWaveTrack = useCallback(async (track) => {
    if (!track || normalizeSource(track.source) !== "yandex_wave") return;
    const key = String(track.id);
    setSavingWaveIds((prev) => new Set(prev).add(key));

    try {
      const { error } = await supabase
        .from("tracks")
        .update({ source: "yandex_likes" })
        .eq("id", track.id);

      if (error) {
        throw new Error(error.message);
      }

      setRawTracks((prev) => {
        const updated = prev.map((t) =>
          String(t.id) === key ? { ...t, source: "yandex_likes" } : t
        );
        writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
        return updated;
      });
    } catch (err) {
      setStatusMessage(
        "Не удалось сохранить трек из Волны: " + (err?.message || String(err))
      );
    } finally {
      setSavingWaveIds((prev) => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    }
  }, []);

  /**
   * Получает URL аудио для трека:
   * 1) Сначала проверяет оперативный blobUrlCacheRef;
   * 2) Затем проверяет IndexedDB (getCachedAudio) — мгновенный офлайн-запуск без Google Диска;
   * 3) Если в кэше нет — загружает с Google Диска в локальный Blob (с тихим обновлением токена при 401),
   *    или использует прямую ссылку audio_url, если указана только она.
   */
  const resolveTrackAudioUrl = useCallback(
    async (track) => {
      const trackKey = String(track.id);

      const memBlobUrl = blobUrlCacheRef.current.get(trackKey);
      if (memBlobUrl) {
        return { url: memBlobUrl, fromCache: true };
      }

      const idbBlob = await getCachedAudio(trackKey);
      if (idbBlob) {
        const localUrl = URL.createObjectURL(idbBlob);
        setCachedBlobUrl(trackKey, localUrl);
        return { url: localUrl, fromCache: true };
      }

      if (track.drive_audio_id) {
        const session = getSavedSession();
        let token = accessTokenRef.current || session.accessToken;

        try {
          const url = await getAudioObjectUrl(
            trackKey,
            track.drive_audio_id,
            token
          );
          if (url.startsWith("blob:")) {
            setCachedBlobUrl(trackKey, url);
          }
          return { url, fromCache: false };
        } catch (err) {
          if (err.message !== "AUTH_REQUIRED" && err.message !== "AUTH_EXPIRED") {
            throw err;
          }

          try {
            const freshToken = await refreshTokenSilently(resolveOwnerEmail());
            setAccessToken(freshToken);
            setNeedsDriveReauth(false);
            const url = await getAudioObjectUrl(
              trackKey,
              track.drive_audio_id,
              freshToken
            );
            if (url.startsWith("blob:")) {
              setCachedBlobUrl(trackKey, url);
            }
            return { url, fromCache: false };
          } catch {
            setNeedsDriveReauth(true);
            throw new Error(
              "Нужно обновить доступ к Google Диску — нажми «Войти» вверху экрана."
            );
          }
        }
      }

      if (track.audio_url) {
        return { url: track.audio_url, fromCache: false };
      }

      throw new Error("У трека отсутствует источник аудио.");
    },
    [resolveOwnerEmail, setCachedBlobUrl]
  );

  /**
   * Фоново скачивает прямой HTTP-поток в локальный Blob URL и бесшовно переключает
   * воспроизведение на память телефона, чтобы убрать обрывы HTTP Range-запросов.
   */
  const upgradeHttpStreamToBlob = useCallback(
    async (track, httpUrl, requestId) => {
      if (!httpUrl || httpUrl.startsWith("blob:")) return;
      const trackKey = String(track.id);
      if (blobUrlCacheRef.current.has(trackKey)) return;

      try {
        const res = await fetch(httpUrl);
        if (!res.ok) return;
        const blob = await res.blob();
        if (!blob || blob.size === 0) return;

        const blobUrl = URL.createObjectURL(blob);
        setCachedBlobUrl(trackKey, blobUrl);

        if (
          requestId !== playRequestIdRef.current ||
          String(loadedTrackIdRef.current) !== trackKey
        ) {
          return;
        }

        const activeAudio = getActiveAudio();
        if (!activeAudio) return;

        const wasPlaying = !activeAudio.paused;
        const savedTime = Number.isFinite(activeAudio.currentTime)
          ? activeAudio.currentTime
          : 0;

        activeAudio.src = blobUrl;
        currentSourceUrlRef.current = blobUrl;
        objectUrlRef.current = blobUrl;

        const restoreAfterSwap = () => {
          if (savedTime > 0 && Number.isFinite(activeAudio.duration)) {
            activeAudio.currentTime = Math.min(savedTime, activeAudio.duration);
          }
          applyVolumeWithFade();
          if (wasPlaying) {
            activeAudio.play().catch(() => {});
          }
        };

        activeAudio.addEventListener("loadedmetadata", restoreAfterSwap, {
          once: true,
        });
      } catch {
        // Если CORS запрещает fetch для прямой ссылки — остаёмся на потоковом воспроизведении
      }
    },
    [setCachedBlobUrl, getActiveAudio, applyVolumeWithFade]
  );

  /**
   * Открытие окна подтверждения полного удаления трека из облака (по удержанию 800 мс на !isCached).
   */
  const handleRequestCloudDelete = useCallback(
    (track) => {
      if (!track) return;
      const trackKey = String(track.id);
      if (downloadingIds.has(trackKey) || cachedIds.has(trackKey)) return;
      setCloudDeleteTrack(track);
    },
    [cachedIds, downloadingIds]
  );

  /**
   * Полное удаление трека с сайта и из Google Диска:
   * 1) Ставит drive_audio_id / drive_cover_id / youtube_id / yandex_track_id / title / artist
   *    в таблицу drive_delete_queue для bot.py;
   * 2) Удаляет запись из tracks в Supabase, обновляет локальный список ignoredTracks
   *    и мгновенно убирает трек из интерфейса (ставит на паузу, если играл).
   */
  const handleConfirmCloudDelete = useCallback(async () => {
    if (!cloudDeleteTrack || isDeletingFromCloud) return;
    const track = cloudDeleteTrack;
    const trackKey = String(track.id);
    const deleteOwnerEmail =
      normalizeEmail(track.owner_email) || resolveOwnerEmail();
    setIsDeletingFromCloud(true);
    setStatusMessage("");

    try {
      // 1. Очередь физического удаления файлов с Google Диска и добавления в ignored_tracks через bot.py
      const { error: queueError } = await supabase
        .from("drive_delete_queue")
        .insert({
          owner_email: deleteOwnerEmail,
          drive_audio_id: track.drive_audio_id || null,
          drive_cover_id: track.drive_cover_id || null,
          youtube_id: track.youtube_id || null,
          yandex_track_id: track.yandex_track_id || null,
          title: track.title || null,
          artist: track.artist || null,
        });

      if (queueError) {
        console.error(
          "Ошибка добавления файлов в drive_delete_queue:",
          queueError
        );
      }

      // 2. Удаление трека из таблицы tracks в Supabase
      const { error: deleteError } = await supabase
        .from("tracks")
        .delete()
        .eq("id", track.id);

      if (deleteError) {
        throw new Error(deleteError.message);
      }

      // Сразу добавляем трек в локальный список «Удалённое», чтобы он мгновенно появился в разделе
      const optimisticIgnoredRow = {
        id: `pending_${trackKey}_${Date.now()}`,
        owner_email: deleteOwnerEmail,
        youtube_id: track.youtube_id || null,
        yandex_track_id: track.yandex_track_id || null,
        title: track.title || "Без названия",
        artist: track.artist || "Неизвестный исполнитель",
        source:
          track.source || (track.yandex_track_id ? "yandex_likes" : "youtube"),
        created_at: new Date().toISOString(),
        _isOptimistic: true,
        _addedAt: Date.now(),
      };
      setIgnoredTracks((prev) => [optimisticIgnoredRow, ...prev]);

      // Если удалённый трек играл или был выбран — ставим на паузу и очищаем оба <audio>
      if (String(currentTrackIdRef.current) === trackKey) {
        playRequestIdRef.current += 1;
        isTrackLoadingRef.current = false;
        playPromiseRef.current = null;
        stopAndClearAudioElement(primaryAudioRef.current);
        stopAndClearAudioElement(fallbackAudioRef.current);
        setUseFallbackAudio(false);
        useFallbackAudioRef.current = false;
        currentSourceUrlRef.current = null;
        loadedTrackIdRef.current = null;
        if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
          revokeIfNotCached(objectUrlRef.current);
          objectUrlRef.current = null;
        }
        setIsPlaying(false);
        setCurrentTrackId(null);
        setCurrentTime(0);
        setDuration(0);
        setIsLyricsOpen(false);
      }

      // Мгновенно убираем трек из списка и локальных кэшей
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

      try {
        await removeCachedAudio(trackKey);
      } catch {
        // Игнорируем, если трека не было в IndexedDB
      }
      setCachedIds((prev) => {
        if (!prev.has(trackKey)) return prev;
        const next = new Set(prev);
        next.delete(trackKey);
        return next;
      });
      evictTrackFromBlobCache(trackKey);

      setCloudDeleteTrack(null);
    } catch (err) {
      setStatusMessage(
        "Не удалось удалить трек из облака: " + (err?.message || String(err))
      );
    } finally {
      setIsDeletingFromCloud(false);
    }
  }, [
    cloudDeleteTrack,
    isDeletingFromCloud,
    resolveOwnerEmail,
    revokeIfNotCached,
    evictTrackFromBlobCache,
  ]);

  /**
   * Возврат трека из раздела «Удалённое» в синхронизацию (удаление записи из ignored_tracks).
   */
  const handleRestoreIgnoredTrack = useCallback(
    async (row) => {
      if (!row || !row.id) return;
      const rowKey = String(row.id);
      if (restoringIgnoredIds.has(rowKey)) return;

      setRestoringIgnoredIds((prev) => new Set(prev).add(rowKey));
      setStatusMessage("");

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

          if (error) {
            throw new Error(error.message);
          }
        }

        setIgnoredTracks((prev) =>
          prev.filter((item) => String(item.id) !== rowKey)
        );
      } catch (err) {
        setStatusMessage(
          "Не удалось вернуть трек в синхронизацию: " +
            (err?.message || String(err))
        );
      } finally {
        setRestoringIgnoredIds((prev) => {
          const next = new Set(prev);
          next.delete(rowKey);
          return next;
        });
      }
    },
    [restoringIgnoredIds, resolveOwnerEmail]
  );

  /**
   * Короткий клик по кнопке скачивания (↓):
   * - Если трек уже скачан (isCached) — сразу удаляет его из памяти устройства (IndexedDB);
   * - Если трек не скачан (!isCached) — скачивает аудио с Google Диска и сохраняет в IndexedDB.
   */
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
          evictTrackFromBlobCache(trackKey);
        } catch (err) {
          setStatusMessage(
            "Не удалось удалить трек из памяти устройства: " +
              (err?.message || String(err))
          );
        }
        return;
      }

      if (!track.drive_audio_id) {
        setStatusMessage("У этого трека отсутствует файл на Google Диске.");
        return;
      }

      setStatusMessage("");
      setDownloadingIds((prev) => new Set(prev).add(trackKey));

      try {
        await requestPersistentStorage();
        const session = getSavedSession();
        let token = accessTokenRef.current || session.accessToken;

        try {
          await downloadAndCacheAudio(trackKey, track.drive_audio_id, token);
        } catch (err) {
          if (
            err.message === "AUTH_REQUIRED" ||
            err.message === "AUTH_EXPIRED"
          ) {
            try {
              const freshToken = await refreshTokenSilently(
                resolveOwnerEmail()
              );
              setAccessToken(freshToken);
              setNeedsDriveReauth(false);
              await downloadAndCacheAudio(
                trackKey,
                track.drive_audio_id,
                freshToken
              );
            } catch {
              setNeedsDriveReauth(true);
              throw new Error(
                "Нужно обновить доступ к Google Диску — нажми «Войти» вверху экрана."
              );
            }
          } else {
            throw err;
          }
        }

        setCachedIds((prev) => new Set(prev).add(trackKey));
      } catch (err) {
        setStatusMessage(
          "Ошибка скачивания для офлайна: " + (err?.message || String(err))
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
      resolveOwnerEmail,
      evictTrackFromBlobCache,
    ]
  );

  /**
   * Безопасный CORS-fallback: если основной <audio crossOrigin="anonymous"> выдал ошибку загрузки
   * на прямой ссылке, переключаем трек на резервный <audio> без crossOrigin и Web Audio API.
   */
  const activateCorsFallback = useCallback(async () => {
    if (useFallbackAudioRef.current) return;
    const sourceUrl = currentSourceUrlRef.current;
    const fallback = fallbackAudioRef.current;
    const primary = primaryAudioRef.current;
    if (!sourceUrl || sourceUrl.startsWith("blob:") || !fallback) return;

    const resumePos =
      primary && Number.isFinite(primary.currentTime) ? primary.currentTime : 0;
    const shouldPlay = isPlayingRef.current || isTrackLoadingRef.current;

    stopAndClearAudioElement(primary);
    useFallbackAudioRef.current = true;
    activeAudioProxyRef.current = fallback;
    setUseFallbackAudio(true);

    fallback.src = sourceUrl;
    applyVolumeWithFade();

    if (resumePos > 0) {
      const seekOnReady = () => {
        if (Number.isFinite(fallback.duration)) {
          fallback.currentTime = Math.min(resumePos, fallback.duration);
        }
      };
      fallback.addEventListener("loadedmetadata", seekOnReady, { once: true });
    }

    if (shouldPlay) {
      try {
        await fallback.play();
        setIsPlaying(true);
        pushPlaybackState({
          trackId: currentTrackIdRef.current,
          positionSec: resumePos,
          playing: true,
        });
      } catch (err) {
        if (err?.name !== "AbortError") {
          setIsPlaying(false);
          setStatusMessage(
            "Ошибка воспроизведения: " + (err?.message || String(err))
          );
        }
      }
    }
  }, [applyVolumeWithFade, pushPlaybackState]);

  /**
   * Подготавливает трек на паузе в точную секунду (используется при синхронизации с другого устройства).
   * Обязательно сбрасывает ОБА тега <audio>, чтобы старый трек никогда не продолжил играть.
   */
  const loadRemoteTrackPaused = useCallback(
    async (track, targetSec) => {
      if (!track) return;
      const primary = primaryAudioRef.current;
      const fallback = fallbackAudioRef.current;
      if (!primary) return;

      const requestId = ++playRequestIdRef.current;
      isTrackLoadingRef.current = true;
      const safeTarget =
        Number.isFinite(targetSec) && targetSec > 0 ? targetSec : 0;

      // 1. Полностью останавливаем и сбрасываем ОБА тега <audio> и useFallbackAudio
      stopAndClearAudioElement(primary);
      stopAndClearAudioElement(fallback);
      useFallbackAudioRef.current = false;
      activeAudioProxyRef.current = primary;
      setUseFallbackAudio(false);

      if (objectUrlRef.current) {
        revokeIfNotCached(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      currentSourceUrlRef.current = null;
      loadedTrackIdRef.current = null;

      setIsPlaying(false);
      setCurrentTrackId(track.id);
      setCurrentTime(safeTarget);
      setDuration(0);
      pendingSeekSecRef.current = safeTarget;

      try {
        const { url } = await resolveTrackAudioUrl(track);

        if (requestId !== playRequestIdRef.current) {
          revokeIfNotCached(url);
          return;
        }

        objectUrlRef.current = url;
        currentSourceUrlRef.current = url;
        loadedTrackIdRef.current = String(track.id);

        primary.src = url;
        applyVolumeWithFade();

        const applyPosition = () => {
          if (requestId !== playRequestIdRef.current) return;
          const dur = Number.isFinite(primary.duration) ? primary.duration : 0;
          setDuration(dur);
          const clamped = dur > 0 ? Math.min(safeTarget, dur) : safeTarget;
          try {
            primary.currentTime = clamped;
            setCurrentTime(clamped);
          } catch {
            // Игнорируем, если метаданные ещё не готовы
          }
          pendingSeekSecRef.current = null;
        };

        if (primary.readyState >= 1) {
          applyPosition();
        } else {
          primary.addEventListener("loadedmetadata", applyPosition, {
            once: true,
          });
          primary.load();
        }
      } catch (err) {
        if (requestId !== playRequestIdRef.current) return;
        console.warn("Не удалось предзагрузить синхронизированный трек:", err);
      } finally {
        if (requestId === playRequestIdRef.current) {
          isTrackLoadingRef.current = false;
        }
      }
    },
    [resolveTrackAudioUrl, revokeIfNotCached, applyVolumeWithFade]
  );

  /**
   * Запуск конкретного трека с поддержкой IndexedDB, Smart Shuffle и записи в playback_state.
   */
  const playTrack = useCallback(
    async (
      track,
      { recordHistory = true, startPositionSec = 0 } = {}
    ) => {
      if (!track) return;
      const primary = primaryAudioRef.current;
      const fallback = fallbackAudioRef.current;
      if (!primary) return;

      // Фиксируем предыдущий трек в стеке возврата «Назад» для режима Shuffle
      if (
        recordHistory &&
        currentTrackIdRef.current &&
        String(currentTrackIdRef.current) !== String(track.id)
      ) {
        const stack = playHistoryRef.current;
        if (String(stack[stack.length - 1]) !== String(currentTrackIdRef.current)) {
          stack.push(currentTrackIdRef.current);
          if (stack.length > 100) stack.shift();
        }
      }

      // Добавляем трек в буфер истории Smart Shuffle
      if (shuffle) {
        const hist = shuffleHistoryRef.current;
        if (!hist.some((id) => String(id) === String(track.id))) {
          hist.push(track.id);
        }
      }

      const requestId = ++playRequestIdRef.current;
      isTrackLoadingRef.current = true;
      const safeStart =
        Number.isFinite(startPositionSec) && startPositionSec > 0
          ? startPositionSec
          : 0;

      // Сбрасываем оба тега <audio> и возвращаемся на основной тег
      stopAndClearAudioElement(primary);
      stopAndClearAudioElement(fallback);
      useFallbackAudioRef.current = false;
      activeAudioProxyRef.current = primary;
      setUseFallbackAudio(false);

      if (objectUrlRef.current) {
        revokeIfNotCached(objectUrlRef.current);
        objectUrlRef.current = null;
      }
      currentSourceUrlRef.current = null;
      loadedTrackIdRef.current = null;
      pendingSeekSecRef.current = safeStart > 0 ? safeStart : null;

      setCurrentTrackId(track.id);
      setCurrentTime(safeStart);
      setDuration(0);
      setStatusMessage("");

      // Сразу сохраняем выбранный трек в playback_state
      pushPlaybackState({
        trackId: track.id,
        positionSec: safeStart,
        playing: true,
      });

      // Инициализируем/возобновляем Web Audio API на ПК синхронно внутри клика
      ensureDesktopAudioGraph();
      applyVolumeWithFade();

      try {
        const { url } = await resolveTrackAudioUrl(track);

        if (requestId !== playRequestIdRef.current) {
          revokeIfNotCached(url);
          return;
        }

        objectUrlRef.current = url;
        currentSourceUrlRef.current = url;
        loadedTrackIdRef.current = String(track.id);

        primary.src = url;
        applyVolumeWithFade();

        if (safeStart > 0) {
          const seekOnMeta = () => {
            if (requestId !== playRequestIdRef.current) return;
            if (Number.isFinite(primary.duration)) {
              primary.currentTime = Math.min(safeStart, primary.duration);
            }
            pendingSeekSecRef.current = null;
          };
          primary.addEventListener("loadedmetadata", seekOnMeta, { once: true });
        }

        const playPromise = primary.play();
        playPromiseRef.current = playPromise;

        if (playPromise !== undefined) {
          await playPromise;
        }

        if (requestId !== playRequestIdRef.current) return;

        setIsPlaying(true);
        pushPlaybackState({
          trackId: track.id,
          positionSec: Number.isFinite(primary.currentTime)
            ? primary.currentTime
            : safeStart,
          playing: true,
        });

        // Если вдруг был прямой HTTP-поток — фоново догружаем в Blob URL
        if (!url.startsWith("blob:")) {
          upgradeHttpStreamToBlob(track, url, requestId);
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
    [
      shuffle,
      revokeIfNotCached,
      pushPlaybackState,
      ensureDesktopAudioGraph,
      applyVolumeWithFade,
      resolveTrackAudioUrl,
      upgradeHttpStreamToBlob,
    ]
  );

  const handleSelectTrack = useCallback(
    (track) => {
      if (
        currentTrack &&
        String(currentTrack.id) === String(track.id) &&
        String(loadedTrackIdRef.current) === String(track.id) &&
        currentSourceUrlRef.current &&
        !isTrackLoadingRef.current
      ) {
        setIsLyricsOpen(true);
        return;
      }
      playTrack(track);
    },
    [currentTrack, playTrack]
  );

  const handleTogglePlay = useCallback(async () => {
    if (!currentTrack) return;
    if (isTrackLoadingRef.current) return;

    const audio = getActiveAudio();
    if (!audio) return;

    // Если аудио ещё не загружено под текущий трек (например, после ошибки или сброса) — запускаем с нуля
    if (
      String(loadedTrackIdRef.current) !== String(currentTrack.id) ||
      !currentSourceUrlRef.current
    ) {
      playTrack(currentTrack, {
        recordHistory: false,
        startPositionSec: currentTime,
      });
      return;
    }

    ensureDesktopAudioGraph();
    applyVolumeWithFade();

    if (audio.paused) {
      try {
        if (
          pendingSeekSecRef.current !== null &&
          Number.isFinite(audio.duration) &&
          audio.duration > 0
        ) {
          audio.currentTime = Math.min(
            pendingSeekSecRef.current,
            audio.duration
          );
          pendingSeekSecRef.current = null;
        }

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
        // Мгновенно синхронизируем позицию при нажатии на Паузу
        pushPlaybackState({
          trackId: currentTrack.id,
          positionSec: audio.currentTime,
          playing: false,
        });
      }
    }
  }, [
    currentTrack,
    currentTime,
    getActiveAudio,
    playTrack,
    ensureDesktopAudioGraph,
    applyVolumeWithFade,
    pushPlaybackState,
  ]);

  /**
   * Выбор следующего трека с поддержкой Smart Shuffle (буфер истории 70%).
   */
  const handleNext = useCallback(() => {
    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (repeatMode === "one" && currentTrack) {
      playTrack(currentTrack, { recordHistory: false });
      return;
    }

    if (shuffle && list.length > 1) {
      const currentIdStr = currentTrack ? String(currentTrack.id) : null;
      const maxHistorySize = Math.max(1, Math.floor(list.length * 0.7));

      // Убеждаемся, что текущий трек зафиксирован в буфере истории
      if (
        currentIdStr &&
        !shuffleHistoryRef.current.some((id) => String(id) === currentIdStr)
      ) {
        shuffleHistoryRef.current.push(currentTrack.id);
      }

      // Ограничиваем длину буфера до 70% от текущего списка
      if (shuffleHistoryRef.current.length > maxHistorySize) {
        shuffleHistoryRef.current = shuffleHistoryRef.current.slice(
          -maxHistorySize
        );
      }

      const historySet = new Set(shuffleHistoryRef.current.map(String));
      let candidates = list.filter(
        (t) =>
          String(t.id) !== currentIdStr && !historySet.has(String(t.id))
      );

      // Если все доступные треки побывали в буфере — сбрасываем буфер, оставляя только последний сыгранный
      if (candidates.length === 0) {
        shuffleHistoryRef.current = currentTrack ? [currentTrack.id] : [];
        candidates = list.filter((t) => String(t.id) !== currentIdStr);
      }

      if (candidates.length === 0) {
        playTrack(list[0]);
        return;
      }

      const picked = candidates[Math.floor(Math.random() * candidates.length)];
      shuffleHistoryRef.current.push(picked.id);
      if (shuffleHistoryRef.current.length > maxHistorySize) {
        shuffleHistoryRef.current = shuffleHistoryRef.current.slice(
          -maxHistorySize
        );
      }

      playTrack(picked);
      return;
    }

    const curIdx = list.findIndex(
      (t) => String(t.id) === String(currentTrack?.id)
    );
    const nextIdx = curIdx + 1;
    if (nextIdx < list.length) {
      playTrack(list[nextIdx]);
    } else if (repeatMode === "all") {
      playTrack(list[0]);
    } else {
      setIsPlaying(false);
    }
  }, [visibleTracks, tracks, repeatMode, shuffle, currentTrack, playTrack]);

  /**
   * Кнопка «Назад»: если <= 3 сек и включён Shuffle — возвращает реальный предыдущий трек из playHistoryRef.
   */
  const handlePrev = useCallback(() => {
    const audio = getActiveAudio();
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      applyVolumeWithFade();
      pushPlaybackState({
        trackId: currentTrack?.id,
        positionSec: 0,
        playing: isPlayingRef.current,
      });
      return;
    }

    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (shuffle) {
      while (playHistoryRef.current.length > 0) {
        const prevId = playHistoryRef.current.pop();
        const found =
          list.find((t) => String(t.id) === String(prevId)) ||
          tracks.find((t) => String(t.id) === String(prevId));
        if (found && String(found.id) !== String(currentTrack?.id)) {
          playTrack(found, { recordHistory: false });
          return;
        }
      }
    }

    const curIdx = list.findIndex(
      (t) => String(t.id) === String(currentTrack?.id)
    );
    const prevIdx = curIdx <= 0 ? list.length - 1 : curIdx - 1;
    playTrack(list[prevIdx], { recordHistory: false });
  }, [
    getActiveAudio,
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
      const audio = getActiveAudio();
      if (!audio || isTrackLoadingRef.current) return;
      const safeTime = Math.max(0, Number(time) || 0);
      audio.currentTime = safeTime;
      setCurrentTime(safeTime);
      applyVolumeWithFade();

      if (seekSyncDebounceRef.current) {
        clearTimeout(seekSyncDebounceRef.current);
      }
      seekSyncDebounceRef.current = setTimeout(() => {
        pushPlaybackState({
          trackId: currentTrackIdRef.current,
          positionSec: safeTime,
          playing: isPlayingRef.current,
        });
      }, 350);
    },
    [getActiveAudio, applyVolumeWithFade, pushPlaybackState]
  );

  // Немедленная синхронизация при отпускании ползунка перемотки
  const handleSeekCommit = useCallback(
    (time) => {
      if (seekSyncDebounceRef.current) {
        clearTimeout(seekSyncDebounceRef.current);
        seekSyncDebounceRef.current = null;
      }
      const safeTime = Math.max(0, Number(time) || 0);
      pushPlaybackState({
        trackId: currentTrackIdRef.current,
        positionSec: safeTime,
        playing: isPlayingRef.current,
      });
    },
    [pushPlaybackState]
  );

  /**
   * Лайк трека: добавляет в «Любимое», а для треков из «Моей волны» дополнительно
   * переводит source в 'yandex_likes', чтобы сохранить трек в постоянной библиотеке.
   */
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
          const res = await supabase.from("user_likes").upsert(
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

      // При лайке трека из «Моей волны» навсегда сохраняем его в 'yandex_likes'
      if (nextLiked && normalizeSource(track.source) === "yandex_wave") {
        handleSaveWaveTrack(track);
      }

      if (error) {
        setStatusMessage("Не удалось сохранить лайк: " + error.message);
        loadLibrary(email);
      }
    },
    [
      resolveOwnerEmail,
      likedIds,
      useUserLikesTable,
      handleSaveWaveTrack,
      loadLibrary,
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

  const cycleRepeat = useCallback(() => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  }, []);

  /**
   * Применяет состояние playback_state, полученное с другого устройства (или при открытии плеера).
   */
  const applyRemotePlaybackState = useCallback(
    (row, { force = false } = {}) => {
      if (!syncEnabledRef.current || !row || !row.track_id) return;

      // Игнорируем эхо собственных обновлений (кроме принудительной ручной синхронизации)
      if (!force && row.device_id === deviceIdRef.current) return;

      // Не перебиваем активное воспроизведение на текущем устройстве
      if (!force && isPlayingRef.current) return;

      const remoteTrackId = String(row.track_id);
      const remotePos = Number(row.position_sec) || 0;
      const remoteKey = `${remoteTrackId}:${Math.round(remotePos * 2)}:${row.updated_at || ""}`;

      if (!force && remoteKey === lastRemoteAppliedKeyRef.current) {
        return;
      }

      const targetTrack = rawTracksRef.current.find(
        (t) => String(t.id) === remoteTrackId
      );
      if (!targetTrack) return;

      lastRemoteAppliedKeyRef.current = remoteKey;

      // Если тот же трек уже открыт и загружен — просто сдвигаем его позицию на точную секунду
      if (
        String(currentTrackIdRef.current) === remoteTrackId &&
        String(loadedTrackIdRef.current) === remoteTrackId &&
        currentSourceUrlRef.current
      ) {
        const audio = getActiveAudio();
        if (audio) {
          const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
          const clamped = dur > 0 ? Math.min(remotePos, dur) : remotePos;
          try {
            audio.currentTime = clamped;
          } catch {
            pendingSeekSecRef.current = clamped;
          }
          setCurrentTime(clamped);
          return;
        }
      }

      // Иначе сбрасываем оба <audio> и подгружаем новый трек на паузе на точной секунде
      loadRemoteTrackPaused(targetTrack, remotePos);
    },
    [getActiveAudio, loadRemoteTrackPaused]
  );

  /**
   * Загружает актуальную строку playback_state из Supabase.
   */
  const pullRemotePlaybackState = useCallback(
    async ({ force = false } = {}) => {
      if (!syncEnabledRef.current) return;
      const email = resolveOwnerEmail();
      if (!email) return;

      try {
        const { data, error } = await supabase
          .from("playback_state")
          .select("*")
          .eq("owner_email", email)
          .maybeSingle();

        if (error) {
          console.warn("Ошибка чтения playback_state:", error);
          return;
        }
        if (data) {
          applyRemotePlaybackState(data, { force });
        }
      } catch (err) {
        console.warn("Исключение при чтении playback_state:", err);
      }
    },
    [resolveOwnerEmail, applyRemotePlaybackState]
  );

  const handleToggleSyncEnabled = useCallback(() => {
    setSyncEnabled((prev) => !prev);
  }, []);

  const handleSyncNow = useCallback(async () => {
    if (!syncEnabledRef.current || isSyncingNow) return;
    setIsSyncingNow(true);
    try {
      if (isPlayingRef.current && currentTrackIdRef.current) {
        await pushPlaybackState({
          trackId: currentTrackIdRef.current,
          playing: true,
        });
      } else {
        await pullRemotePlaybackState({ force: true });
      }
    } finally {
      setIsSyncingNow(false);
    }
  }, [isSyncingNow, pushPlaybackState, pullRemotePlaybackState]);

  // Первичное чтение последней позиции при открытии плеера (после загрузки треков)
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !syncEnabled ||
      !ownerEmail ||
      rawTracks.length === 0 ||
      initialSyncDoneRef.current
    ) {
      return;
    }

    initialSyncDoneRef.current = true;
    if (!isPlayingRef.current && !currentTrackIdRef.current) {
      pullRemotePlaybackState({ force: true });
    }
  }, [authStatus, syncEnabled, ownerEmail, rawTracks.length, pullRemotePlaybackState]);

  // Подписка Supabase Realtime на изменения playback_state
  useEffect(() => {
    if (authStatus !== "allowed" || !syncEnabled || !ownerEmail) return;

    const channel = supabase
      .channel(`playback_sync_${ownerEmail}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "playback_state",
          filter: `owner_email=eq.${ownerEmail}`,
        },
        (payload) => {
          if (payload?.new) {
            applyRemotePlaybackState(payload.new);
          }
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authStatus, syncEnabled, ownerEmail, applyRemotePlaybackState]);

  // Периодическая отправка позиции каждые 3 сек во время игры и запасной опрос каждые 5 сек на паузе
  useEffect(() => {
    if (authStatus !== "allowed" || !syncEnabled || !ownerEmail) return;

    if (isPlaying) {
      const interval = setInterval(() => {
        if (isPlayingRef.current && currentTrackIdRef.current) {
          pushPlaybackState({
            trackId: currentTrackIdRef.current,
            playing: true,
          });
        }
      }, SYNC_PLAYING_INTERVAL_MS);
      return () => clearInterval(interval);
    }

    const pollInterval = setInterval(() => {
      if (!isPlayingRef.current && document.visibilityState === "visible") {
        pullRemotePlaybackState();
      }
    }, SYNC_POLL_PAUSED_INTERVAL_MS);

    return () => clearInterval(pollInterval);
  }, [
    authStatus,
    syncEnabled,
    ownerEmail,
    isPlaying,
    pushPlaybackState,
    pullRemotePlaybackState,
  ]);

  // Синхронизация при сворачивании/закрытии вкладки и при возврате на вкладку
  useEffect(() => {
    if (authStatus !== "allowed" || !syncEnabled || !ownerEmail) return;

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        if (currentTrackIdRef.current) {
          pushPlaybackState({
            trackId: currentTrackIdRef.current,
            playing: isPlayingRef.current,
            useKeepalive: true,
          });
        }
      } else if (document.visibilityState === "visible") {
        if (!isPlayingRef.current) {
          pullRemotePlaybackState();
        }
      }
    };

    const onPageHide = () => {
      if (currentTrackIdRef.current) {
        pushPlaybackState({
          trackId: currentTrackIdRef.current,
          playing: false,
          useKeepalive: true,
        });
      }
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    return () => {
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [
    authStatus,
    syncEnabled,
    ownerEmail,
    pushPlaybackState,
    pullRemotePlaybackState,
  ]);

  // Media Session API: красивая карточка в шторке уведомлений телефона и на экране блокировки
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !("mediaSession" in navigator) ||
      !currentTrack
    ) {
      return;
    }

    let active = true;
    const cleaned = cleanTrackMetadata(currentTrack.title, currentTrack.artist);

    const updateMetadata = async () => {
      let artwork = [
        { src: "icon-512.png", sizes: "512x512", type: "image/png" },
      ];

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

      try {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: cleaned.title || currentTrack.title || "Без названия",
          artist: cleaned.artist || currentTrack.artist || "Неизвестный исполнитель",
          album: "Моя музыка",
          artwork,
        });
      } catch {
        // Игнорируем неподдерживаемые браузеры
      }
    };

    updateMetadata();

    const setHandler = (action, fn) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        // Игнорируем неподдерживаемые системные кнопки
      }
    };

    setHandler("play", () => handleTogglePlay());
    setHandler("pause", () => handleTogglePlay());
    setHandler("previoustrack", () => handlePrev());
    setHandler("nexttrack", () => handleNext());
    setHandler("seekto", (details) => {
      if (details.seekTime !== undefined) {
        handleSeek(details.seekTime);
        handleSeekCommit(details.seekTime);
      }
    });
    setHandler("seekbackward", (details) => {
      const offset = details.seekOffset || 10;
      const cur = getActiveAudio()?.currentTime || 0;
      const nextPos = Math.max(0, cur - offset);
      handleSeek(nextPos);
      handleSeekCommit(nextPos);
    });
    setHandler("seekforward", (details) => {
      const offset = details.seekOffset || 10;
      const audio = getActiveAudio();
      const cur = audio?.currentTime || 0;
      const dur = audio?.duration || cur;
      const nextPos = Math.min(dur, cur + offset);
      handleSeek(nextPos);
      handleSeekCommit(nextPos);
    });

    return () => {
      active = false;
    };
  }, [
    authStatus,
    currentTrack,
    accessToken,
    getActiveAudio,
    handleTogglePlay,
    handlePrev,
    handleNext,
    handleSeek,
    handleSeekCommit,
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

  // Слушатели событий для обоих тегов <audio> (обрабатываем только события активного элемента)
  useEffect(() => {
    const primary = primaryAudioRef.current;
    const fallback = fallbackAudioRef.current;
    if (!primary || !fallback) return;

    const attachListeners = (audio, isFallbackEl) => {
      const isCurrentActive = () => useFallbackAudioRef.current === isFallbackEl;

      const onTimeUpdate = () => {
        if (!isCurrentActive()) return;
        setCurrentTime(audio.currentTime);
        applyVolumeWithFade();
      };

      const onLoadedMetadata = () => {
        if (!isCurrentActive()) return;
        setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
      };

      const onEnded = () => {
        if (!isCurrentActive() || isTrackLoadingRef.current) return;
        handleNext();
      };

      const onPlay = () => {
        if (!isCurrentActive()) return;
        setIsPlaying(true);
      };

      const onPause = () => {
        if (!isCurrentActive()) return;
        setIsPlaying(false);
      };

      const onError = () => {
        if (!isCurrentActive()) return;
        if (!isFallbackEl && currentSourceUrlRef.current) {
          activateCorsFallback();
        }
      };

      audio.addEventListener("timeupdate", onTimeUpdate);
      audio.addEventListener("loadedmetadata", onLoadedMetadata);
      audio.addEventListener("ended", onEnded);
      audio.addEventListener("play", onPlay);
      audio.addEventListener("pause", onPause);
      audio.addEventListener("error", onError);

      return () => {
        audio.removeEventListener("timeupdate", onTimeUpdate);
        audio.removeEventListener("loadedmetadata", onLoadedMetadata);
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("play", onPlay);
        audio.removeEventListener("pause", onPause);
        audio.removeEventListener("error", onError);
      };
    };

    const detachPrimary = attachListeners(primary, false);
    const detachFallback = attachListeners(fallback, true);

    return () => {
      detachPrimary();
      detachFallback();
    };
  }, [authStatus, handleNext, applyVolumeWithFade, activateCorsFallback]);

  const isMuted = !Number.isFinite(volume) ? false : volume === 0;
  const currentTrackKey = currentTrack ? String(currentTrack.id) : "";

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
    <div className="fixed inset-0 flex flex-col bg-[#121212] text-[#F5F5F5] overflow-hidden">
      {/* Основной <audio> (с crossOrigin для Web Audio API на ПК) и резервный без crossOrigin */}
      <audio
        ref={primaryAudioRef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
      />
      <audio ref={fallbackAudioRef} preload="auto" playsInline />

      {/* Мобильная верхняя навигация (< 768px): Меню, Друзья, Синхронизация ⇄, Звук, Выйти + вкладки */}
      <div className="flex flex-col md:hidden shrink-0 bg-[#181818] border-b border-[#2A2A2A]">
        <header className="flex items-center justify-between gap-1.5 px-2.5 py-2 border-b border-[#2A2A2A]">
          <div className="flex items-center gap-1.5 min-w-0">
            <button
              type="button"
              onClick={() => {
                setIsMobileFriendsOpen(false);
                setIsMobileSyncMenuOpen(false);
                setIsMobileMenuOpen(true);
              }}
              aria-label="Открыть меню"
              className="flex items-center gap-1.5 px-2.5 py-1.5 bg-[#121212] border border-[#2A2A2A] text-xs font-medium text-[#FFFFFF] hover:bg-[#242424] shrink-0"
            >
              <Menu size={15} strokeWidth={1.75} />
              <span>Меню</span>
            </button>

            <button
              type="button"
              onClick={() => {
                setIsMobileMenuOpen(false);
                setIsMobileSyncMenuOpen(false);
                setIsMobileFriendsOpen((prev) => !prev);
              }}
              className={`flex items-center gap-1.5 px-2.5 py-1.5 border text-xs font-medium transition-colors truncate ${
                isMobileFriendsOpen || activeView.type === "friend"
                  ? "bg-[#FFCC00] border-[#FFCC00] text-[#000000]"
                  : "bg-[#121212] border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424]"
              }`}
            >
              <Users size={14} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">
                {activeView.type === "friend" ? activeView.name : "Друзья"}
              </span>
              <span
                className={`text-[11px] tabular-nums shrink-0 ${
                  isMobileFriendsOpen || activeView.type === "friend"
                    ? "text-[#000000]/75"
                    : "text-[#8A8A8A]"
                }`}
              >
                {friends.length}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            {/* Кнопка ⇄ Синхронизация */}
            <button
              type="button"
              onClick={() => {
                setIsMobileMenuOpen(false);
                setIsMobileFriendsOpen(false);
                setIsMobileSyncMenuOpen((prev) => !prev);
              }}
              aria-label="Синхронизация между устройствами"
              title={
                syncEnabled
                  ? "Синхронизация: Вкл"
                  : "Синхронизация: Выкл"
              }
              className={`w-8 h-8 flex items-center justify-center border transition-colors ${
                isMobileSyncMenuOpen
                  ? "bg-[#242424] border-[#FFCC00] text-[#FFCC00]"
                  : syncEnabled
                  ? "bg-[#121212] border-[#2A2A2A] text-[#FFCC00] hover:bg-[#242424]"
                  : "bg-[#121212] border-[#2A2A2A] text-[#8A8A8A] hover:bg-[#242424]"
              }`}
            >
              <ArrowLeftRight size={15} strokeWidth={1.75} />
            </button>

            {/* Компактная квадратная кнопка звука Вкл/Выкл (без процентов) */}
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={isMuted ? "Включить звук" : "Отключить звук"}
              title={isMuted ? "Вернуть громкость" : "Отключить звук"}
              className={`w-8 h-8 flex items-center justify-center border transition-colors ${
                isMuted
                  ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
                  : "bg-[#121212] border-[#2A2A2A] text-[#FFCC00] hover:bg-[#242424]"
              }`}
            >
              {isMuted ? (
                <VolumeX size={15} strokeWidth={1.75} />
              ) : (
                <Volume2 size={15} strokeWidth={1.75} />
              )}
            </button>

            {(!accessToken || needsDriveReauth) && (
              <button
                type="button"
                onClick={handleReauthDrive}
                disabled={isReauthingDrive}
                className="flex items-center gap-1 px-2.5 py-1.5 bg-[#FFCC00] text-[#000000] text-xs font-medium hover:bg-[#FFD633] disabled:opacity-50"
              >
                <LogIn size={13} strokeWidth={2} />
                <span>{isReauthingDrive ? "..." : "Войти"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleLogout}
              className="flex items-center gap-1 px-2.5 py-1.5 bg-[#121212] border border-[#2A2A2A] text-xs font-medium text-[#F5F5F5] hover:bg-[#242424] hover:text-[#FFFFFF]"
            >
              <LogOut size={13} strokeWidth={1.75} />
              <span>Выйти</span>
            </button>
          </div>
        </header>

        {/* Компактное меню управления синхронизацией на телефоне */}
        {isMobileSyncMenuOpen && (
          <div className="px-3 py-2.5 bg-[#121212] border-b border-[#2A2A2A] space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-[#8A8A8A]">
                Синхронизация между устройствами:{" "}
                <span
                  className={
                    syncEnabled
                      ? "text-[#FFCC00] font-medium"
                      : "text-[#F5F5F5] font-medium"
                  }
                >
                  {syncEnabled ? "Вкл" : "Выкл"}
                </span>
              </span>
              <button
                type="button"
                onClick={() => setIsMobileSyncMenuOpen(false)}
                aria-label="Закрыть панель синхронизации"
                className="p-1 text-[#8A8A8A] hover:text-[#FFFFFF]"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={handleToggleSyncEnabled}
                className={`flex-1 px-3 py-1.5 text-xs font-medium border transition-colors ${
                  syncEnabled
                    ? "bg-[#181818] border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424]"
                    : "bg-[#FFCC00] border-[#FFCC00] text-[#000000] hover:bg-[#FFD633]"
                }`}
              >
                {syncEnabled ? "Выключить" : "Включить"}
              </button>

              <button
                type="button"
                onClick={handleSyncNow}
                disabled={!syncEnabled || isSyncingNow}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-40 transition-colors"
              >
                <RefreshCw
                  size={12}
                  className={isSyncingNow ? "animate-spin" : ""}
                />
                <span>Синхронизировать сейчас</span>
              </button>
            </div>
          </div>
        )}

        {/* Выпадающий список друзей на мобильном */}
        {isMobileFriendsOpen && (
          <div className="bg-[#121212] border-b border-[#2A2A2A] max-h-60 overflow-y-auto">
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
                        ? "bg-[#181818] text-[#FFCC00] font-semibold"
                        : "bg-[#121212] text-[#F5F5F5] hover:bg-[#181818]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <User
                        size={14}
                        strokeWidth={1.75}
                        className={
                          isSelected
                            ? "text-[#FFCC00] shrink-0"
                            : "text-[#8A8A8A] shrink-0"
                        }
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

        {/* Верхние вкладки мобильной панели: только «Мои треки» и «Любимое» (раздел ЯНДЕКС — в ☰ Меню) */}
        <nav className="grid grid-cols-2">
          <button
            type="button"
            onClick={() => handleSelectView({ type: "my" })}
            className={`flex items-center justify-center gap-2 px-3 py-2.5 text-xs font-medium border-r border-[#2A2A2A] transition-colors ${
              activeView.type === "my"
                ? "bg-[#121212] text-[#FFCC00]"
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
                ? "bg-[#121212] text-[#FFCC00]"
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

      {/* Рабочая область: 3 колонки на ПК, список треков + шторка меню на телефоне */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <Sidebar
          activeView={activeView}
          onSelectView={handleSelectView}
          myCount={myTracks.length}
          likedCount={likedTracks.length}
          yandexWaveCount={yandexWaveTracks.length}
          yandexLikesCount={yandexLikesTracks.length}
          deletedCount={ignoredTracks.length}
          friends={friends}
          currentUserName={currentUserName}
          currentUserEmail={ownerEmail}
          needsDriveReauth={!accessToken || needsDriveReauth}
          isReauthingDrive={isReauthingDrive}
          onReauthDrive={handleReauthDrive}
          onRefresh={() => loadLibrary(ownerEmail)}
          onLogout={handleLogout}
          isLoading={isLoading}
          syncEnabled={syncEnabled}
          isSyncingNow={isSyncingNow}
          onToggleSyncEnabled={handleToggleSyncEnabled}
          onSyncNow={handleSyncNow}
          volume={volume}
          onToggleMute={handleToggleMute}
          isMobileOpen={isMobileMenuOpen}
          onCloseMobile={() => setIsMobileMenuOpen(false)}
        />

        <TrackList
          tracks={visibleTracks}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          cachedIds={cachedIds}
          downloadingIds={downloadingIds}
          savingWaveIds={savingWaveIds}
          accessToken={accessToken}
          sectionTitle={sectionMeta.title}
          emptyMessage={sectionMeta.empty}
          isYandexWaveView={activeView.type === "yandex_wave"}
          isRefreshingWave={isRefreshingWave}
          waveStatusText={waveStatusText}
          onRefreshWave={handleRefreshWave}
          onSaveWaveTrack={handleSaveWaveTrack}
          isDeletedView={activeView.type === "deleted"}
          ignoredTracks={ignoredTracks}
          isLoadingIgnored={isLoadingIgnored}
          restoringIgnoredIds={restoringIgnoredIds}
          onRestoreIgnoredTrack={handleRestoreIgnoredTrack}
          needsDriveReauth={needsDriveReauth}
          isReauthingDrive={isReauthingDrive}
          onReauthDrive={handleReauthDrive}
          onSelectTrack={handleSelectTrack}
          onToggleLike={handleToggleLike}
          onToggleDownload={handleToggleDownload}
          onRequestCloudDelete={handleRequestCloudDelete}
          statusMessage={statusMessage}
        />

        <VolumeBar
          volume={volume}
          onChange={setVolume}
          onToggleMute={handleToggleMute}
        />
      </div>

      {/* Нижняя панель управления с плавным прогресс-баром 60 FPS и жёлтой кнопкой Play/Pause */}
      <PlayerBar
        audioRef={activeAudioProxyRef}
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        volume={volume}
        shuffle={shuffle}
        repeatMode={repeatMode}
        accessToken={accessToken}
        isLyricsOpen={isLyricsOpen}
        isTrackCached={
          Boolean(currentTrackKey) && cachedIds.has(currentTrackKey)
        }
        isTrackDownloading={
          Boolean(currentTrackKey) && downloadingIds.has(currentTrackKey)
        }
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onSeekCommit={handleSeekCommit}
        onToggleMute={handleToggleMute}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onCycleRepeat={cycleRepeat}
        onToggleLike={handleToggleLike}
        onToggleDownload={handleToggleDownload}
        onToggleLyrics={() => setIsLyricsOpen((v) => !v)}
      />

      {/* Полноэкранный режим караоке / текста песни (без обложки) */}
      {isLyricsOpen && currentTrack && (
        <LyricsView
          audioRef={activeAudioProxyRef}
          isPlaying={isPlaying}
          track={currentTrack}
          currentTime={currentTime}
          onSeek={handleSeek}
          onClose={() => setIsLyricsOpen(false)}
          onLyricsLoaded={handleLyricsLoaded}
        />
      )}

      {/* Подтверждение полного удаления трека из облака (Google Диск и сайт) по удержанию 800 мс */}
      {cloudDeleteTrack && (
        <div
          onClick={() => !isDeletingFromCloud && setCloudDeleteTrack(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#000000]/75 p-4"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            role="dialog"
            aria-modal="true"
            className="w-full max-w-sm bg-[#181818] border border-[#2A2A2A] p-5 space-y-4"
          >
            <div className="space-y-1.5">
              <h2 className="text-sm font-semibold text-[#FFFFFF] leading-snug">
                Удалить «{cloudDeleteTrack.title}» навсегда из облака (Google
                Диск и сайт)?
              </h2>
              <p className="text-xs text-[#8A8A8A]">
                Трек будет удалён из базы сайта, а его файлы на Google Диске
                будут поставлены в очередь на физическое удаление.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setCloudDeleteTrack(null)}
                disabled={isDeletingFromCloud}
                className="px-4 py-2 text-xs font-medium bg-[#121212] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-50 transition-colors"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmCloudDelete}
                disabled={isDeletingFromCloud}
                className="px-4 py-2 text-xs font-semibold bg-red-600 border border-red-600 text-[#FFFFFF] hover:bg-red-500 disabled:opacity-50 transition-colors"
              >
                {isDeletingFromCloud ? "Удаление..." : "Удалить навсегда"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}