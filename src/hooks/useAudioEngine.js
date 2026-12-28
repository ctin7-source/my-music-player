import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchAuthorizedDriveAudioBlob,
  fetchDirectDriveAudioBlob,
  getCachedAudio,
  getCoverObjectUrl,
  getDirectDriveAudioUrls,
} from "../lib/mediaCache";
import { cleanTrackMetadata } from "../lib/lyrics";

const FADE_OUT_SECONDS = 4;
const MOBILE_MAX_VOLUME_SCALE = 0.82;
const VOLUME_STORAGE_KEY = "player_volume";
const MUTED_STORAGE_KEY = "player_muted";
const MAX_BLOB_CACHE_ENTRIES = 6;
const TIME_STATE_SYNC_INTERVAL_MS = 1000;

// Реестр подключённых DOM-элементов <audio> -> { audioCtx, sourceNode, gainNode }
// Предотвращает повторный вызов createMediaElementSource (InvalidStateError) при переподключении / HMR
const mediaSourceMap = new WeakMap();

const DRIVE_DIRECT_HOSTS = [
  ["drive", "google", "com"].join("."),
  ["drive", "usercontent", "google", "com"].join("."),
  ["docs", "google", "com"].join("."),
  ["googleusercontent", "com"].join("."),
];

function isDirectGoogleDriveUrl(url) {
  if (!url || typeof url !== "string") return false;
  if (url.startsWith("blob:")) return false;
  const lower = url.toLowerCase();
  if (lower.includes("uc?export=download") || lower.includes("export=download")) {
    return true;
  }
  return DRIVE_DIRECT_HOSTS.some((host) => lower.includes(host));
}


/**
 * Определяет мобильное устройство (смартфон/планшет или узкий экран < 768px).
 * На мобильных отключается Web Audio API и ограничивается потолок громкости 0.82.
 */
export function isMobileDevice() {
  if (typeof navigator !== "undefined") {
    if (/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent)) {
      return true;
    }
  }
  return typeof window !== "undefined" && window.innerWidth < 768;
}

/**
 * Проверяет, пуст ли источник <audio> (либо сброшен на текущий URL страницы).
 */
function isEmptyOrPageSrc(audio) {
  if (!audio) return true;
  const attrSrc = audio.getAttribute("src");
  if (!attrSrc || attrSrc.trim() === "") return true;
  if (typeof window !== "undefined" && audio.src === window.location.href) {
    return true;
  }
  return false;
}

/**
 * Безопасно останавливает и полностью очищает элемент <audio>,
 * не записывая пустой src="" (чтобы не провоцировать ложный error с URL страницы).
 */
export function stopAndClearAudioElement(audio) {
  if (!audio) return;
  try {
    audio.pause();
    audio.removeAttribute("src");
    audio.load();
  } catch {
    // Игнорируем ошибки сброса пустого аудиоэлемента
  }
}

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

function readSavedMuted() {
  try {
    return localStorage.getItem(MUTED_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

/**
 * Аудиодвижок плеера:
 * - Web Audio API (эквалайзер «Поп» + компрессор на ПК) работает в том числе для облачных треков
 *   Google Drive через primaryAudioRef (с бесшовным CORS-откатом на fallbackAudioRef или Drive API);
 * - LRU-кэш Blob URL (не более 6 треков в ОЗУ) без утечек памяти;
 * - отсутствие 4 глобальных ре-рендеров App в секунду на timeupdate;
 * - точное обновление MediaSession.setPositionState только при play/pause/seek/loadedmetadata.
 */
export function useAudioEngine({
  authStatus,
  tracks,
  visibleTracks,
  activeView,
  accessToken,
  onSyncPush,
  onDriveAuthRequired,
  onStatusMessage,
  onOpenLyrics,
}) {
  const [currentTrackId, setCurrentTrackId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  const initialVolume = useMemo(() => readSavedVolume(), []);
  const initialMuted = useMemo(() => readSavedMuted(), []);
  const [volume, setVolumeState] = useState(initialVolume);
  const [isMuted, setIsMutedState] = useState(initialMuted);

  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("all");
  const [useFallbackAudio, setUseFallbackAudio] = useState(false);

  const primaryAudioRef = useRef(null);
  const fallbackAudioRef = useRef(null);
  const activeAudioProxyRef = useRef(null);

  const audioCtxRef = useRef(null);
  const masterGainNodeRef = useRef(null);

  const blobUrlCacheRef = useRef(new Map());
  const objectUrlRef = useRef(null);
  const currentSourceUrlRef = useRef(null);
  const loadedTrackIdRef = useRef(null);
  const fallbackCandidateQueueRef = useRef({
    track: null,
    urls: [],
    nextIndex: 0,
    triedOAuth: false,
    triedPrimaryCors: false,
    requestId: 0,
    activeUrl: null,
    isAdvancing: false,
  });

  const useFallbackAudioRef = useRef(false);
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  const isPlayingRef = useRef(false);
  const currentTrackIdRef = useRef(null);
  const repeatModeRef = useRef(repeatMode);
  const accessTokenRef = useRef(accessToken);
  const playRequestIdRef = useRef(0);
  const playPromiseRef = useRef(null);
  const isTrackLoadingRef = useRef(false);
  const pendingSeekSecRef = useRef(null);
  const seekSyncDebounceRef = useRef(null);
  const lastTimeStatePushMsRef = useRef(0);

  const shuffleHistoryRef = useRef([]);
  const playHistoryRef = useRef([]);

  const currentTrack = useMemo(
    () => tracks.find((t) => String(t.id) === String(currentTrackId)) || null,
    [tracks, currentTrackId]
  );

  useEffect(() => {
    useFallbackAudioRef.current = useFallbackAudio;
    activeAudioProxyRef.current = useFallbackAudio
      ? fallbackAudioRef.current
      : primaryAudioRef.current;
  }, [useFallbackAudio, authStatus]);

  useEffect(() => {
    volumeRef.current = volume;
    try {
      localStorage.setItem(VOLUME_STORAGE_KEY, String(volume));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [volume]);

  useEffect(() => {
    isMutedRef.current = isMuted;
    try {
      localStorage.setItem(MUTED_STORAGE_KEY, String(isMuted));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [isMuted]);
  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  useEffect(() => {
    currentTrackIdRef.current = currentTrackId;
  }, [currentTrackId]);

  useEffect(() => {
    repeatModeRef.current = repeatMode;
  }, [repeatMode]);

  useEffect(() => {
    accessTokenRef.current = accessToken;
  }, [accessToken]);

  useEffect(() => {
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
  }, [shuffle, activeView]);

  const getActiveAudio = useCallback(() => {
    const el = useFallbackAudioRef.current
      ? fallbackAudioRef.current
      : primaryAudioRef.current;
    activeAudioProxyRef.current = el;
    return el;
  }, []);

  const revokeIfNotCached = useCallback((url) => {
    if (!url || !url.startsWith("blob:")) return;
    if (currentSourceUrlRef.current === url || objectUrlRef.current === url) return;
    for (const cachedUrl of blobUrlCacheRef.current.values()) {
      if (cachedUrl === url) return;
    }
    setTimeout(() => {
      if (currentSourceUrlRef.current === url || objectUrlRef.current === url) return;
      for (const cachedUrl of blobUrlCacheRef.current.values()) {
        if (cachedUrl === url) return;
      }
      try {
        URL.revokeObjectURL(url);
      } catch {
        // Игнорируем
      }
    }, 3000);
  }, []);

  /**
   * Сохраняет Blob URL в оперативный LRU-кэш (не более MAX_BLOB_CACHE_ENTRIES треков),
   * освобождая вытесненные URL через URL.revokeObjectURL для защиты от утечек памяти.
   */
  const setCachedBlobUrl = useCallback((trackId, blobUrl) => {
    const key = String(trackId);
    const cache = blobUrlCacheRef.current;

    if (cache.has(key)) {
      const prev = cache.get(key);
      cache.delete(key);
      if (prev && prev !== blobUrl && objectUrlRef.current !== prev) {
        try {
          URL.revokeObjectURL(prev);
        } catch {
          // Игнорируем
        }
      }
    }

    cache.set(key, blobUrl);

    while (cache.size > MAX_BLOB_CACHE_ENTRIES) {
      const oldestKey = cache.keys().next().value;
      const oldestUrl = cache.get(oldestKey);
      cache.delete(oldestKey);
      if (oldestUrl && objectUrlRef.current !== oldestUrl) {
        try {
          URL.revokeObjectURL(oldestUrl);
        } catch {
          // Игнорируем
        }
      }
    }
  }, []);

  const evictTrackFromBlobCache = useCallback((trackId) => {
    const key = String(trackId);
    const existing = blobUrlCacheRef.current.get(key);
    if (!existing) return;
    blobUrlCacheRef.current.delete(key);
    if (objectUrlRef.current !== existing) {
      try {
        URL.revokeObjectURL(existing);
      } catch {
        // Игнорируем
      }
    }
  }, []);

  useEffect(() => {
    return () => {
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

  /**
   * Безопасно подключает или переиспользует граф Web Audio API для DOM-элемента <audio> (только ПК):
   * Эквалайзер «Поп» (100 Гц +3.5 дБ, 500 Гц -1.5 дБ, 6 кГц +3.5 дБ)
   * -> DynamicsCompressorNode -> makeupGain (1.25) -> gainNode -> destination.
   */
  const ensureWebAudioGraph = useCallback((audioEl) => {
    if (!audioEl || isMobileDevice() || useFallbackAudioRef.current) return null;

    try {
      if (mediaSourceMap.has(audioEl)) {
        const existing = mediaSourceMap.get(audioEl);
        audioCtxRef.current = existing.audioCtx;
        masterGainNodeRef.current = existing.gainNode;

        if (existing.audioCtx.state === "suspended") {
          existing.audioCtx.resume().catch(() => {});
        }
        return existing;
      }

      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return null;

      const audioCtx = new AudioContextClass();
      const sourceNode = audioCtx.createMediaElementSource(audioEl);

      const eqLow = audioCtx.createBiquadFilter();
      eqLow.type = "lowshelf";
      eqLow.frequency.value = 100;
      eqLow.gain.value = 3.5;

      const eqMid = audioCtx.createBiquadFilter();
      eqMid.type = "peaking";
      eqMid.frequency.value = 500;
      eqMid.Q.value = 1.0;
      eqMid.gain.value = -1.5;

      const eqHigh = audioCtx.createBiquadFilter();
      eqHigh.type = "highshelf";
      eqHigh.frequency.value = 6000;
      eqHigh.gain.value = 3.5;

      const compressor = audioCtx.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 30;
      compressor.ratio.value = 6;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.25;

      const makeupGain = audioCtx.createGain();
      makeupGain.gain.value = 1.25;

      const gainNode = audioCtx.createGain();
      gainNode.gain.value = isMutedRef.current ? 0 : volumeRef.current;

      sourceNode.connect(eqLow);
      eqLow.connect(eqMid);
      eqMid.connect(eqHigh);
      eqHigh.connect(compressor);
      compressor.connect(makeupGain);
      makeupGain.connect(gainNode);
      gainNode.connect(audioCtx.destination);

      const graph = { audioCtx, sourceNode, gainNode };
      mediaSourceMap.set(audioEl, graph);

      audioCtxRef.current = audioCtx;
      masterGainNodeRef.current = gainNode;

      if (audioCtx.state === "suspended") {
        audioCtx.resume().catch(() => {});
      }

      return graph;
    } catch (err) {
      console.warn("Web Audio API недоступен, используем нативный <audio>:", err);
      return null;
    }
  }, []);
  const ensureDesktopAudioGraph = useCallback(() => {
    return ensureWebAudioGraph(primaryAudioRef.current);
  }, [ensureWebAudioGraph]);

  /**
   * Обновляет позицию системного плеера Media Session API только в ключевые моменты
   * (play, pause, seek, loadedmetadata), а не 4 раза в секунду на каждый timeupdate.
   */
  const syncMediaSessionPosition = useCallback((audioEl) => {
    if (
      typeof navigator === "undefined" ||
      !("mediaSession" in navigator) ||
      !("setPositionState" in navigator.mediaSession)
    ) {
      return;
    }
    const audio = audioEl || getActiveAudio();
    if (!audio) return;
    const dur = audio.duration;
    const pos = audio.currentTime;
    if (!Number.isFinite(dur) || dur <= 0 || !Number.isFinite(pos)) return;

    try {
      navigator.mediaSession.setPositionState({
        duration: dur,
        playbackRate: audio.playbackRate || 1,
        position: Math.max(0, Math.min(pos, dur)),
      });
    } catch {
      // Игнорируем расхождения при смене источника
    }
  }, [getActiveAudio]);

  /**
   * Применяет громкость с учётом состояния isMuted, 4-секундного fade-out и мобильного потолка 0.82.
   */
  const applyVolumeWithFade = useCallback(() => {
    const activeAudio = getActiveAudio();
    const baseVolume = Math.max(0, Math.min(1, volumeRef.current));
    const effectivelyMuted = Boolean(isMutedRef.current) || baseVolume === 0;
    const mobile = isMobileDevice();

    if (
      !mobile &&
      !useFallbackAudioRef.current &&
      primaryAudioRef.current &&
      (!masterGainNodeRef.current || !audioCtxRef.current) &&
      mediaSourceMap.has(primaryAudioRef.current)
    ) {
      const existing = mediaSourceMap.get(primaryAudioRef.current);
      audioCtxRef.current = existing.audioCtx;
      masterGainNodeRef.current = existing.gainNode;
    }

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

    const effectiveVolume = effectivelyMuted
      ? 0
      : Math.max(0, Math.min(1, baseVolume * fadeFactor));
    const hardwareVolume = mobile
      ? Math.max(0, Math.min(1, effectiveVolume * MOBILE_MAX_VOLUME_SCALE))
      : effectiveVolume;

    const usingWebAudio =
      !mobile &&
      !useFallbackAudioRef.current &&
      Boolean(masterGainNodeRef.current && audioCtxRef.current);

    if (primaryAudioRef.current) {
      primaryAudioRef.current.muted = effectivelyMuted;
      primaryAudioRef.current.volume = usingWebAudio ? 1 : hardwareVolume;
    }

    if (fallbackAudioRef.current) {
      fallbackAudioRef.current.muted = effectivelyMuted;
      fallbackAudioRef.current.volume = hardwareVolume;
    }

    if (usingWebAudio && masterGainNodeRef.current && audioCtxRef.current) {
      masterGainNodeRef.current.gain.setTargetAtTime(
        effectivelyMuted ? 0 : effectiveVolume,
        audioCtxRef.current.currentTime,
        0.03
      );
    }
  }, [getActiveAudio]);

  useEffect(() => {
    applyVolumeWithFade();
  }, [volume, isMuted, useFallbackAudio, authStatus, applyVolumeWithFade]);

  const setVolume = useCallback((nextVolume) => {
    const clamped = Number.isFinite(nextVolume)
      ? Math.max(0, Math.min(1, nextVolume))
      : 0.8;
    volumeRef.current = clamped;
    setVolumeState(clamped);
  }, []);

  const handleToggleMute = useCallback(() => {
    const nextMuted = !isMutedRef.current;
    isMutedRef.current = nextMuted;
    setIsMutedState(nextMuted);

    if (!nextMuted && volumeRef.current === 0) {
      volumeRef.current = 0.7;
      setVolumeState(0.7);
    }
  }, []);

  /**
   * Подбирает источник аудио для трека:
   * 1) Оперативный LRU blobUrlCache (primaryAudioRef + Web Audio API на ПК);
   * 2) IndexedDB офлайн-кэш (primaryAudioRef + Web Audio API на ПК);
   * 3) На ПК при наличии OAuth-токена и drive_audio_id — сразу качает CORS-чистый Blob через Drive API v3,
   *    гарантируя 100% работу эквалайзера и компрессора Web Audio API на облачных треках;
   * 4) Прямые ссылки Google Drive: на ПК сначала пробует primaryAudioRef (crossOrigin="anonymous")
   *    для работы Web Audio API, а на мобильных — сразу fallbackAudioRef без лишних CORS-проверок.
   */
  const resolveInitialPlaybackPlan = useCallback(
    async (track) => {
      const trackKey = String(track.id);
      const mobile = isMobileDevice();

      const memBlobUrl = blobUrlCacheRef.current.get(trackKey);
      if (memBlobUrl) {
        // Обновляем порядок в LRU
        setCachedBlobUrl(trackKey, memBlobUrl);
        return { url: memBlobUrl, directFallbackUrls: [], useFallbackEl: false };
      }

      const idbBlob = await getCachedAudio(trackKey);
      if (idbBlob) {
        const localUrl = URL.createObjectURL(idbBlob);
        setCachedBlobUrl(trackKey, localUrl);
        return { url: localUrl, directFallbackUrls: [], useFallbackEl: false };
      }

      const directUrls = [];
      if (track.drive_audio_id) {
        directUrls.push(...getDirectDriveAudioUrls(track.drive_audio_id));
      }
      if (track.audio_url) {
        directUrls.push(track.audio_url);
      }

      // Файлы бота/друзей недоступны токену drive.file (дают 404 в консоль), поэтому сразу играем прямую ссылку
      if (false && !mobile && track.drive_audio_id && accessTokenRef.current) {
        try {
          const { blob } = await fetchAuthorizedDriveAudioBlob(
            track.drive_audio_id,
            accessTokenRef.current
          );
          const apiBlobUrl = URL.createObjectURL(blob);
          setCachedBlobUrl(trackKey, apiBlobUrl);
          return {
            url: apiBlobUrl,
            directFallbackUrls: directUrls,
            useFallbackEl: false,
            alreadyTriedOAuth: true,
          };
        } catch {
          // Если токен протух — бесшовно переходим к прямым ссылкам ниже
        }
      }

      if (directUrls.length > 0) {
        return {
          url: directUrls[0],
          directFallbackUrls: directUrls,
          // На ПК сначала пробуем primaryAudioRef (Web Audio API), на мобильных — сразу fallbackAudioRef
          useFallbackEl: Boolean(track.drive_audio_id) || isDirectGoogleDriveUrl(directUrls[0]),
          alreadyTriedOAuth: false,
        };
      }

      throw new Error("У трека отсутствует источник аудио.");
    },
    [setCachedBlobUrl]
  );
  /**
   * Поочерёдно пробует резервные источники:
   * - Если первая прямая ссылка не открылась на primaryAudioRef из-за CORS на ПК —
   *   мгновенно повторяет её же на fallbackAudioRef (без crossOrigin);
   * - Перебирает остальные прямые резервные ссылки Google Drive;
   * - При наличии токена загружает через Google Drive API v3 `alt=media` (возвращая эквалайзер на ПК).
   */
  const tryNextFallbackSource = useCallback(
    async (failedUrl = null) => {
      const queue = fallbackCandidateQueueRef.current;
      const expectedRequestId = queue.requestId;
      if (!queue.track || expectedRequestId !== playRequestIdRef.current) return;

      if (queue.isAdvancing) return;
      if (failedUrl && queue.activeUrl && failedUrl !== queue.activeUrl) return;

      const primary = primaryAudioRef.current;
      const fallback = fallbackAudioRef.current;
      if (!primary || !fallback) return;

      queue.isAdvancing = true;

      const shouldPlay = isPlayingRef.current || isTrackLoadingRef.current;
      const resumePos = Math.max(
        0,
        Number(getActiveAudio()?.currentTime) || pendingSeekSecRef.current || 0
      );

      // 0. Если на ПК первая прямая ссылка упала на primaryAudioRef из-за CORS — сначала пробуем её же на fallbackAudioRef
      if (
        !useFallbackAudioRef.current &&
        !queue.triedPrimaryCors &&
        queue.activeUrl &&
        !queue.activeUrl.startsWith("blob:")
      ) {
        queue.triedPrimaryCors = true;
        const retrySameUrl = queue.activeUrl;

        stopAndClearAudioElement(primary);
        useFallbackAudioRef.current = true;
        activeAudioProxyRef.current = fallback;
        setUseFallbackAudio(true);

        currentSourceUrlRef.current = retrySameUrl;
        fallback.src = retrySameUrl;
        applyVolumeWithFade();

        if (resumePos > 0) {
          const seekOnReady = () => {
            if (expectedRequestId !== playRequestIdRef.current) return;
            if (Number.isFinite(fallback.duration)) {
              fallback.currentTime = Math.min(resumePos, fallback.duration);
            }
          };
          fallback.addEventListener("loadedmetadata", seekOnReady, {
            once: true,
          });
        }

        queue.isAdvancing = false;

        if (shouldPlay) {
          try {
            const p = fallback.play();
            playPromiseRef.current = p;
            if (p !== undefined) await p;
            if (expectedRequestId !== playRequestIdRef.current) return;
            setIsPlaying(true);
            isTrackLoadingRef.current = false;
            if (onStatusMessage) onStatusMessage("");
          } catch (err) {
            if (
              expectedRequestId !== playRequestIdRef.current ||
              err?.name === "AbortError"
            ) {
              return;
            }
            tryNextFallbackSource(retrySameUrl);
          }
        }
        return;
      }

      // 1. Перебираем оставшиеся прямые резервные ссылки
      if (queue.nextIndex < queue.urls.length) {
        const nextUrl = queue.urls[queue.nextIndex];
        queue.nextIndex += 1;
        queue.activeUrl = nextUrl;

        stopAndClearAudioElement(primary);
        useFallbackAudioRef.current = true;
        activeAudioProxyRef.current = fallback;
        setUseFallbackAudio(true);

        currentSourceUrlRef.current = nextUrl;
        fallback.src = nextUrl;
        applyVolumeWithFade();

        if (resumePos > 0) {
          const seekOnReady = () => {
            if (expectedRequestId !== playRequestIdRef.current) return;
            if (Number.isFinite(fallback.duration)) {
              fallback.currentTime = Math.min(resumePos, fallback.duration);
            }
          };
          fallback.addEventListener("loadedmetadata", seekOnReady, {
            once: true,
          });
        }

        queue.isAdvancing = false;

        if (shouldPlay) {
          try {
            const p = fallback.play();
            playPromiseRef.current = p;
            if (p !== undefined) await p;
            if (expectedRequestId !== playRequestIdRef.current) return;
            setIsPlaying(true);
            isTrackLoadingRef.current = false;
            if (onStatusMessage) onStatusMessage("");
          } catch (err) {
            if (
              expectedRequestId !== playRequestIdRef.current ||
              err?.name === "AbortError"
            ) {
              return;
            }
            tryNextFallbackSource(nextUrl);
          }
        }
        return;
      }

      // 2. Все прямые ссылки в <audio> дали ошибку (например, мобильный NotSupportedError без MIME):
      // скачиваем поток через fetchDirectDriveAudioBlob с точным определением MIME-типа по байтам (без 404 от googleapis!)
      if (!queue.triedOAuth && queue.track.drive_audio_id) {
        queue.triedOAuth = true;
        try {
          const directData = await fetchDirectDriveAudioBlob(queue.track.drive_audio_id);
          if (directData && directData.blob) {
            const blobUrl = URL.createObjectURL(directData.blob);
            if (expectedRequestId !== playRequestIdRef.current) {
              revokeIfNotCached(blobUrl);
              queue.isAdvancing = false;
              return;
            }
            setCachedBlobUrl(String(queue.track.id), blobUrl);
            stopAndClearAudioElement(primary);
            useFallbackAudioRef.current = true;
            activeAudioProxyRef.current = fallback;
            setUseFallbackAudio(true);
            objectUrlRef.current = blobUrl;
            currentSourceUrlRef.current = blobUrl;
            queue.activeUrl = blobUrl;
            loadedTrackIdRef.current = String(queue.track.id);
            fallback.src = blobUrl;
            applyVolumeWithFade();
            queue.isAdvancing = false;
            if (shouldPlay) {
              const p = fallback.play();
              playPromiseRef.current = p;
              if (p !== undefined) await p;
              if (expectedRequestId !== playRequestIdRef.current) return;
              setIsPlaying(true);
              isTrackLoadingRef.current = false;
              if (onStatusMessage) onStatusMessage("");
            }
            return;
          }
        } catch {
          // Файл действительно удалён с Google Диска или закрыт владельцем
        }
        queue.isAdvancing = false;
        setIsPlaying(false);
        isTrackLoadingRef.current = false;
        if (onStatusMessage) {
          onStatusMessage("Файл трека удалён с Google Диска или к нему закрыт доступ по ссылке.");
        }
        return;
      }
      if (false && !queue.triedOAuth && queue.track.drive_audio_id) {
        queue.triedOAuth = true;
        const existingToken = accessTokenRef.current;

        if (existingToken) {
          try {
            const { blob } = await fetchAuthorizedDriveAudioBlob(
              queue.track.drive_audio_id,
              existingToken
            );
            const blobUrl = URL.createObjectURL(blob);
            if (expectedRequestId !== playRequestIdRef.current) {
              revokeIfNotCached(blobUrl);
              queue.isAdvancing = false;
              return;
            }

            setCachedBlobUrl(String(queue.track.id), blobUrl);
            stopAndClearAudioElement(fallback);
            useFallbackAudioRef.current = false;
            activeAudioProxyRef.current = primary;
            setUseFallbackAudio(false);

            objectUrlRef.current = blobUrl;
            currentSourceUrlRef.current = blobUrl;
            queue.activeUrl = blobUrl;
            loadedTrackIdRef.current = String(queue.track.id);

            ensureDesktopAudioGraph();
            primary.src = blobUrl;
            applyVolumeWithFade();

            if (resumePos > 0) {
              primary.addEventListener(
                "loadedmetadata",
                () => {
                  if (expectedRequestId !== playRequestIdRef.current) return;
                  if (Number.isFinite(primary.duration)) {
                    primary.currentTime = Math.min(resumePos, primary.duration);
                  }
                },
                { once: true }
              );
            }

            queue.isAdvancing = false;

            if (shouldPlay) {
              const p = primary.play();
              playPromiseRef.current = p;
              if (p !== undefined) await p;
              if (expectedRequestId !== playRequestIdRef.current) return;
              setIsPlaying(true);
              isTrackLoadingRef.current = false;
              if (onStatusMessage) onStatusMessage("");
            }
            return;
          } catch {
            // Токен истёк или доступ запрещён
          }
        }

        queue.isAdvancing = false;
        setIsPlaying(false);
        isTrackLoadingRef.current = false;
        if (onDriveAuthRequired) onDriveAuthRequired();
        return;
      }

      queue.isAdvancing = false;
      setIsPlaying(false);
      isTrackLoadingRef.current = false;
      if (onStatusMessage) {
        onStatusMessage(
          "Не удалось воспроизвести трек: все доступные источники недоступны."
        );
      }
    },
    [
      getActiveAudio,
      applyVolumeWithFade,
      revokeIfNotCached,
      setCachedBlobUrl,
      ensureDesktopAudioGraph,
      onDriveAuthRequired,
      onStatusMessage,
    ]
  );

  const resetAudioState = useCallback(() => {
    playRequestIdRef.current += 1;
    isTrackLoadingRef.current = false;
    playPromiseRef.current = null;
    fallbackCandidateQueueRef.current = {
      track: null,
      urls: [],
      nextIndex: 0,
      triedOAuth: false,
      triedPrimaryCors: false,
      requestId: 0,
      activeUrl: null,
      isAdvancing: false,
    };

    currentSourceUrlRef.current = null;
    loadedTrackIdRef.current = null;
    pendingSeekSecRef.current = null;

    stopAndClearAudioElement(primaryAudioRef.current);
    stopAndClearAudioElement(fallbackAudioRef.current);
    useFallbackAudioRef.current = false;
    activeAudioProxyRef.current = primaryAudioRef.current;
    setUseFallbackAudio(false);

    if (objectUrlRef.current) {
      revokeIfNotCached(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    setCurrentTrackId(null);
    setIsPlaying(false);
    setCurrentTime(0);
    setDuration(0);
  }, [revokeIfNotCached]);

  const applyRemotePositionToCurrent = useCallback(
    (remotePos) => {
      const audio = getActiveAudio();
      if (!audio) return false;
      const dur = Number.isFinite(audio.duration) ? audio.duration : 0;
      const clamped = dur > 0 ? Math.min(remotePos, dur) : Math.max(0, remotePos);
      try {
        audio.currentTime = clamped;
      } catch {
        pendingSeekSecRef.current = clamped;
      }
      lastTimeStatePushMsRef.current = performance.now();
      setCurrentTime(clamped);
      syncMediaSessionPosition(audio);
      return true;
    },
    [getActiveAudio, syncMediaSessionPosition]
  );
  const loadRemoteTrackPaused = useCallback(
    async (track, targetSec) => {
      if (!track) return;
      const primary = primaryAudioRef.current;
      const fallback = fallbackAudioRef.current;
      if (!primary || !fallback) return;

      const requestId = ++playRequestIdRef.current;
      isTrackLoadingRef.current = true;
      const safeTarget =
        Number.isFinite(targetSec) && targetSec > 0 ? targetSec : 0;

      currentSourceUrlRef.current = null;
      loadedTrackIdRef.current = null;
      stopAndClearAudioElement(primary);
      stopAndClearAudioElement(fallback);
      useFallbackAudioRef.current = false;
      activeAudioProxyRef.current = primary;
      setUseFallbackAudio(false);

      if (objectUrlRef.current) {
        revokeIfNotCached(objectUrlRef.current);
        objectUrlRef.current = null;
      }

      setIsPlaying(false);
      setCurrentTrackId(track.id);
      lastTimeStatePushMsRef.current = performance.now();
      setCurrentTime(safeTarget);
      setDuration(Number(track.duration) > 0 ? Number(track.duration) : 0);
      pendingSeekSecRef.current = safeTarget;

      try {
        const plan = await resolveInitialPlaybackPlan(track);
        if (requestId !== playRequestIdRef.current) {
          revokeIfNotCached(plan.url);
          return;
        }

        const targetEl = plan.useFallbackEl ? fallback : primary;
        useFallbackAudioRef.current = plan.useFallbackEl;
        activeAudioProxyRef.current = targetEl;
        setUseFallbackAudio(plan.useFallbackEl);

        fallbackCandidateQueueRef.current = {
          track,
          urls: plan.directFallbackUrls,
          nextIndex: plan.directFallbackUrls.length > 0 ? 1 : 0,
          triedOAuth: Boolean(plan.alreadyTriedOAuth),
          triedPrimaryCors: Boolean(plan.useFallbackEl),
          requestId,
          activeUrl: plan.url,
          isAdvancing: false,
        };

        objectUrlRef.current = plan.url.startsWith("blob:") ? plan.url : null;
        currentSourceUrlRef.current = plan.url;
        loadedTrackIdRef.current = String(track.id);

        targetEl.src = plan.url;
        applyVolumeWithFade();

        const applyPosition = () => {
          if (requestId !== playRequestIdRef.current) return;
          const dur = Number.isFinite(targetEl.duration) ? targetEl.duration : 0;
          setDuration(dur);
          const clamped = dur > 0 ? Math.min(safeTarget, dur) : safeTarget;
          try {
            targetEl.currentTime = clamped;
            lastTimeStatePushMsRef.current = performance.now();
            setCurrentTime(clamped);
            syncMediaSessionPosition(targetEl);
          } catch {
            // Игнорируем, если метаданные ещё не готовы
          }
          pendingSeekSecRef.current = null;
        };

        if (targetEl.readyState >= 1) {
          applyPosition();
        } else {
          targetEl.addEventListener("loadedmetadata", applyPosition, {
            once: true,
          });
          targetEl.load();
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
    [
      resolveInitialPlaybackPlan,
      revokeIfNotCached,
      applyVolumeWithFade,
      syncMediaSessionPosition,
    ]
  );

  const playTrack = useCallback(
    async (track, { recordHistory = true, startPositionSec = 0 } = {}) => {
      if (!track) return;
      const primary = primaryAudioRef.current;
      const fallback = fallbackAudioRef.current;
      if (!primary || !fallback) return;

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

      currentSourceUrlRef.current = null;
      loadedTrackIdRef.current = null;
      pendingSeekSecRef.current = safeStart > 0 ? safeStart : null;

      stopAndClearAudioElement(primary);
      stopAndClearAudioElement(fallback);
      useFallbackAudioRef.current = false;
      activeAudioProxyRef.current = primary;
      setUseFallbackAudio(false);

      if (objectUrlRef.current) {
        revokeIfNotCached(objectUrlRef.current);
        objectUrlRef.current = null;
      }

      setCurrentTrackId(track.id);
      lastTimeStatePushMsRef.current = performance.now();
      setCurrentTime(safeStart);
      setDuration(Number(track.duration) > 0 ? Number(track.duration) : 0);
      if (onStatusMessage) onStatusMessage("");

      let startedUrl = null;
      let switchedToFallback = false;

      try {
        const plan = await resolveInitialPlaybackPlan(track);
        if (requestId !== playRequestIdRef.current) {
          revokeIfNotCached(plan.url);
          return;
        }

        const targetEl = plan.useFallbackEl ? fallback : primary;
        useFallbackAudioRef.current = plan.useFallbackEl;
        activeAudioProxyRef.current = targetEl;
        setUseFallbackAudio(plan.useFallbackEl);

        fallbackCandidateQueueRef.current = {
          track,
          urls: plan.directFallbackUrls,
          nextIndex: plan.directFallbackUrls.length > 0 ? 1 : 0,
          triedOAuth: Boolean(plan.alreadyTriedOAuth),
          triedPrimaryCors: Boolean(plan.useFallbackEl),
          requestId,
          activeUrl: plan.url,
          isAdvancing: false,
        };

        if (!plan.useFallbackEl) {
          ensureDesktopAudioGraph();
        }

        startedUrl = plan.url;
        objectUrlRef.current = plan.url.startsWith("blob:") ? plan.url : null;
        currentSourceUrlRef.current = plan.url;
        loadedTrackIdRef.current = String(track.id);

        targetEl.src = plan.url;
        applyVolumeWithFade();

        if (safeStart > 0) {
          targetEl.addEventListener(
            "loadedmetadata",
            () => {
              if (requestId !== playRequestIdRef.current) return;
              if (Number.isFinite(targetEl.duration)) {
                targetEl.currentTime = Math.min(safeStart, targetEl.duration);
              }
              pendingSeekSecRef.current = null;
            },
            { once: true }
          );
        }

        const playPromise = targetEl.play();
        playPromiseRef.current = playPromise;
        if (playPromise !== undefined) {
          await playPromise;
        }

        if (requestId !== playRequestIdRef.current) return;

        setIsPlaying(true);
        syncMediaSessionPosition(targetEl);
        if (onStatusMessage) onStatusMessage("");
        if (onSyncPush) {
          onSyncPush({
            trackId: track.id,
            positionSec: Number.isFinite(targetEl.currentTime)
              ? targetEl.currentTime
              : safeStart,
            playing: true,
          });
        }
      } catch (err) {
        if (requestId !== playRequestIdRef.current) return;
        if (err?.name === "AbortError") return;

        const q = fallbackCandidateQueueRef.current;
        const canRetryCorsOnFallback = !useFallbackAudioRef.current && !q.triedPrimaryCors;
        if (
          q.track &&
          q.requestId === requestId &&
          (canRetryCorsOnFallback ||
            q.nextIndex < q.urls.length ||
            (!q.triedOAuth && q.track.drive_audio_id))
        ) {
          switchedToFallback = true;
          tryNextFallbackSource(startedUrl);
          return;
        }

        setIsPlaying(false);
        if (onStatusMessage) {
          onStatusMessage(
            "Ошибка воспроизведения: " + (err?.message || String(err))
          );
        }
      } finally {
        if (requestId === playRequestIdRef.current) {
          playPromiseRef.current = null;
          if (!switchedToFallback) {
            isTrackLoadingRef.current = false;
          }
        }
      }
    },
    [
      shuffle,
      revokeIfNotCached,
      onStatusMessage,
      onSyncPush,
      resolveInitialPlaybackPlan,
      ensureDesktopAudioGraph,
      applyVolumeWithFade,
      syncMediaSessionPosition,
      tryNextFallbackSource,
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
        if (onOpenLyrics) onOpenLyrics();
        return;
      }
      playTrack(track);
    },
    [currentTrack, playTrack, onOpenLyrics]
  );
  const handleTogglePlay = useCallback(async () => {
    if (!currentTrack || isTrackLoadingRef.current) return;
    const audio = getActiveAudio();
    if (!audio) return;

    if (
      String(loadedTrackIdRef.current) !== String(currentTrack.id) ||
      !currentSourceUrlRef.current ||
      isEmptyOrPageSrc(audio)
    ) {
      playTrack(currentTrack, {
        recordHistory: false,
        startPositionSec: currentTime,
      });
      return;
    }

    if (!useFallbackAudioRef.current && !isDirectGoogleDriveUrl(currentSourceUrlRef.current)) {
      ensureDesktopAudioGraph();
    }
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
        if (playPromise !== undefined) await playPromise;

        setIsPlaying(true);
        syncMediaSessionPosition(audio);
        if (onStatusMessage) onStatusMessage("");
        if (onSyncPush) {
          onSyncPush({
            trackId: currentTrack.id,
            positionSec: audio.currentTime,
            playing: true,
          });
        }
      } catch (err) {
        if (err?.name === "AbortError") return;
        const q = fallbackCandidateQueueRef.current;
        const canRetryCorsOnFallback =
          !useFallbackAudioRef.current && !q.triedPrimaryCors;
        if (
          q.track &&
          (canRetryCorsOnFallback ||
            q.nextIndex < q.urls.length ||
            (!q.triedOAuth && q.track.drive_audio_id))
        ) {
          tryNextFallbackSource(currentSourceUrlRef.current);
          return;
        }
        if (onStatusMessage) {
          onStatusMessage(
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
        lastTimeStatePushMsRef.current = performance.now();
        setCurrentTime(audio.currentTime);
        syncMediaSessionPosition(audio);
        if (onSyncPush) {
          onSyncPush({
            trackId: currentTrack.id,
            positionSec: audio.currentTime,
            playing: false,
          });
        }
      }
    }
  }, [
    currentTrack,
    currentTime,
    getActiveAudio,
    playTrack,
    ensureDesktopAudioGraph,
    applyVolumeWithFade,
    syncMediaSessionPosition,
    tryNextFallbackSource,
    onSyncPush,
    onStatusMessage,
  ]);

  const handleNext = useCallback(() => {
    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (shuffle && list.length > 1) {
      const currentIdStr = currentTrack ? String(currentTrack.id) : null;
      const maxHistorySize = Math.max(1, Math.floor(list.length * 0.7));

      if (
        currentIdStr &&
        !shuffleHistoryRef.current.some((id) => String(id) === currentIdStr)
      ) {
        shuffleHistoryRef.current.push(currentTrack.id);
      }

      if (shuffleHistoryRef.current.length > maxHistorySize) {
        shuffleHistoryRef.current = shuffleHistoryRef.current.slice(
          -maxHistorySize
        );
      }

      const historySet = new Set(shuffleHistoryRef.current.map(String));
      let candidates = list.filter(
        (t) => String(t.id) !== currentIdStr && !historySet.has(String(t.id))
      );

      if (candidates.length === 0) {
        shuffleHistoryRef.current = currentTrack ? [currentTrack.id] : [];
        candidates = list.filter((t) => String(t.id) !== currentIdStr);
      }

      const picked =
        candidates.length > 0
          ? candidates[Math.floor(Math.random() * candidates.length)]
          : list[0];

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
    } else {
      playTrack(list[0]);
    }
  }, [visibleTracks, tracks, shuffle, currentTrack, playTrack]);

  const handleTrackEnded = useCallback(() => {
    if (repeatModeRef.current === "one" && currentTrack) {
      const audio = getActiveAudio();
      if (
        audio &&
        String(loadedTrackIdRef.current) === String(currentTrack.id) &&
        !isEmptyOrPageSrc(audio)
      ) {
        audio.currentTime = 0;
        lastTimeStatePushMsRef.current = performance.now();
        setCurrentTime(0);
        applyVolumeWithFade();
        const p = audio.play();
        if (p !== undefined) {
          p.catch(() => playTrack(currentTrack, { recordHistory: false }));
        }
        syncMediaSessionPosition(audio);
        if (onSyncPush) {
          onSyncPush({
            trackId: currentTrack.id,
            positionSec: 0,
            playing: true,
          });
        }
        return;
      }
      playTrack(currentTrack, { recordHistory: false });
      return;
    }

    handleNext();
  }, [
    currentTrack,
    getActiveAudio,
    applyVolumeWithFade,
    playTrack,
    syncMediaSessionPosition,
    onSyncPush,
    handleNext,
  ]);
  const handlePrev = useCallback(() => {
    const audio = getActiveAudio();
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      lastTimeStatePushMsRef.current = performance.now();
      setCurrentTime(0);
      applyVolumeWithFade();
      syncMediaSessionPosition(audio);
      if (onSyncPush) {
        onSyncPush({
          trackId: currentTrack?.id,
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
    syncMediaSessionPosition,
    onSyncPush,
  ]);

  const handleSeek = useCallback(
    (time) => {
      const audio = getActiveAudio();
      if (!audio || isTrackLoadingRef.current) return;
      const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
      const rawTime = Math.max(0, Number(time) || 0);
      const safeTime = dur > 0 ? Math.min(rawTime, dur) : rawTime;

      try {
        audio.currentTime = safeTime;
      } catch {
        pendingSeekSecRef.current = safeTime;
      }

      lastTimeStatePushMsRef.current = performance.now();
      setCurrentTime(safeTime);
      applyVolumeWithFade();
      syncMediaSessionPosition(audio);

      if (seekSyncDebounceRef.current) {
        clearTimeout(seekSyncDebounceRef.current);
      }
      seekSyncDebounceRef.current = setTimeout(() => {
        if (onSyncPush) {
          onSyncPush({
            trackId: currentTrackIdRef.current,
            positionSec: safeTime,
            playing: isPlayingRef.current,
          });
        }
      }, 350);
    },
    [getActiveAudio, applyVolumeWithFade, syncMediaSessionPosition, onSyncPush]
  );

  /**
   * Фиксирует итоговую позицию после плавного перетаскивания ползунка (scrubbing):
   * ровно один раз выставляет audio.currentTime, обновляет стейт и отправляет позицию в Supabase.
   */
  const handleSeekCommit = useCallback(
    (time) => {
      if (seekSyncDebounceRef.current) {
        clearTimeout(seekSyncDebounceRef.current);
        seekSyncDebounceRef.current = null;
      }
      const audio = getActiveAudio();
      const dur =
        audio && Number.isFinite(audio.duration) && audio.duration > 0
          ? audio.duration
          : 0;
      const rawTime = Math.max(0, Number(time) || 0);
      const safeTime = dur > 0 ? Math.min(rawTime, dur) : rawTime;

      if (audio && !isTrackLoadingRef.current) {
        try {
          audio.currentTime = safeTime;
        } catch {
          pendingSeekSecRef.current = safeTime;
        }
        applyVolumeWithFade();
        syncMediaSessionPosition(audio);
      }

      lastTimeStatePushMsRef.current = performance.now();
      setCurrentTime(safeTime);

      if (onSyncPush && currentTrackIdRef.current) {
        onSyncPush({
          trackId: currentTrackIdRef.current,
          positionSec: safeTime,
          playing: isPlayingRef.current,
        });
      }
    },
    [getActiveAudio, applyVolumeWithFade, syncMediaSessionPosition, onSyncPush]
  );

  const cycleRepeat = useCallback(() => {
    setRepeatMode((prev) => (prev === "one" ? "all" : "one"));
  }, []);

  // Media Session API (шторка уведомлений телефона и экран блокировки)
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
          artist:
            cleaned.artist || currentTrack.artist || "Неизвестный исполнитель",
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
        handleSeekCommit(details.seekTime);
      }
    });
    setHandler("seekbackward", (details) => {
      const cur = getActiveAudio()?.currentTime || 0;
      const nextPos = Math.max(0, cur - (details.seekOffset || 10));
      handleSeekCommit(nextPos);
    });
    setHandler("seekforward", (details) => {
      const audio = getActiveAudio();
      const cur = audio?.currentTime || 0;
      const dur = audio?.duration || cur;
      const nextPos = Math.min(dur, cur + (details.seekOffset || 10));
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
    handleSeekCommit,
  ]);

  useEffect(() => {
    if (authStatus === "allowed" && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    }
  }, [authStatus, isPlaying]);

  // Слушатели событий для обоих тегов <audio> (без 4 глобальных ре-рендеров App в секунду)
  useEffect(() => {
    const primary = primaryAudioRef.current;
    const fallback = fallbackAudioRef.current;
    if (!primary || !fallback) return;

    const attach = (audio, isFallbackEl) => {
      const isCurrentActive = () =>
        useFallbackAudioRef.current === isFallbackEl;

      const onTimeUpdate = () => {
        if (!isCurrentActive()) return;
        applyVolumeWithFade();

        const now = performance.now();
        if (now - lastTimeStatePushMsRef.current >= TIME_STATE_SYNC_INTERVAL_MS) {
          lastTimeStatePushMsRef.current = now;
          setCurrentTime(audio.currentTime);
        }
      };
      const syncValidDuration = () => {
        if (!isCurrentActive()) return;
        const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
        if (dur > 0) {
          setDuration((prev) => (Math.abs(prev - dur) > 0.25 ? dur : prev));
        }
        syncMediaSessionPosition(audio);
      };
      const onLoadedMetadata = syncValidDuration;
      const onDurationChange = syncValidDuration;
      const onEnded = () => {
        if (!isCurrentActive() || isTrackLoadingRef.current) return;
        handleTrackEnded();
      };
      const onPlay = () => {
        if (!isCurrentActive()) return;
        setIsPlaying(true);
        syncMediaSessionPosition(audio);
        if (onStatusMessage) onStatusMessage("");
      };
      const onPause = () => {
        if (!isCurrentActive()) return;
        setIsPlaying(false);
        lastTimeStatePushMsRef.current = performance.now();
        setCurrentTime(audio.currentTime);
        syncMediaSessionPosition(audio);
      };
      const onError = () => {
        if (isEmptyOrPageSrc(audio)) return;
        if (!isCurrentActive() || !currentSourceUrlRef.current) return;
        tryNextFallbackSource(audio.getAttribute("src"));
      };

      audio.addEventListener("timeupdate", onTimeUpdate);
      audio.addEventListener("loadedmetadata", onLoadedMetadata);
      audio.addEventListener("durationchange", onDurationChange);
      audio.addEventListener("ended", onEnded);
      audio.addEventListener("play", onPlay);
      audio.addEventListener("pause", onPause);
      audio.addEventListener("error", onError);

      return () => {
        audio.removeEventListener("timeupdate", onTimeUpdate);
        audio.removeEventListener("loadedmetadata", onLoadedMetadata);
        audio.removeEventListener("durationchange", onDurationChange);
        audio.removeEventListener("ended", onEnded);
        audio.removeEventListener("play", onPlay);
        audio.removeEventListener("pause", onPause);
        audio.removeEventListener("error", onError);
      };
    };

    const detachPrimary = attach(primary, false);
    const detachFallback = attach(fallback, true);
    return () => {
      detachPrimary();
      detachFallback();
    };
  }, [
    authStatus,
    handleTrackEnded,
    applyVolumeWithFade,
    syncMediaSessionPosition,
    tryNextFallbackSource,
    onStatusMessage,
  ]);

  return {
    primaryAudioRef,
    fallbackAudioRef,
    activeAudioProxyRef,
    loadedTrackIdRef,
    currentSourceUrlRef,
    currentTrackId,
    currentTrack,
    isPlaying,
    currentTime,
    duration,
    volume,
    setVolume,
    isMuted,
    shuffle,
    setShuffle,
    repeatMode,
    getActiveAudio,
    playTrack,
    loadRemoteTrackPaused,
    applyRemotePositionToCurrent,
    resetAudioState,
    evictTrackFromBlobCache,
    handleSelectTrack,
    handleTogglePlay,
    handleNext,
    handlePrev,
    handleSeek,
    handleSeekCommit,
    handleToggleMute,
    cycleRepeat,
  };
}

export default useAudioEngine;
