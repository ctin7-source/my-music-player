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
import { cleanTrackMetadata } from "./lib/lyrics";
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
const VOLUME_STORAGE_KEY = "player_volume";
const DEFAULT_RESTORE_VOLUME = 0.7;
// Потолок громкости на мобильном аудиочипе (убирает клиппинг и хрип на электрогитарах)
const MOBILE_VOLUME_CAP = 0.82;
// Максимальное число Blob URL в оперативном кэше сессии
const MAX_BLOB_CACHE_ENTRIES = 20;
const PLAYBACK_SYNC_INTERVAL_MS = 3000;
const SEEK_SYNC_DEBOUNCE_MS = 250;
const DEVICE_ID_STORAGE_KEY = "music_player_device_id";
const SYNC_ENABLED_STORAGE_KEY = "player_sync_enabled";

// Автообновление списка треков после запроса «Моей волны» (через 6 сек, до 6 проверок)
const WAVE_POLL_INTERVAL_MS = 6000;
const WAVE_POLL_MAX_ATTEMPTS = 6;

// Ключи локального кэша метаданных, чтобы список треков открывался и без интернета
const OFFLINE_TRACKS_KEY = "music_player_offline_tracks_v1";
const OFFLINE_USERS_KEY = "music_player_offline_users_v1";
const OFFLINE_LIKES_KEY = "music_player_offline_likes_v1";

function isMobileViewport() {
  return typeof window !== "undefined" && window.innerWidth < 768;
}

function isMobileDevice() {
  if (typeof navigator !== "undefined") {
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
      return true;
    }
  }
  return isMobileViewport();
}

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
}

function normalizeSource(source) {
  return (source || "").trim().toLowerCase();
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

function readJsonFromStorage(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function writeJsonToStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Игнорируем ошибку переполнения localStorage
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

function getInitialSyncEnabled() {
  try {
    const raw = localStorage.getItem(SYNC_ENABLED_STORAGE_KEY);
    if (raw === "false") return false;
  } catch {
    // По умолчанию синхронизация включена
  }
  return true;
}

function getOrCreateDeviceId() {
  try {
    const existing = sessionStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && crypto.randomUUID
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
    ? Number(row.position_sec).toFixed(2)
    : "0.00";
  return `${row.device_id || ""}|${row.track_id || ""}|${row.updated_at || ""}|${pos}|${Boolean(
    row.is_playing
  )}`;
}

function resolveFallbackArtworkUrl(filename) {
  try {
    return new URL(filename, window.location.href).href;
  } catch {
    return `/${filename}`;
  }
}

/**
 * Безопасно выставляет точную секунду на <audio> сразу или после loadedmetadata.
 * Проверка shouldApply защищает от срабатывания устаревшего обработчика после смены трека.
 */
function seekAudioSafely(audio, targetTime, shouldApply = () => true) {
  if (!audio) return;
  const safePos =
    Number.isFinite(targetTime) && targetTime >= 0 ? targetTime : 0;

  const applyTime = () => {
    if (!shouldApply()) return;
    try {
      const maxDur =
        Number.isFinite(audio.duration) && audio.duration > 0
          ? Math.max(0, audio.duration - 0.1)
          : safePos;
      audio.currentTime = Math.min(safePos, maxDur);
    } catch {
      // Игнорируем, если аудио ещё не готово к перемотке
    }
  };

  if (audio.readyState >= 1) {
    applyTime();
  } else {
    const onMeta = () => {
      applyTime();
    };
    audio.addEventListener("loadedmetadata", onMeta, { once: true });
  }
}

/**
 * Полностью останавливает и очищает конкретный <audio> элемент,
 * чтобы старый поток гарантированно не остался в буфере.
 */
function stopAndClearAudioElement(el) {
  if (!el) return;
  try {
    el.pause();
    el.removeAttribute("src");
    el.src = "";
    el.load();
  } catch {
    // Игнорируем внутренние ошибки сброса браузера
  }
}

export default function App() {
  const initialSession = useMemo(() => {
    const s = getSavedSession();
    const validEmail = isValidEmail(s.userEmail) ? s.userEmail : null;
    if (!validEmail && s.userEmail) {
      logoutGoogle(null);
    }
    return { ...s, userEmail: validEmail };
  }, []);

  const initialVolume = useMemo(() => getInitialVolume(), []);

  // Состояние авторизации и доступа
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
    initialSession.userEmail ? readJsonFromStorage(OFFLINE_USERS_KEY, []) : []
  );
  const [needsDriveReauth, setNeedsDriveReauth] = useState(
    () => Boolean(initialSession.userEmail) && !initialSession.isTokenValid
  );
  const [isReauthingDrive, setIsReauthingDrive] = useState(false);

  // Мобильная навигация: шторка меню, выпадающий список друзей и меню синхронизации
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileFriendsOpen, setIsMobileFriendsOpen] = useState(false);
  const [isMobileSyncMenuOpen, setIsMobileSyncMenuOpen] = useState(false);

  // Управление межплатформенной синхронизацией (сохраняется в localStorage: player_sync_enabled)
  const [syncEnabled, setSyncEnabled] = useState(() => getInitialSyncEnabled());
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  // Состояние «Моей волны» Яндекса (обновление +5 треков и сохранение отдельных треков)
  const [isRefreshingWave, setIsRefreshingWave] = useState(false);
  const [waveStatusText, setWaveStatusText] = useState("");
  const [savingWaveIds, setSavingWaveIds] = useState(() => new Set());

  // Данные плеера (при наличии сохранённой сессии сразу подхватываем кэш метаданных для офлайна)
  const [rawTracks, setRawTracks] = useState(() =>
    initialSession.userEmail ? readJsonFromStorage(OFFLINE_TRACKS_KEY, []) : []
  );
  const [likedIds, setLikedIds] = useState(() => {
    if (!initialSession.userEmail) return new Set();
    const saved = readJsonFromStorage(OFFLINE_LIKES_KEY, []);
    return new Set(Array.isArray(saved) ? saved : []);
  });
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  // activeView: "my" | "liked" | "yandex_wave" | "yandex_likes" | "friend"
  const [activeView, setActiveView] = useState({ type: "my" });
  const [currentTrackId, setCurrentTrackId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [volume, setVolume] = useState(initialVolume);
  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("all");
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);

  // Офлайн-хранилище IndexedDB: ID скачанных треков и треков в процессе скачивания
  const [cachedIds, setCachedIds] = useState(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState(() => new Set());
  // Модальное окно подтверждения удаления трека из памяти устройства (по долгому нажатию 600 мс)
  const [deleteCacheTrack, setDeleteCacheTrack] = useState(null);
  const [isDeletingCache, setIsDeletingCache] = useState(false);

  // Состояние CORS-fallback (true, если текущий трек переключён на резервный <audio> без crossOrigin)
  const [useFallbackAudio, setUseFallbackAudio] = useState(false);

  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Единый нормализованный email владельца для «Моих треков», «ЯНДЕКС» и playback_state
  const ownerEmail = useMemo(() => {
    const email = normalizeEmail(
      currentUserEmail || getSavedSession().userEmail
    );
    return isValidEmail(email) ? email : "";
  }, [currentUserEmail]);

  // Два тега <audio>: основной (с crossOrigin="anonymous" и Web Audio API) и резервный (CORS-fallback)
  const primaryAudioRef = useRef(null);
  const fallbackAudioRef = useRef(null);
  const audioRef = useRef(null);

  // Ссылки Web Audio API (эквалайзер «Поп» -> компрессор -> выходной GainNode)
  const audioCtxRef = useRef(null);
  const mediaSourceNodeRef = useRef(null);
  const outputGainNodeRef = useRef(null);
  const useFallbackAudioRef = useRef(false);

  // Ссылки состояния воспроизведения, загруженного трека и громкости
  const objectUrlRef = useRef(null);
  // Оперативный кэш локальных Blob URL (trackId -> blob: URL), чтобы аудио читалось без обрывов HTTP Range
  const blobUrlCacheRef = useRef(new Map());
  const currentSourceUrlRef = useRef(null);
  const loadedTrackIdRef = useRef(null);
  const volumeRef = useRef(volume);
  const lastVolumeRef = useRef(
    initialVolume > 0 ? initialVolume : DEFAULT_RESTORE_VOLUME
  );
  const playRequestIdRef = useRef(0);
  const playPromiseRef = useRef(null);
  const isTrackLoadingRef = useRef(false);

  // Ссылки умного перемешивания (70%-ный буфер истории и стек реального возврата «Назад»)
  const shuffleHistoryRef = useRef([]);
  const playHistoryRef = useRef([]);

  // Ссылки межплатформенной синхронизации (Supabase Realtime + опрос)
  const deviceIdRef = useRef(getOrCreateDeviceId());
  const syncEnabledRef = useRef(syncEnabled);
  const ownerEmailRef = useRef(ownerEmail);
  const rawTracksRef = useRef(rawTracks);
  const currentTrackIdRef = useRef(currentTrackId);
  const isPlayingRef = useRef(isPlaying);
  const currentTimeRef = useRef(currentTime);
  const pendingSeekSecRef = useRef(null);
  const pendingRemoteSyncRef = useRef(null);
  const lastAppliedRemoteKeyRef = useRef("");
  const isApplyingRemoteSyncRef = useRef(false);
  const hasRestoredInitialPlaybackRef = useRef(false);
  const seekSyncTimerRef = useRef(null);
  const applyRemotePlaybackStateRef = useRef(null);
  const wavePollTimerRef = useRef(null);

  useEffect(() => {
    ownerEmailRef.current = ownerEmail;
  }, [ownerEmail]);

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
    currentTimeRef.current = currentTime;
  }, [currentTime]);

  useEffect(() => {
    syncEnabledRef.current = syncEnabled;
    try {
      localStorage.setItem(SYNC_ENABLED_STORAGE_KEY, String(syncEnabled));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [syncEnabled]);

  // Очистка таймеров и оперативного кэша Blob URL при размонтировании
  useEffect(() => {
    return () => {
      if (wavePollTimerRef.current) {
        clearTimeout(wavePollTimerRef.current);
        wavePollTimerRef.current = null;
      }
      if (seekSyncTimerRef.current) {
        clearTimeout(seekSyncTimerRef.current);
        seekSyncTimerRef.current = null;
      }
      for (const url of blobUrlCacheRef.current.values()) {
        if (url && url.startsWith("blob:")) {
          URL.revokeObjectURL(url);
        }
      }
      blobUrlCacheRef.current.clear();
    };
  }, []);

  // Безопасно освобождает Blob URL только если он не хранится в blobUrlCacheRef
  const revokeIfNotCached = useCallback((url) => {
    if (!url || !url.startsWith("blob:")) return;
    for (const cachedUrl of blobUrlCacheRef.current.values()) {
      if (cachedUrl === url) return;
    }
    URL.revokeObjectURL(url);
  }, []);

  // Сохраняет Blob URL в оперативный кэш сессии с ограничением размера
  const setCachedBlobUrl = useCallback((trackId, blobUrl) => {
    if (!trackId || !blobUrl || !blobUrl.startsWith("blob:")) return;
    const key = String(trackId);
    const cache = blobUrlCacheRef.current;

    const prevUrl = cache.get(key);
    if (prevUrl && prevUrl !== blobUrl) {
      cache.delete(key);
      if (currentSourceUrlRef.current !== prevUrl) {
        URL.revokeObjectURL(prevUrl);
      }
    }

    cache.set(key, blobUrl);

    // Если превышен лимит, удаляем самую старую запись (не трогая текущий активный URL)
    if (cache.size > MAX_BLOB_CACHE_ENTRIES) {
      for (const [oldKey, oldUrl] of cache.entries()) {
        if (oldKey === key || oldUrl === currentSourceUrlRef.current) continue;
        cache.delete(oldKey);
        URL.revokeObjectURL(oldUrl);
        if (cache.size <= MAX_BLOB_CACHE_ENTRIES) break;
      }
    }
  }, []);

  // Удаляет конкретный трек из blobUrlCacheRef (и сбрасывает источник, если трек был открыт на паузе)
  const evictTrackFromBlobCache = useCallback((trackId) => {
    if (!trackId) return;
    const key = String(trackId);
    const cache = blobUrlCacheRef.current;
    const cachedUrl = cache.get(key);

    if (cachedUrl) {
      cache.delete(key);
      const isCurrentlyActiveUrl = currentSourceUrlRef.current === cachedUrl;
      const activeEl = audioRef.current;
      const isActivelyPlaying = Boolean(
        isCurrentlyActiveUrl && activeEl && !activeEl.paused
      );

      if (isCurrentlyActiveUrl && !isActivelyPlaying) {
        stopAndClearAudioElement(primaryAudioRef.current);
        stopAndClearAudioElement(fallbackAudioRef.current);
        currentSourceUrlRef.current = null;
        loadedTrackIdRef.current = null;
        objectUrlRef.current = null;
        URL.revokeObjectURL(cachedUrl);
      } else if (!isCurrentlyActiveUrl) {
        URL.revokeObjectURL(cachedUrl);
      }
    }
  }, []);

  // Полная очистка всех Blob URL (при выходе из аккаунта)
  const clearAllBlobUrlCache = useCallback(() => {
    for (const url of blobUrlCacheRef.current.values()) {
      if (url && url.startsWith("blob:")) {
        URL.revokeObjectURL(url);
      }
    }
    blobUrlCacheRef.current.clear();
  }, []);

  // Возвращает актуальный email владельца из state или localStorage (строго в нижнем регистре)
  const resolveOwnerEmail = useCallback(() => {
    const candidate = normalizeEmail(
      ownerEmailRef.current || getSavedSession().userEmail
    );
    return isValidEmail(candidate) ? candidate : "";
  }, []);

  // Запрос Persistent Storage и загрузка списка ID скачанных треков из IndexedDB при запуске
  const refreshCachedIds = useCallback(async () => {
    const ids = await getAllCachedTrackIds();
    setCachedIds(new Set(ids));
  }, []);

  useEffect(() => {
    requestPersistentStorage();
    refreshCachedIds();
  }, [refreshCachedIds]);

  // Сохранение громкости в localStorage (player_volume) и запоминание последнего ненулевого уровня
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

  /**
   * Инициализация цепочки Web Audio API на основном <audio crossOrigin="anonymous">:
   * Source -> LowShelf (100 Гц, +3.5 дБ) -> Peaking (500 Гц, -1.5 дБ) -> HighShelf (6 кГц, +3.5 дБ)
   * -> DynamicsCompressorNode (threshold -24, knee 30, ratio 6, attack 0.003, release 0.25)
   * -> MakeupGain (1.25) -> OutputGain (плавный fade-out) -> destination.
   * На мобильных устройствах отключено — звук идёт напрямую через нативный <audio> без треска.
   */
  const ensureAudioGraph = useCallback(() => {
    if (isMobileDevice()) return false;

    const audio = primaryAudioRef.current;
    if (!audio) return false;

    try {
      if (!audioCtxRef.current) {
        const AudioContextClass =
          window.AudioContext || window.webkitAudioContext;
        if (!AudioContextClass) return false;

        const ctx = new AudioContextClass();
        const source = ctx.createMediaElementSource(audio);

        // Эквалайзер «Поп» (до компрессора)
        const lowShelf = ctx.createBiquadFilter();
        lowShelf.type = "lowshelf";
        lowShelf.frequency.value = 100;
        lowShelf.gain.value = 3.5;

        const midPeak = ctx.createBiquadFilter();
        midPeak.type = "peaking";
        midPeak.frequency.value = 500;
        midPeak.Q.value = 1.0;
        midPeak.gain.value = -1.5;

        const highShelf = ctx.createBiquadFilter();
        highShelf.type = "highshelf";
        highShelf.frequency.value = 6000;
        highShelf.gain.value = 3.5;

        // Выравнивание громкости через DynamicsCompressorNode
        const compressor = ctx.createDynamicsCompressor();
        compressor.threshold.value = -24;
        compressor.knee.value = 30;
        compressor.ratio.value = 6;
        compressor.attack.value = 0.003;
        compressor.release.value = 0.25;

        // Выходное усиление (+25% для комфортного уровня выше среднего)
        const makeupGain = ctx.createGain();
        makeupGain.gain.value = 1.25;

        // Узел плавного затухания fade-out
        const outputGain = ctx.createGain();
        outputGain.gain.value = 1;

        source.connect(lowShelf);
        lowShelf.connect(midPeak);
        midPeak.connect(highShelf);
        highShelf.connect(compressor);
        compressor.connect(makeupGain);
        makeupGain.connect(outputGain);
        outputGain.connect(ctx.destination);

        audioCtxRef.current = ctx;
        mediaSourceNodeRef.current = source;
        outputGainNodeRef.current = outputGain;
      }

      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
      return true;
    } catch (err) {
      console.warn("Не удалось подключить Web Audio API:", err);
      return false;
    }
  }, []);

  /**
   * Синхронно применяет актуальную громкость и плавное затухание за 4 сек до конца
   * к обоим тегам <audio> (primaryAudioRef и fallbackAudioRef) и узлу Web Audio.
   * На мобильных устройствах потолок ограничен 0.82 (убирает цифровой клиппинг электрогитар).
   */
  const applyVolumeWithFade = useCallback(({ immediate = false } = {}) => {
    const activeAudio = audioRef.current;
    const baseVolume = Math.max(0, Math.min(1, volumeRef.current));
    const isMuted = baseVolume === 0;
    const mobileCeiling = isMobileDevice() ? MOBILE_VOLUME_CAP : 1;
    const cappedVolume = Math.max(0, Math.min(1, baseVolume * mobileCeiling));

    let fadeFactor = 1;
    if (activeAudio && !immediate) {
      const dur = activeAudio.duration;
      const cur = activeAudio.currentTime;
      if (Number.isFinite(dur) && dur > FADE_OUT_SECONDS * 2) {
        const remaining = dur - cur;
        if (remaining <= FADE_OUT_SECONDS) {
          fadeFactor = Math.max(0, remaining / FADE_OUT_SECONDS);
        }
      }
    }

    const effectiveVolume = Math.max(0, Math.min(1, cappedVolume * fadeFactor));

    if (primaryAudioRef.current) {
      primaryAudioRef.current.muted = isMuted;
      primaryAudioRef.current.volume = outputGainNodeRef.current
        ? cappedVolume
        : effectiveVolume;
    }
    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.muted = isMuted;
      fallbackAudioRef.current.volume = effectiveVolume;
    }

    if (outputGainNodeRef.current && audioCtxRef.current) {
      const now = audioCtxRef.current.currentTime;
      const gainTarget = isMuted ? 0 : fadeFactor;
      if (immediate) {
        outputGainNodeRef.current.gain.cancelScheduledValues(now);
        outputGainNodeRef.current.gain.setValueAtTime(gainTarget, now);
      } else {
        outputGainNodeRef.current.gain.setTargetAtTime(gainTarget, now, 0.04);
      }
    }
  }, []);

  // Применяем сохранённую громкость сразу после рендера <audio> и при изменении ползунка
  useEffect(() => {
    if (authStatus !== "allowed") return;
    if (!audioRef.current && primaryAudioRef.current) {
      audioRef.current = primaryAudioRef.current;
    }
    applyVolumeWithFade({ immediate: true });
  }, [authStatus, volume, applyVolumeWithFade]);

  const handleVolumeChange = useCallback((nextValue) => {
    const clamped = Math.max(0, Math.min(1, Number(nextValue) || 0));
    if (clamped > 0) {
      lastVolumeRef.current = clamped;
    }
    volumeRef.current = clamped;
    setVolume(clamped);
  }, []);

  // Mute / Unmute: запоминает текущую громкость до отключения и возвращает ровно её же (не 100%)
  const handleToggleMute = useCallback(() => {
    if (volumeRef.current > 0) {
      lastVolumeRef.current = volumeRef.current;
      volumeRef.current = 0;
      setVolume(0);
    } else {
      const restored =
        lastVolumeRef.current > 0
          ? lastVolumeRef.current
          : DEFAULT_RESTORE_VOLUME;
      volumeRef.current = restored;
      setVolume(restored);
    }
  }, []);

  // Отправка актуального состояния воспроизведения в Supabase (playback_state)
  const pushPlaybackState = useCallback(
    async ({ trackId, positionSec, playing }) => {
      if (!syncEnabledRef.current) return;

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

  // Надёжная отправка позиции при сворачивании или закрытии вкладки (keepalive fetch)
  const pushPlaybackStateKeepalive = useCallback(
    ({ trackId, positionSec, playing }) => {
      if (!syncEnabledRef.current || isApplyingRemoteSyncRef.current) return;
      const email = resolveOwnerEmail();
      if (!email || !trackId) return;

      const safePos =
        Number.isFinite(positionSec) && positionSec >= 0 ? positionSec : 0;

      const payload = {
        owner_email: email,
        track_id: String(trackId),
        position_sec: safePos,
        is_playing: Boolean(playing),
        device_id: deviceIdRef.current,
        updated_at: new Date().toISOString(),
      };

      const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
      const supabaseKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

      if (supabaseUrl && supabaseKey && typeof fetch === "function") {
        try {
          fetch(
            `${supabaseUrl}/rest/v1/playback_state?on_conflict=owner_email`,
            {
              method: "POST",
              keepalive: true,
              headers: {
                apikey: supabaseKey,
                Authorization: `Bearer ${supabaseKey}`,
                "Content-Type": "application/json",
                Prefer: "resolution=merge-duplicates",
              },
              body: JSON.stringify(payload),
            }
          ).catch(() => {});
          return;
        } catch {
          // Откатываемся на обычный Supabase upsert
        }
      }

      pushPlaybackState({ trackId, positionSec: safePos, playing });
    },
    [resolveOwnerEmail, pushPlaybackState]
  );

  // Загрузка списка треков, друзей и лайков из Supabase (с кэшированием метаданных для офлайна)
  const loadLibrary = useCallback(
    async (userEmail, { silent = false } = {}) => {
      const email = normalizeEmail(userEmail);
      if (!isValidEmail(email)) return null;

      if (!silent) {
        setIsLoading(true);
        setStatusMessage("");
      }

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
          if (!silent) {
            setStatusMessage(
              "Ошибка загрузки базы Supabase: " + tracksRes.error.message
            );
          }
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

        await refreshCachedIds();
        return loadedTracks;
      } catch (err) {
        if (!silent && rawTracksRef.current.length === 0) {
          setStatusMessage(
            "Не удалось загрузить треки: " + (err?.message || String(err))
          );
        }
        await refreshCachedIds();
        return null;
      } finally {
        if (!silent) {
          setIsLoading(false);
        }
      }
    },
    [refreshCachedIds]
  );

  /**
   * Запрос на обновление «Моей волны» (+5 свежих треков от bot.py):
   * Отправляет upsert в yandex_wave_requests и автоматически обновляет список треков
   * каждые 6 секунд, пока бот не завершит подгрузку.
   */
  const handleRefreshYandexWave = useCallback(async () => {
    const email = resolveOwnerEmail();
    if (!email) {
      setWaveStatusText("Не удалось определить email пользователя.");
      return;
    }

    if (wavePollTimerRef.current) {
      clearTimeout(wavePollTimerRef.current);
      wavePollTimerRef.current = null;
    }

    const beforeWaveIds = new Set(
      (rawTracksRef.current || [])
        .filter(
          (t) =>
            normalizeEmail(t.owner_email) === email &&
            normalizeSource(t.source) === "yandex_wave"
        )
        .map((t) => String(t.id))
    );

    setIsRefreshingWave(true);
    setWaveStatusText("Отправляем запрос боту...");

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
        console.error("Ошибка записи в yandex_wave_requests:", error);
        setIsRefreshingWave(false);
        setWaveStatusText("Ошибка запроса Волны: " + error.message);
        return;
      }

      setWaveStatusText(
        "Бот загружает 5 свежих треков — список обновится автоматически..."
      );

      let attempt = 0;

      const pollWaveProgress = async () => {
        attempt += 1;
        const loaded = await loadLibrary(email, { silent: true });

        let reqStatus = "pending";
        try {
          const { data: reqRow } = await supabase
            .from("yandex_wave_requests")
            .select("status")
            .eq("owner_email", email)
            .maybeSingle();
          if (reqRow?.status) {
            reqStatus = String(reqRow.status).toLowerCase();
          }
        } catch {
          // Если чтение статуса недоступно, ориентируемся по новым трекам
        }

        const newWaveCount = Array.isArray(loaded)
          ? loaded.filter(
              (t) =>
                normalizeEmail(t.owner_email) === email &&
                normalizeSource(t.source) === "yandex_wave" &&
                !beforeWaveIds.has(String(t.id))
            ).length
          : 0;

        if (reqStatus === "error" || reqStatus === "failed") {
          setIsRefreshingWave(false);
          setWaveStatusText("Бот не смог обновить Волну. Попробуй позже.");
          return;
        }

        if (reqStatus === "done" || reqStatus === "completed") {
          setIsRefreshingWave(false);
          setWaveStatusText(
            newWaveCount > 0
              ? `Волна обновлена (+${newWaveCount} трек.)`
              : "Волна обновлена."
          );
          return;
        }

        if (newWaveCount >= 5) {
          setIsRefreshingWave(false);
          setWaveStatusText(`Волна обновлена (+${newWaveCount} треков)`);
          return;
        }

        if (attempt >= WAVE_POLL_MAX_ATTEMPTS) {
          setIsRefreshingWave(false);
          setWaveStatusText(
            newWaveCount > 0
              ? `Добавлено треков: +${newWaveCount}`
              : "Если треки ещё загружаются ботом, нажми «Обновить список» чуть позже."
          );
          return;
        }

        if (newWaveCount > 0) {
          setWaveStatusText(
            `Уже загружено +${newWaveCount} трек., ждём остальные...`
          );
        }

        wavePollTimerRef.current = setTimeout(
          pollWaveProgress,
          WAVE_POLL_INTERVAL_MS
        );
      };

      wavePollTimerRef.current = setTimeout(
        pollWaveProgress,
        WAVE_POLL_INTERVAL_MS
      );
    } catch (err) {
      console.error("Исключение при запросе yandex_wave_requests:", err);
      setIsRefreshingWave(false);
      setWaveStatusText("Не удалось отправить запрос: " + (err?.message || err));
    }
  }, [resolveOwnerEmail, loadLibrary]);

  /**
   * Переводит трек из «Моей волны» (source: 'yandex_wave') в постоянную библиотеку
   * ЯНДЕКС (source: 'yandex_likes') в Supabase и локальном кэше.
   */
  const promoteWaveTrackToYandexLikes = useCallback(
    async (track) => {
      if (!track || normalizeSource(track.source) !== "yandex_wave") return true;
      const trackKey = String(track.id);

      setSavingWaveIds((prev) => new Set(prev).add(trackKey));

      setRawTracks((prev) => {
        const updated = prev.map((t) =>
          String(t.id) === trackKey ? { ...t, source: "yandex_likes" } : t
        );
        writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
        return updated;
      });

      try {
        const { error } = await supabase
          .from("tracks")
          .update({ source: "yandex_likes" })
          .eq("id", track.id);

        if (error) {
          console.error(
            "Ошибка сохранения трека из Волны в yandex_likes:",
            error
          );
          setStatusMessage(
            "Не удалось сохранить трек из Волны: " + error.message
          );
          await loadLibrary(resolveOwnerEmail(), { silent: true });
          return false;
        }
        return true;
      } catch (err) {
        console.error("Исключение при сохранении трека из Волны:", err);
        setStatusMessage(
          "Не удалось сохранить трек из Волны: " + (err?.message || String(err))
        );
        await loadLibrary(resolveOwnerEmail(), { silent: true });
        return false;
      } finally {
        setSavingWaveIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [loadLibrary, resolveOwnerEmail]
  );

  // Обработчик кнопки «Сохранить» на строке трека из «Моей волны»
  const handleSaveWaveTrack = useCallback(
    async (track) => {
      if (!track || normalizeSource(track.source) !== "yandex_wave") return;
      const ok = await promoteWaveTrackToYandexLikes(track);
      if (ok) {
        setWaveStatusText(
          `Трек «${track.title}» сохранён в ЯНДЕКС → Мои треки.`
        );
      }
    },
    [promoteWaveTrackToYandexLikes]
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
        const { email, displayName } = await fetchGoogleUserEmail(
          token,
          AUTH_CHECK_TIMEOUT_MS
        );
        setCurrentUserEmail(email);

        const { list, matched } = await checkAllowedUser(email);

        if (!matched) {
          setAllowedUsers([]);
          setAuthStatus("denied");
          return;
        }

        const resolvedName = getUserDisplayName(matched) || displayName;
        saveUserSession({ email, name: resolvedName });
        setSavedUserName(resolvedName);
        setAllowedUsers(list);
        writeJsonToStorage(OFFLINE_USERS_KEY, list);
        setNeedsDriveReauth(false);
        setAuthStatus("allowed");
        await loadLibrary(email);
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

  // Старт приложения: мгновенный вход для сохранённого user_email + фоновая проверка
  useEffect(() => {
    let active = true;
    const session = getSavedSession();

    if (!isValidEmail(session.userEmail)) {
      setAuthStatus("unauthenticated");
      return () => {
        active = false;
      };
    }

    loadLibrary(session.userEmail);

    checkAllowedUser(session.userEmail)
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
        saveUserSession({ email: session.userEmail, name: resolvedName });
      })
      .catch(() => {
        // Офлайн или таймаут: оставляем пользователя в плеере для работы локального кэша
      });

    if (!session.isTokenValid) {
      refreshTokenSilently(session.userEmail)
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

  // Тихое фоновое обновление токена за 2 минуты до истечения (раз в час)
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

  const handleLogout = () => {
    playRequestIdRef.current += 1;
    isTrackLoadingRef.current = false;
    playPromiseRef.current = null;
    useFallbackAudioRef.current = false;
    setUseFallbackAudio(false);
    currentSourceUrlRef.current = null;
    loadedTrackIdRef.current = null;
    pendingSeekSecRef.current = null;
    pendingRemoteSyncRef.current = null;
    lastAppliedRemoteKeyRef.current = "";
    hasRestoredInitialPlaybackRef.current = false;
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setIsMobileMenuOpen(false);
    setIsMobileFriendsOpen(false);
    setIsMobileSyncMenuOpen(false);
    setDeleteCacheTrack(null);
    setIsRefreshingWave(false);
    setWaveStatusText("");

    if (wavePollTimerRef.current) {
      clearTimeout(wavePollTimerRef.current);
      wavePollTimerRef.current = null;
    }

    if (seekSyncTimerRef.current) {
      clearTimeout(seekSyncTimerRef.current);
      seekSyncTimerRef.current = null;
    }

    stopAndClearAudioElement(primaryAudioRef.current);
    stopAndClearAudioElement(fallbackAudioRef.current);
    audioRef.current = primaryAudioRef.current;

    if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
      revokeIfNotCached(objectUrlRef.current);
      objectUrlRef.current = null;
    }
    clearAllBlobUrlCache();

    logoutGoogle(accessToken);
    localStorage.removeItem(OFFLINE_TRACKS_KEY);
    localStorage.removeItem(OFFLINE_USERS_KEY);
    localStorage.removeItem(OFFLINE_LIKES_KEY);

    setAccessToken(null);
    setCurrentUserEmail(null);
    setSavedUserName("");
    setAllowedUsers([]);
    setRawTracks([]);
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

  // Треки с учётом персонального флага is_liked
  const tracks = useMemo(() => {
    return rawTracks.map((t) => ({
      ...t,
      is_liked: likedIds.has(t.id),
    }));
  }, [rawTracks, likedIds]);

  const currentTrack = useMemo(
    () => tracks.find((t) => t.id === currentTrackId) || null,
    [tracks, currentTrackId]
  );

  const currentUserName = useMemo(() => {
    const me = allowedUsers.find(
      (u) => normalizeEmail(u.email) === ownerEmail
    );
    if (me) return getUserDisplayName(me);
    return savedUserName;
  }, [allowedUsers, ownerEmail, savedUserName]);

  // Основной раздел «Мои треки»: СТРОГО только YouTube и ручная загрузка (!source || source === 'youtube')
  const myTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter((t) => {
      if (normalizeEmail(t.owner_email) !== ownerEmail) return false;
      const src = normalizeSource(t.source);
      return !src || src === "youtube";
    });
  }, [tracks, ownerEmail]);

  // Раздел ЯНДЕКС -> «Моя волна» (строго source === 'yandex_wave')
  const yandexWaveTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) =>
        normalizeEmail(t.owner_email) === ownerEmail &&
        normalizeSource(t.source) === "yandex_wave"
    );
  }, [tracks, ownerEmail]);

  // Раздел ЯНДЕКС -> «Мои треки» (строго только треки из Яндекс Музыки: source === 'yandex_likes')
  const yandexLikesTracks = useMemo(() => {
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) =>
        normalizeEmail(t.owner_email) === ownerEmail &&
        normalizeSource(t.source) === "yandex_likes"
    );
  }, [tracks, ownerEmail]);

  // «Любимое»: все лайкнутые треки независимо от источника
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
    if (activeView.type === "yandex_wave") {
      return {
        title: "ЯНДЕКС · Моя волна",
        empty:
          "В «Моей волне» пока нет треков. Нажми «🌊 Обновить Волну (+5 треков)», чтобы бот загрузил свежую подборку.",
      };
    }
    if (activeView.type === "yandex_likes") {
      return {
        title: "ЯНДЕКС · Мои треки",
        empty:
          "Здесь появятся треки, перенесённые из Яндекс Музыки или сохранённые из «Моей волны».",
      };
    }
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
          "В «Любимом» пока пусто. Нажми на сердце у любого своего трека, трека из Яндекса или трека друга.",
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
    setIsMobileSyncMenuOpen(false);
  }, []);

  // Сброс буфера перемешивания и стека истории при переключении Shuffle
  const handleToggleShuffle = useCallback(() => {
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setShuffle((prev) => !prev);
  }, []);

  // Добавление ID трека в 70%-ный буфер истории Shuffle
  const recordInShuffleBuffer = useCallback((trackId, playlistLength) => {
    if (!trackId) return;
    const id = String(trackId);
    const maxBufferSize = Math.max(1, Math.floor((playlistLength || 1) * 0.7));
    const filtered = shuffleHistoryRef.current.filter((item) => item !== id);
    filtered.push(id);
    if (filtered.length > maxBufferSize) {
      shuffleHistoryRef.current = filtered.slice(
        filtered.length - maxBufferSize
      );
    } else {
      shuffleHistoryRef.current = filtered;
    }
  }, []);

  /**
   * Загружает аудио для воспроизведения в локальный Blob URL (blobUrlCache):
   * 1. Сначала проверяет оперативный blobUrlCache (мгновенно из памяти без сети).
   * 2. Затем проверяет постоянный кэш IndexedDB через getCachedAudio (офлайн).
   * 3. Если трека нет в IndexedDB — скачивает целиком через fetch в Blob (Google Диск),
   *    сохраняет в blobUrlCache и отдаёт локальный Blob URL (без обрывов HTTP Range на телефоне/VPN).
   */
  const loadAudioWithSilentRefresh = useCallback(
    async (track) => {
      if (!track) throw new Error("Трек не найден");
      const trackKey = String(track.id);

      // 1. Оперативный кэш Blob URL текущей сессии
      const memBlobUrl = blobUrlCacheRef.current.get(trackKey);
      if (memBlobUrl) {
        return memBlobUrl;
      }

      // 2. Постоянный офлайн-кэш IndexedDB
      const cachedBlob = await getCachedAudio(track.id);
      if (cachedBlob) {
        const blobUrl = URL.createObjectURL(cachedBlob);
        setCachedBlobUrl(trackKey, blobUrl);
        return blobUrl;
      }

      // 3. Прямая ссылка (если нет drive_audio_id) — фоново догрузим в Blob в playTrack
      if (!track.drive_audio_id && track.audio_url) {
        return track.audio_url;
      }

      // 4. Полная загрузка аудиофайла с Google Диска через fetch в Blob -> локальный Blob URL
      const session = getSavedSession();
      let token = accessToken || session.accessToken;

      try {
        const blobUrl = await getAudioObjectUrl(
          track.id,
          track.drive_audio_id,
          token
        );
        setCachedBlobUrl(trackKey, blobUrl);
        return blobUrl;
      } catch (err) {
        if (err.message !== "AUTH_REQUIRED" && err.message !== "AUTH_EXPIRED") {
          throw err;
        }

        try {
          const freshToken = await refreshTokenSilently(resolveOwnerEmail());
          setAccessToken(freshToken);
          setNeedsDriveReauth(false);
          const blobUrl = await getAudioObjectUrl(
            track.id,
            track.drive_audio_id,
            freshToken
          );
          setCachedBlobUrl(trackKey, blobUrl);
          return blobUrl;
        } catch {
          setNeedsDriveReauth(true);
          throw new Error(
            "Нужно обновить доступ к Google Диску — нажми «Войти» вверху экрана."
          );
        }
      }
    },
    [accessToken, resolveOwnerEmail, setCachedBlobUrl]
  );

  /**
   * Фоновая догрузка прямой HTTP-ссылки целиком в локальный Blob URL (blobUrlCache),
   * чтобы перевести воспроизведение из потокового чтения HTTP Range на локальную память телефона.
   */
  const upgradeHttpStreamToBlob = useCallback(
    async (track, remoteUrl, requestId) => {
      if (!track || !remoteUrl || remoteUrl.startsWith("blob:")) return;
      const trackKey = String(track.id);
      if (blobUrlCacheRef.current.has(trackKey)) return;

      try {
        const res = await fetch(remoteUrl);
        if (!res.ok) return;
        const blob = await res.blob();
        if (!blob || blob.size === 0) return;

        const blobUrl = URL.createObjectURL(blob);
        setCachedBlobUrl(trackKey, blobUrl);

        // Если этот трек всё ещё активен — бесшовно переключаем <audio> на локальный Blob URL
        if (
          requestId !== playRequestIdRef.current ||
          String(loadedTrackIdRef.current) !== trackKey
        ) {
          return;
        }

        const activeAudio = audioRef.current;
        if (!activeAudio) return;

        const wasPlaying = !activeAudio.paused;
        const savedTime = Number.isFinite(activeAudio.currentTime)
          ? activeAudio.currentTime
          : 0;

        objectUrlRef.current = blobUrl;
        currentSourceUrlRef.current = blobUrl;
        activeAudio.src = blobUrl;
        activeAudio.load();
        seekAudioSafely(
          activeAudio,
          savedTime,
          () => requestId === playRequestIdRef.current
        );
        applyVolumeWithFade({ immediate: true });

        if (wasPlaying) {
          activeAudio.play().catch(() => {});
        }
      } catch {
        // Если CORS/сеть не позволили фоновый fetch, продолжаем играть текущий поток
      }
    },
    [setCachedBlobUrl, applyVolumeWithFade]
  );

  /**
   * Применение удалённого состояния воспроизведения (с другого устройства или при первом входе):
   * - Если пришёл новый track_id: останавливает и очищает ОБА тега <audio>, сбрасывает useFallbackAudio в false,
   *   подгружает новый трек (сначала IndexedDB, иначе Google Диск) в активный <audio>,
   *   ставит его на паузу и выставляет точную секунду position_sec через loadedmetadata / currentTime.
   * - Если тот же track_id уже загружен в активный <audio>: ставит на паузу и обновляет currentTime.
   */
  const applyRemotePlaybackState = useCallback(
    async (remoteState, { force = false } = {}) => {
      if (!syncEnabledRef.current) return;
      if (!remoteState || !remoteState.track_id) return;

      const remoteKey = buildRemoteStateKey(remoteState);
      if (!force && remoteKey && remoteKey === lastAppliedRemoteKeyRef.current) {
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
        if (playPromiseRef.current) {
          try {
            await playPromiseRef.current;
          } catch {
            // Игнорируем отменённый play()
          }
          playPromiseRef.current = null;
        }

        if (requestId !== playRequestIdRef.current) return;

        if (
          String(loadedTrackIdRef.current) === targetTrackId &&
          currentSourceUrlRef.current &&
          audioRef.current
        ) {
          audioRef.current.pause();
          seekAudioSafely(
            audioRef.current,
            targetPos,
            () => requestId === playRequestIdRef.current
          );
          setCurrentTrackId(foundTrack.id);
          setCurrentTime(targetPos);
          setIsPlaying(false);
          pendingSeekSecRef.current = null;
          applyVolumeWithFade({ immediate: true });
          return;
        }

        stopAndClearAudioElement(primaryAudioRef.current);
        stopAndClearAudioElement(fallbackAudioRef.current);
        useFallbackAudioRef.current = false;
        setUseFallbackAudio(false);
        audioRef.current = primaryAudioRef.current || fallbackAudioRef.current;

        if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
          revokeIfNotCached(objectUrlRef.current);
        }
        objectUrlRef.current = null;
        currentSourceUrlRef.current = null;
        loadedTrackIdRef.current = null;

        setCurrentTrackId(foundTrack.id);
        setCurrentTime(targetPos);
        setDuration(Number(foundTrack.duration) || 0);
        setIsPlaying(false);
        pendingSeekSecRef.current = {
          trackId: targetTrackId,
          positionSec: targetPos,
        };

        let url = null;
        try {
          url = await loadAudioWithSilentRefresh(foundTrack);
        } catch (err) {
          console.warn(
            "Не удалось предзагрузить трек при синхронизации (загрузится по Play):",
            err?.message || err
          );
          return;
        }

        if (requestId !== playRequestIdRef.current) {
          if (url && url.startsWith("blob:")) revokeIfNotCached(url);
          return;
        }

        objectUrlRef.current = url.startsWith("blob:") ? url : null;
        currentSourceUrlRef.current = url;
        loadedTrackIdRef.current = targetTrackId;

        const targetAudio = primaryAudioRef.current || fallbackAudioRef.current;
        if (!targetAudio) return;

        audioRef.current = targetAudio;
        targetAudio.pause();
        targetAudio.src = url;
        targetAudio.load();
        seekAudioSafely(
          targetAudio,
          targetPos,
          () => requestId === playRequestIdRef.current
        );
        applyVolumeWithFade({ immediate: true });
        pendingSeekSecRef.current = null;
      } finally {
        if (requestId === playRequestIdRef.current) {
          isTrackLoadingRef.current = false;
        }
        isApplyingRemoteSyncRef.current = false;
      }
    },
    [applyVolumeWithFade, loadAudioWithSilentRefresh, revokeIfNotCached]
  );

  useEffect(() => {
    applyRemotePlaybackStateRef.current = applyRemotePlaybackState;
  }, [applyRemotePlaybackState]);

  // Переключение синхронизации Вкл / Выкл
  const handleToggleSyncEnabled = useCallback(() => {
    setSyncEnabled((prev) => {
      const next = !prev;
      syncEnabledRef.current = next;
      if (next) {
        lastAppliedRemoteKeyRef.current = "";
      }
      return next;
    });
  }, []);

  // Ручная кнопка «Синхронизировать сейчас»
  const handleSyncNow = useCallback(async () => {
    if (!syncEnabledRef.current) return;
    const email = resolveOwnerEmail();
    if (!email) return;

    setIsSyncingNow(true);
    try {
      const activeAudio = audioRef.current;
      if (
        isPlayingRef.current &&
        currentTrackIdRef.current &&
        activeAudio &&
        !activeAudio.paused
      ) {
        await pushPlaybackState({
          trackId: currentTrackIdRef.current,
          positionSec: activeAudio.currentTime,
          playing: true,
        });
        return;
      }

      const { data, error } = await supabase
        .from("playback_state")
        .select("*")
        .eq("owner_email", email)
        .maybeSingle();

      if (error) {
        console.error("Ошибка ручной синхронизации playback_state:", error);
        return;
      }

      if (data && data.track_id) {
        lastAppliedRemoteKeyRef.current = "";
        await applyRemotePlaybackStateRef.current?.(data, { force: true });
      }
    } finally {
      setIsSyncingNow(false);
    }
  }, [resolveOwnerEmail, pushPlaybackState]);

  // Если удалённое событие пришло до загрузки треков — применяем его, как только треки появились
  useEffect(() => {
    if (
      authStatus === "allowed" &&
      syncEnabled &&
      rawTracks.length > 0 &&
      pendingRemoteSyncRef.current
    ) {
      const pending = pendingRemoteSyncRef.current;
      pendingRemoteSyncRef.current = null;
      applyRemotePlaybackState(pending);
    }
  }, [authStatus, syncEnabled, rawTracks, applyRemotePlaybackState]);

  // Первичное восстановление последней позиции из playback_state при открытии плеера
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !syncEnabled ||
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
        if (!active || !syncEnabledRef.current || !data || !data.track_id) {
          return;
        }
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
  }, [authStatus, syncEnabled, ownerEmail, rawTracks.length]);

  // Подписка на изменения playback_state в реальном времени (Supabase Realtime)
  useEffect(() => {
    if (authStatus !== "allowed" || !syncEnabled || !ownerEmail) return;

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
          if (!syncEnabledRef.current) return;
          const row = payload?.new;
          if (!row || !row.track_id) return;
          if (row.device_id === deviceIdRef.current) return;
          applyRemotePlaybackStateRef.current?.(row);
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authStatus, syncEnabled, ownerEmail]);

  // Мгновенная синхронизация при сворачивании/закрытии вкладки (visibilitychange / pagehide)
  // и фоновый опрос каждые 3 сек при паузе (как в YouTube)
  useEffect(() => {
    if (authStatus !== "allowed" || !syncEnabled || !ownerEmail) return;

    let active = true;

    const pullRemoteState = async () => {
      if (
        !active ||
        !syncEnabledRef.current ||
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

        if (!active || !syncEnabledRef.current || !data || !data.track_id) {
          return;
        }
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

    const flushOnLeave = () => {
      if (!syncEnabledRef.current || !currentTrackIdRef.current) return;
      const activeAudio = audioRef.current;
      const pos =
        activeAudio && Number.isFinite(activeAudio.currentTime)
          ? activeAudio.currentTime
          : currentTimeRef.current || 0;
      pushPlaybackStateKeepalive({
        trackId: currentTrackIdRef.current,
        positionSec: pos,
        playing: Boolean(activeAudio && !activeAudio.paused),
      });
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        flushOnLeave();
      } else if (document.visibilityState === "visible") {
        pullRemoteState();
      }
    };

    const onPageHide = () => {
      flushOnLeave();
    };

    document.addEventListener("visibilitychange", onVisibilityChange);
    window.addEventListener("pagehide", onPageHide);

    const pollTimer = !isPlaying
      ? setInterval(pullRemoteState, PLAYBACK_SYNC_INTERVAL_MS)
      : null;

    return () => {
      active = false;
      if (pollTimer) clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [
    authStatus,
    syncEnabled,
    ownerEmail,
    isPlaying,
    pushPlaybackStateKeepalive,
  ]);

  // Периодическая синхронизация позиции каждые 3 секунды во время воспроизведения
  useEffect(() => {
    if (
      authStatus !== "allowed" ||
      !syncEnabled ||
      !isPlaying ||
      !currentTrackId
    ) {
      return;
    }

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
  }, [authStatus, syncEnabled, isPlaying, currentTrackId, pushPlaybackState]);

  /**
   * Открытие компактного окна подтверждения удаления трека из IndexedDB (по удержанию 600 мс).
   */
  const handleRequestDeleteCache = useCallback(
    (track) => {
      if (!track) return;
      const trackKey = String(track.id);
      if (downloadingIds.has(trackKey)) return;
      if (!cachedIds.has(trackKey)) return;
      setDeleteCacheTrack(track);
    },
    [cachedIds, downloadingIds]
  );

  /**
   * Подтверждённое удаление трека из офлайн-памяти (IndexedDB) и сброс из blobUrlCache.
   */
  const handleConfirmDeleteCache = useCallback(async () => {
    if (!deleteCacheTrack || isDeletingCache) return;
    const trackKey = String(deleteCacheTrack.id);
    setIsDeletingCache(true);

    try {
      await removeCachedAudio(trackKey);
      setCachedIds((prev) => {
        const next = new Set(prev);
        next.delete(trackKey);
        return next;
      });
      evictTrackFromBlobCache(trackKey);
      setDeleteCacheTrack(null);
    } catch (err) {
      setStatusMessage(
        "Не удалось удалить трек из памяти устройства: " +
          (err?.message || String(err))
      );
    } finally {
      setIsDeletingCache(false);
    }
  }, [deleteCacheTrack, isDeletingCache, evictTrackFromBlobCache]);

  /**
   * Кнопка скачивания трека в постоянное хранилище IndexedDB (стиль Яндекс Музыки).
   * Если трек уже скачан — открывает окно подтверждения удаления, чтобы исключить случайное удаление.
   */
  const handleToggleDownload = useCallback(
    async (track) => {
      if (!track) return;
      const trackKey = String(track.id);

      if (downloadingIds.has(trackKey)) return;

      if (cachedIds.has(trackKey)) {
        setDeleteCacheTrack(track);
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
        let token = accessToken || session.accessToken;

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
    [accessToken, cachedIds, downloadingIds, resolveOwnerEmail]
  );

  /**
   * Безопасный CORS-fallback: если основной <audio crossOrigin="anonymous"> выдал ошибку загрузки
   * при воспроизведении прямой ссылки, отключаем Web Audio цепочку для этого трека и запускаем его
   * через резервный чистый <audio> без crossOrigin.
   */
  const activateCorsFallback = useCallback(async () => {
    const fallbackEl = fallbackAudioRef.current;
    const primaryEl = primaryAudioRef.current;
    const url = currentSourceUrlRef.current;
    if (!fallbackEl || !url || useFallbackAudioRef.current) return false;

    const resumeTime =
      primaryEl && Number.isFinite(primaryEl.currentTime)
        ? primaryEl.currentTime
        : currentTimeRef.current || 0;

    stopAndClearAudioElement(primaryEl);
    useFallbackAudioRef.current = true;
    setUseFallbackAudio(true);
    audioRef.current = fallbackEl;

    fallbackEl.src = url;
    fallbackEl.load();
    applyVolumeWithFade({ immediate: true });
    if (resumeTime > 0) {
      seekAudioSafely(fallbackEl, resumeTime);
    }

    try {
      const playPromise = fallbackEl.play();
      playPromiseRef.current = playPromise;
      if (playPromise !== undefined) {
        await playPromise;
      }
      setIsPlaying(true);
      setStatusMessage("");
      if (currentTrackIdRef.current) {
        pushPlaybackState({
          trackId: currentTrackIdRef.current,
          positionSec: fallbackEl.currentTime,
          playing: true,
        });
      }
      return true;
    } catch (err) {
      if (err?.name !== "AbortError") {
        setIsPlaying(false);
        setStatusMessage(
          "Ошибка воспроизведения: " + (err?.message || String(err))
        );
      }
      return false;
    } finally {
      playPromiseRef.current = null;
    }
  }, [applyVolumeWithFade, pushPlaybackState]);

  /**
   * Запуск конкретного трека с подключением Web Audio API (эквалайзер «Поп» + компрессор)
   * и автоматическим fallback при CORS-ошибке.
   */
  const playTrack = useCallback(
    async (
      track,
      { pushPreviousToHistory = false, previousTrackId = null, startAtSec = 0 } = {}
    ) => {
      if (!track) return;
      const primaryEl = primaryAudioRef.current;
      const fallbackEl = fallbackAudioRef.current;
      if (!primaryEl && !fallbackEl) return;

      const requestId = ++playRequestIdRef.current;
      isTrackLoadingRef.current = true;

      const targetStartSec =
        startAtSec > 0
          ? startAtSec
          : pendingSeekSecRef.current?.trackId === String(track.id)
          ? pendingSeekSecRef.current.positionSec
          : 0;
      pendingSeekSecRef.current = null;

      if (
        pushPreviousToHistory &&
        previousTrackId &&
        String(previousTrackId) !== String(track.id)
      ) {
        const stack = playHistoryRef.current;
        if (stack[stack.length - 1] !== String(previousTrackId)) {
          stack.push(String(previousTrackId));
          if (stack.length > 200) stack.shift();
        }
      }

      if (shuffle) {
        const listLen =
          visibleTracks.length > 0 ? visibleTracks.length : tracks.length;
        recordInShuffleBuffer(track.id, listLen);
      }

      setCurrentTrackId(track.id);
      setCurrentTime(targetStartSec);
      setDuration(Number(track.duration) || 0);
      setStatusMessage("");

      stopAndClearAudioElement(primaryEl);
      stopAndClearAudioElement(fallbackEl);
      useFallbackAudioRef.current = false;
      setUseFallbackAudio(false);
      loadedTrackIdRef.current = null;
      currentSourceUrlRef.current = null;

      const targetAudio = primaryEl || fallbackEl;
      audioRef.current = targetAudio;

      if (!isMobileDevice() && targetAudio === primaryEl) {
        ensureAudioGraph();
      }
      applyVolumeWithFade({ immediate: true });

      pushPlaybackState({
        trackId: track.id,
        positionSec: targetStartSec,
        playing: true,
      });

      try {
        const url = await loadAudioWithSilentRefresh(track);

        if (requestId !== playRequestIdRef.current) {
          if (url && url.startsWith("blob:")) revokeIfNotCached(url);
          return;
        }

        if (objectUrlRef.current && objectUrlRef.current.startsWith("blob:")) {
          revokeIfNotCached(objectUrlRef.current);
        }
        objectUrlRef.current = url.startsWith("blob:") ? url : null;
        currentSourceUrlRef.current = url;
        loadedTrackIdRef.current = String(track.id);

        targetAudio.src = url;
        targetAudio.load();
        if (targetStartSec > 0) {
          seekAudioSafely(
            targetAudio,
            targetStartSec,
            () => requestId === playRequestIdRef.current
          );
        }
        applyVolumeWithFade({ immediate: true });

        if (
          !isMobileDevice() &&
          targetAudio === primaryEl &&
          audioCtxRef.current?.state === "suspended"
        ) {
          audioCtxRef.current.resume().catch(() => {});
        }

        const playPromise = targetAudio.play();
        playPromiseRef.current = playPromise;

        if (playPromise !== undefined) {
          await playPromise;
        }

        if (requestId !== playRequestIdRef.current) return;

        setIsPlaying(true);
        pushPlaybackState({
          trackId: track.id,
          positionSec: targetAudio.currentTime || targetStartSec,
          playing: true,
        });

        // Если трек стартовал с прямой HTTP-ссылки (не blob:), фоново скачиваем целиком в Blob URL
        if (!url.startsWith("blob:")) {
          upgradeHttpStreamToBlob(track, url, requestId);
        }
      } catch (err) {
        if (requestId !== playRequestIdRef.current) return;
        if (err?.name === "AbortError") return;

        if (
          !useFallbackAudioRef.current &&
          currentSourceUrlRef.current &&
          !currentSourceUrlRef.current.startsWith("blob:")
        ) {
          const recovered = await activateCorsFallback();
          if (recovered) return;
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
      shuffle,
      visibleTracks.length,
      tracks.length,
      recordInShuffleBuffer,
      ensureAudioGraph,
      applyVolumeWithFade,
      loadAudioWithSilentRefresh,
      upgradeHttpStreamToBlob,
      revokeIfNotCached,
      activateCorsFallback,
      pushPlaybackState,
    ]
  );

  const handleSelectTrack = (track) => {
    if (
      currentTrack?.id === track.id &&
      String(loadedTrackIdRef.current) === String(track.id) &&
      currentSourceUrlRef.current &&
      !isTrackLoadingRef.current
    ) {
      setIsLyricsOpen(true);
      return;
    }
    playTrack(track, {
      pushPreviousToHistory: shuffle && Boolean(currentTrack?.id),
      previousTrackId: currentTrack?.id || null,
    });
  };

  const handleTogglePlay = useCallback(async () => {
    const audio = audioRef.current || primaryAudioRef.current;
    if (!audio || !currentTrack) return;

    if (isTrackLoadingRef.current) return;

    // Если активный трек ещё не загружен в <audio> (например, после синхронизации), загружаем его с сохранённой секунды
    if (
      !currentSourceUrlRef.current ||
      String(loadedTrackIdRef.current) !== String(currentTrack.id)
    ) {
      const startSec =
        pendingSeekSecRef.current?.trackId === String(currentTrack.id)
          ? pendingSeekSecRef.current.positionSec
          : currentTimeRef.current || 0;
      playTrack(currentTrack, { startAtSec: startSec });
      return;
    }

    if (
      !isMobileDevice() &&
      !useFallbackAudioRef.current &&
      audio === primaryAudioRef.current
    ) {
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

  const handleMediaSessionPlay = useCallback(async () => {
    const audio = audioRef.current || primaryAudioRef.current;
    if (!currentTrack) return;
    if (
      !audio ||
      audio.paused ||
      !currentSourceUrlRef.current ||
      String(loadedTrackIdRef.current) !== String(currentTrack.id)
    ) {
      await handleTogglePlay();
    }
  }, [currentTrack, handleTogglePlay]);

  const handleMediaSessionPause = useCallback(async () => {
    const audio = audioRef.current || primaryAudioRef.current;
    if (!audio || !currentTrack || audio.paused) return;
    await handleTogglePlay();
  }, [currentTrack, handleTogglePlay]);

  // Следующий трек (с умным Shuffle и 70%-ным буфером истории)
  const handleNext = useCallback(() => {
    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (repeatMode === "one" && currentTrack) {
      playTrack(currentTrack);
      return;
    }

    if (shuffle) {
      if (list.length === 1) {
        if (repeatMode === "all") {
          playTrack(list[0]);
        } else {
          setIsPlaying(false);
        }
        return;
      }

      const currentId = currentTrack ? String(currentTrack.id) : null;
      const maxBufferSize = Math.max(1, Math.floor(list.length * 0.7));

      if (currentId && !shuffleHistoryRef.current.includes(currentId)) {
        shuffleHistoryRef.current.push(currentId);
      }
      if (shuffleHistoryRef.current.length > maxBufferSize) {
        shuffleHistoryRef.current = shuffleHistoryRef.current.slice(
          shuffleHistoryRef.current.length - maxBufferSize
        );
      }

      const historySet = new Set(shuffleHistoryRef.current);
      let candidates = list.filter((t) => {
        const id = String(t.id);
        return id !== currentId && !historySet.has(id);
      });

      if (candidates.length === 0) {
        shuffleHistoryRef.current = currentId ? [currentId] : [];
        candidates = list.filter((t) => String(t.id) !== currentId);
      }

      if (candidates.length > 0) {
        const nextTrack =
          candidates[Math.floor(Math.random() * candidates.length)];
        playTrack(nextTrack, {
          pushPreviousToHistory: Boolean(currentId),
          previousTrackId: currentId,
        });
        return;
      }
    }

    const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
    const nextIdx = curIdx + 1;
    if (nextIdx < list.length) {
      playTrack(list[nextIdx]);
    } else if (repeatMode === "all") {
      playTrack(list[0]);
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
      applyVolumeWithFade({ immediate: true });
      if (currentTrackIdRef.current) {
        pushPlaybackState({
          trackId: currentTrackIdRef.current,
          positionSec: 0,
          playing: isPlayingRef.current,
        });
      }
      return;
    }

    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (shuffle) {
      while (playHistoryRef.current.length > 0) {
        const prevId = playHistoryRef.current.pop();
        const found = list.find((t) => String(t.id) === String(prevId));
        if (found && String(found.id) !== String(currentTrack?.id)) {
          playTrack(found, { pushPreviousToHistory: false });
          return;
        }
      }
    }

    const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
    const prevIdx = curIdx <= 0 ? list.length - 1 : curIdx - 1;
    playTrack(list[prevIdx]);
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

      if (
        "mediaSession" in navigator &&
        "setPositionState" in navigator.mediaSession &&
        Number.isFinite(audio.duration) &&
        audio.duration > 0
      ) {
        try {
          navigator.mediaSession.setPositionState({
            duration: audio.duration,
            playbackRate: 1,
            position: Math.max(0, Math.min(safeTime, audio.duration)),
          });
        } catch {
          // Игнорируем временные расхождения
        }
      }

      if (seekSyncTimerRef.current) {
        clearTimeout(seekSyncTimerRef.current);
      }
      const trackId = currentTrackIdRef.current;
      if (trackId && syncEnabledRef.current) {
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

  // Мгновенная отправка позиции в Supabase сразу при завершении перемотки
  const handleSeekCommit = useCallback(
    (time) => {
      if (seekSyncTimerRef.current) {
        clearTimeout(seekSyncTimerRef.current);
        seekSyncTimerRef.current = null;
      }
      const trackId = currentTrackIdRef.current;
      if (!trackId || !syncEnabledRef.current) return;
      const safeTime = Number.isFinite(time) && time >= 0 ? time : 0;
      pushPlaybackState({
        trackId,
        positionSec: safeTime,
        playing: isPlayingRef.current,
      });
    },
    [pushPlaybackState]
  );

  /**
   * Лайк трека: добавляет в «Любимое», а для трека из «Моей волны»
   * дополнительно обновляет source на 'yandex_likes', чтобы он навсегда остался в библиотеке.
   */
  const handleToggleLike = async (track) => {
    const nextLiked = !likedIds.has(track.id);

    setLikedIds((prev) => {
      const next = new Set(prev);
      if (nextLiked) next.add(track.id);
      else next.delete(track.id);
      writeJsonToStorage(OFFLINE_LIKES_KEY, Array.from(next));
      return next;
    });

    // Если ставим лайк треку из «Моей волны» — переносим его в постоянную библиотеку yandex_likes
    if (nextLiked && normalizeSource(track.source) === "yandex_wave") {
      promoteWaveTrackToYandexLikes(track);
    }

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

  const handleLyricsLoaded = (trackId, lyrics) => {
    setRawTracks((prev) => {
      const updated = prev.map((t) =>
        t.id === trackId ? { ...t, lyrics } : t
      );
      writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
      return updated;
    });
  };

  const cycleRepeat = () => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  };

  // Media Session API (плеер в шторке уведомлений телефона, на экране блокировки и клавиши Windows 10)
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
      const cleaned = cleanTrackMetadata(
        currentTrack.title,
        currentTrack.artist
      );
      const displayTitle = cleaned.title || currentTrack.title || "Без названия";
      const displayArtist =
        cleaned.artist || currentTrack.artist || "Неизвестный исполнитель";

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

      if (artwork.length === 0) {
        artwork = [
          {
            src: resolveFallbackArtworkUrl("icon-192.png"),
            sizes: "192x192",
            type: "image/png",
          },
          {
            src: resolveFallbackArtworkUrl("icon-512.png"),
            sizes: "512x512",
            type: "image/png",
          },
        ];
      }

      if (!active) return;

      navigator.mediaSession.metadata = new MediaMetadata({
        title: displayTitle,
        artist: displayArtist,
        album: "Моя музыка",
        artwork,
      });
    };

    updateMetadata();

    const setHandler = (action, fn) => {
      try {
        navigator.mediaSession.setActionHandler(action, fn);
      } catch {
        // Игнорируем неподдерживаемые браузером действия
      }
    };

    setHandler("play", () => handleMediaSessionPlay());
    setHandler("pause", () => handleMediaSessionPause());
    setHandler("previoustrack", () => handlePrev());
    setHandler("nexttrack", () => handleNext());
    setHandler("seekto", (details) => {
      if (details.seekTime !== undefined) {
        handleSeek(details.seekTime);
        handleSeekCommit(details.seekTime);
      }
    });
    setHandler("seekbackward", (details) => {
      const offset = Number(details?.seekOffset) || 10;
      const cur = audioRef.current?.currentTime || 0;
      const nextPos = Math.max(0, cur - offset);
      handleSeek(nextPos);
      handleSeekCommit(nextPos);
    });
    setHandler("seekforward", (details) => {
      const offset = Number(details?.seekOffset) || 10;
      const cur = audioRef.current?.currentTime || 0;
      const dur = audioRef.current?.duration || duration || cur;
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
    duration,
    handleMediaSessionPlay,
    handleMediaSessionPause,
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

  // События обоих тегов <audio> (основного и резервного) с защитой от CORS-ошибок
  useEffect(() => {
    const primaryEl = primaryAudioRef.current;
    const fallbackEl = fallbackAudioRef.current;
    const elements = [primaryEl, fallbackEl].filter(Boolean);
    if (elements.length === 0) return;

    const cleanups = elements.map((el) => {
      const onTimeUpdate = () => {
        if (el !== audioRef.current || isApplyingRemoteSyncRef.current) return;
        setCurrentTime(el.currentTime);
        applyVolumeWithFade();
      };
      const onLoadedMetadata = () => {
        if (el !== audioRef.current) return;
        if (Number.isFinite(el.duration) && el.duration > 0) {
          setDuration(el.duration);
        }
      };
      const onEnded = () => {
        if (
          el !== audioRef.current ||
          isTrackLoadingRef.current ||
          isApplyingRemoteSyncRef.current
        ) {
          return;
        }
        handleNext();
      };
      const onPlay = () => {
        if (el !== audioRef.current || isApplyingRemoteSyncRef.current) return;
        setIsPlaying(true);
      };
      const onPause = () => {
        if (el !== audioRef.current || isApplyingRemoteSyncRef.current) return;
        setIsPlaying(false);
      };
      const onError = () => {
        if (
          el !== audioRef.current ||
          isApplyingRemoteSyncRef.current ||
          !el.getAttribute("src")
        ) {
          return;
        }
        if (
          el === primaryEl &&
          !useFallbackAudioRef.current &&
          currentSourceUrlRef.current
        ) {
          activateCorsFallback();
        }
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

  // Закрытый экран входа — если userEmail пустой/недействителен или доступ закрыт
  if (authStatus !== "allowed" || !ownerEmail) {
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
      {/* Основной <audio> для Web Audio API (эквалайзер «Поп» + компрессор на ПК) */}
      <audio
        ref={primaryAudioRef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
      />
      {/* Резервный <audio> без crossOrigin и Web Audio API для CORS-fallback */}
      <audio ref={fallbackAudioRef} preload="auto" playsInline />

      {/* Мобильная верхняя навигация (< 768px): Меню, Друзья, Синхронизация ⇄, Звук, Войти/Выйти + 2 вкладки */}
      <div className="flex flex-col md:hidden shrink-0 bg-[#181818] border-b border-[#2A2A2A]">
        {/* Строка 1: ☰ Меню | 👥 Друзья | ⇄ | 🔊 | Войти / Выйти */}
        <header className="flex items-center justify-between gap-2 px-3 py-2 border-b border-[#2A2A2A]">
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
            {/* Компактная кнопка «⇄ Синхронизация» в мобильной шапке */}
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
                  ? "Синхронизация между устройствами: Вкл"
                  : "Синхронизация между устройствами: Выкл"
              }
              className={`w-8 h-8 flex items-center justify-center border transition-colors ${
                isMobileSyncMenuOpen
                  ? "bg-[#242424] border-[#FFCC00]"
                  : "bg-[#121212] border-[#2A2A2A] hover:bg-[#242424]"
              } ${syncEnabled ? "text-[#FFCC00]" : "text-[#8A8A8A]"}`}
            >
              <ArrowLeftRight size={15} strokeWidth={1.75} />
            </button>

            {/* Компактная квадратная кнопка звука Вкл/Выкл (только иконка) между ⇄ и Выйти */}
            <button
              type="button"
              onClick={handleToggleMute}
              aria-label={volume === 0 ? "Включить звук" : "Отключить звук"}
              title={
                volume === 0 ? "Вернуть сохранённую громкость" : "Отключить звук"
              }
              className={`w-8 h-8 flex items-center justify-center border transition-colors ${
                volume === 0
                  ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
                  : "bg-[#121212] border-[#2A2A2A] text-[#FFCC00] hover:bg-[#242424]"
              }`}
            >
              {volume === 0 ? (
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

        {/* Компактная панель управления синхронизацией на телефоне */}
        {isMobileSyncMenuOpen && (
          <div className="px-3 py-2.5 bg-[#121212] border-b border-[#2A2A2A] space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs text-[#F5F5F5]">
                Синхронизация между устройствами:{" "}
                <strong
                  className={syncEnabled ? "text-[#FFCC00]" : "text-[#8A8A8A]"}
                >
                  {syncEnabled ? "Вкл" : "Выкл"}
                </strong>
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
                className={`flex-1 px-3 py-2 text-xs font-medium border transition-colors ${
                  syncEnabled
                    ? "bg-[#1E1E1E] border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#262626]"
                    : "bg-[#FFCC00] border-[#FFCC00] text-[#000000] hover:bg-[#FFD633]"
                }`}
              >
                {syncEnabled ? "Выключить" : "Включить"}
              </button>

              <button
                type="button"
                onClick={handleSyncNow}
                disabled={!syncEnabled || isSyncingNow}
                className="flex-1 flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#181818] border border-[#2A2A2A] text-[#FFFFFF] hover:bg-[#242424] disabled:opacity-40 transition-colors"
              >
                <RefreshCw
                  size={13}
                  className={isSyncingNow ? "animate-spin" : ""}
                />
                <span>Синхронизировать сейчас</span>
              </button>
            </div>
          </div>
        )}

        {/* Выпадающий список друзей на мобильном (открывается по тапу на «Друзья») */}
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

        {/* Строка 2: Быстрые вкладки «Мои треки» и «Любимое» (раздел ЯНДЕКС находится внутри ☰ Меню) */}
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

      {/* Рабочая область: 3 колонки на ПК, список треков + шторка на телефоне */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <Sidebar
          activeView={activeView}
          onSelectView={handleSelectView}
          myCount={myTracks.length}
          likedCount={likedTracks.length}
          yandexWaveCount={yandexWaveTracks.length}
          yandexLikesCount={yandexLikesTracks.length}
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
          onRefreshWave={handleRefreshYandexWave}
          onSaveWaveTrack={handleSaveWaveTrack}
          needsDriveReauth={needsDriveReauth}
          isReauthingDrive={isReauthingDrive}
          onReauthDrive={handleReauthDrive}
          onSelectTrack={handleSelectTrack}
          onToggleLike={handleToggleLike}
          onToggleDownload={handleToggleDownload}
          onRequestDeleteCache={handleRequestDeleteCache}
          statusMessage={statusMessage}
        />

        <VolumeBar
          volume={volume}
          onChange={handleVolumeChange}
          onToggleMute={handleToggleMute}
        />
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
        onSeekCommit={handleSeekCommit}
        onToggleMute={handleToggleMute}
        onToggleShuffle={handleToggleShuffle}
        onCycleRepeat={cycleRepeat}
        onToggleLike={handleToggleLike}
        onToggleDownload={handleToggleDownload}
        onToggleLyrics={() => setIsLyricsOpen((v) => !v)}
      />

      {/* Полноэкранный режим текста песни (караоке + умная очистка lrclib) */}
      {isLyricsOpen && currentTrack && (
        <LyricsView
          audioRef={audioRef}
          isPlaying={isPlaying}
          track={currentTrack}
          currentTime={currentTime}
          onSeek={(t) => {
            handleSeek(t);
            handleSeekCommit(t);
          }}
          onClose={() => setIsLyricsOpen(false)}
          onLyricsLoaded={handleLyricsLoaded}
        />
      )}

      {/* Компактное всплывающее подтверждение удаления трека из памяти устройства (IndexedDB) */}
      {deleteCacheTrack && (
        <div
          onClick={() => !isDeletingCache && setDeleteCacheTrack(null)}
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
                Удалить «{deleteCacheTrack.title}» из памяти устройства?
              </h2>
              <p className="text-xs text-[#8A8A8A]">
                Трек останется в облачной библиотеке, но для прослушивания
                офлайн его потребуется скачать заново.
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeleteCacheTrack(null)}
                disabled={isDeletingCache}
                className="px-4 py-2 text-xs font-medium bg-[#121212] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-50 transition-colors"
              >
                Отмена
              </button>
              <button
                type="button"
                onClick={handleConfirmDeleteCache}
                disabled={isDeletingCache}
                className="px-4 py-2 text-xs font-semibold bg-red-600 border border-red-600 text-[#FFFFFF] hover:bg-red-500 disabled:opacity-50 transition-colors"
              >
                {isDeletingCache ? "Удаление..." : "Удалить"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}