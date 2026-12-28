import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  fetchAuthorizedDriveAudioBlob,
  getCachedAudio,
  getCoverObjectUrl,
  getDirectDriveAudioUrls,
} from "../lib/mediaCache";
import { cleanTrackMetadata } from "../lib/lyrics";

const FADE_OUT_SECONDS = 4;
const MOBILE_MAX_VOLUME_SCALE = 0.82;
const VOLUME_STORAGE_KEY = "player_volume";
const MUTED_STORAGE_KEY = "player_muted";

// Реестр подключённых DOM-элементов <audio> -> { audioCtx, sourceNode, gainNode }
// Предотвращает повторный вызов createMediaElementSource (InvalidStateError) при переподключении / HMR
const mediaSourceMap = new WeakMap();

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
 * - primaryAudioRef + fallbackAudioRef (прямые ссылки Google Drive + авторизованный Drive API резерв);
 * - Web Audio API (эквалайзер «Поп» + компрессор только для ПК);
 * - раздельные состояния volume (0..1) и isMuted (true/false): при Mute ползунок остаётся на своей позиции
 *   и может свободно двигаться в тишине, меняя целевой уровень громкости;
 * - потолок громкости 0.82 на телефоне и плавный fade-out за 4 секунды до конца;
 * - 2 состояния повтора: 'all' (по умолчанию, кнопка потухшая — список по кругу) и 'one' (кнопка жёлтая — один трек по кругу);
 * - оперативный blobUrlCache, IndexedDB, Smart Shuffle 70% и Media Session API.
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

  // Раздельные состояния громкости (volume) и беззвучного режима (isMuted)
  const initialVolume = useMemo(() => readSavedVolume(), []);
  const initialMuted = useMemo(() => readSavedMuted(), []);
  const [volume, setVolumeState] = useState(initialVolume);
  const [isMuted, setIsMutedState] = useState(initialMuted);

  const [shuffle, setShuffle] = useState(false);
  // Строго 2 состояния повтора: "all" (по умолчанию, весь список по кругу) и "one" (один трек по кругу)
  const [repeatMode, setRepeatMode] = useState("all");
  const [useFallbackAudio, setUseFallbackAudio] = useState(false);

  // Ссылки на теги <audio> и цепочку Web Audio API
  const primaryAudioRef = useRef(null);
  const fallbackAudioRef = useRef(null);
  const activeAudioProxyRef = useRef(null);

  const audioCtxRef = useRef(null);
  const masterGainNodeRef = useRef(null);

  // Оперативный кэш Blob URL и очередь резервных ссылок Google Drive
  const blobUrlCacheRef = useRef(new Map());
  const objectUrlRef = useRef(null);
  const currentSourceUrlRef = useRef(null);
  const loadedTrackIdRef = useRef(null);
  const fallbackCandidateQueueRef = useRef({
    track: null,
    urls: [],
    nextIndex: 0,
    triedOAuth: false,
    requestId: 0,
    activeUrl: null,
    isAdvancing: false,
  });

  // Актуальные ref-снимки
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

  // Smart Shuffle: буфер истории 70% + стек возврата «Назад»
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
    for (const cachedUrl of blobUrlCacheRef.current.values()) {
      if (cachedUrl === url) return;
    }
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Игнорируем
    }
  }, []);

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

  // Освобождение Blob URL и таймеров при размонтировании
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
   * - Перед вызовом createMediaElementSource(audioEl) проверяет mediaSourceMap.has(audioEl),
   *   переиспользуя существующий контекст и узлы без InvalidStateError;
   * - Эквалайзер «Поп» (100 Гц +3.5 дБ, 500 Гц -1.5 дБ, 6 кГц +3.5 дБ)
   *   -> DynamicsCompressorNode -> makeupGain (1.25) -> gainNode -> destination.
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
      compressor.ratio = 6;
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
   * Применяет громкость с учётом состояния isMuted, 4-секундного fade-out и мобильного потолка 0.82.
   * Пока isMuted === true, звук полностью выключен независимо от положения ползунка volume.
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

      if (audioCtxRef.current.state === "suspended") {
        audioCtxRef.current.resume().catch(() => {});
      }
    } catch (err) {
      console.warn("Web Audio API недоступен, используем нативный <audio>:", err);
    }
  }, []);

  /**
   * Применяет громкость с учётом состояния isMuted, 4-секундного fade-out и мобильного потолка 0.82.
   * Пока isMuted === true, звук полностью выключен независимо от положения ползунка volume.
   */
  const applyVolumeWithFade = useCallback(() => {
    const activeAudio = getActiveAudio();
    const baseVolume = Math.max(0, Math.min(1, volumeRef.current));
    const effectivelyMuted = Boolean(isMutedRef.current) || baseVolume === 0;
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

  /**
   * Изменяет целевой уровень volume (0..1), НЕ снимая при этом режим Mute.
   */
  const setVolume = useCallback((nextVolume) => {
    const clamped = Number.isFinite(nextVolume)
      ? Math.max(0, Math.min(1, nextVolume))
      : 0.8;
    volumeRef.current = clamped;
    setVolumeState(clamped);
  }, []);

  /**
   * Переключает только isMuted, сохраняя текущую позицию ползунка volume нетронутой.
   */
  const handleToggleMute = useCallback(() => {
    const nextMuted = !isMutedRef.current;
    isMutedRef.current = nextMuted;
    setIsMutedState(nextMuted);

    // Если звук был на 0 при попытке включить его, поднимаем до комфортных 70%
    if (!nextMuted && volumeRef.current === 0) {
      volumeRef.current = 0.7;
      setVolumeState(0.7);
    }
  }, []);

  /**
   * Подбирает источник аудио для трека без фоновых всплывающих окон OAuth:
   * 1) Оперативный blobUrlCache;
   * 2) IndexedDB (офлайн-кэш);
   * 3) Прямые/резервные ссылки Google Drive (через <audio>) или track.audio_url.
   */
  const resolveInitialPlaybackPlan = useCallback(
    async (track) => {
      const trackKey = String(track.id);

      const memBlobUrl = blobUrlCacheRef.current.get(trackKey);
      if (memBlobUrl) {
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

      if (directUrls.length > 0) {
        return {
          url: directUrls[0],
          directFallbackUrls: directUrls,
          useFallbackEl: Boolean(track.drive_audio_id),
        };
      }

      throw new Error("У трека отсутствует источник аудио.");
    },
    [setCachedBlobUrl]
  );

  /**
   * Поочерёдно пробует резервные прямые ссылки Google Drive через <audio src={...}>,
   * а затем (при наличии токена) официальный Google Drive API `alt=media`.
   */
  const tryNextFallbackSource = useCallback(
    async (failedUrl = null) => {
      const queue = fallbackCandidateQueueRef.current;
      if (!queue.track || queue.requestId !== playRequestIdRef.current) return;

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

      // 1. Перебираем оставшиеся прямые резервные ссылки без вывода промежуточных ошибок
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
            if (queue.requestId !== playRequestIdRef.current) return;
            setIsPlaying(true);
            isTrackLoadingRef.current = false;
            if (onStatusMessage) onStatusMessage("");
          } catch (err) {
            if (
              queue.requestId !== playRequestIdRef.current ||
              err?.name === "AbortError"
            ) {
              return;
            }
            tryNextFallbackSource(nextUrl);
          }
        }
        return;
      }

      // 2. Все прямые ссылки исчерпаны: если токен уже есть — загружаем через официальный Google Drive API v3
      if (!queue.triedOAuth && queue.track.drive_audio_id) {
        queue.triedOAuth = true;
        const existingToken = accessTokenRef.current;

        if (existingToken) {
          try {
            const { blob } = await fetchAuthorizedDriveAudioBlob(
              queue.track.drive_audio_id,
              existingToken
            );
            const blobUrl = URL.createObjectURL(blob);
            if (queue.requestId !== playRequestIdRef.current) {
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
              if (queue.requestId !== playRequestIdRef.current) return;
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

      // 3. Все доступные источники исчерпаны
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

  /**
   * Полный сброс обоих <audio> и состояния движка (при выходе или удалении активного трека).
   */
  const resetAudioState = useCallback(() => {
    playRequestIdRef.current += 1;
    isTrackLoadingRef.current = false;
    playPromiseRef.current = null;
    fallbackCandidateQueueRef.current = {
      track: null,
      urls: [],
      nextIndex: 0,
      triedOAuth: false,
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

  /**
   * Точно сдвигает позицию текущего открытого трека (при синхронизации с другого устройства).
   */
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
      setCurrentTime(clamped);
      return true;
    },
    [getActiveAudio]
  );

  /**
   * Загружает новый трек на паузе на точную секунду (с полным сбросом обоих <audio>).
   */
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
      setCurrentTime(safeTarget);
      setDuration(0);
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
          triedOAuth: false,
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
            setCurrentTime(clamped);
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
    [resolveInitialPlaybackPlan, revokeIfNotCached, applyVolumeWithFade]
  );

  /**
   * Запуск выбранного трека с поддержкой IndexedDB, прямых ссылок Google Drive и Smart Shuffle.
   */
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
      setCurrentTime(safeStart);
      setDuration(0);
      if (onStatusMessage) onStatusMessage("");

      if (onSyncPush) {
        onSyncPush({
          trackId: track.id,
          positionSec: safeStart,
          playing: true,
        });
      }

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
          triedOAuth: false,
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
        if (
          q.track &&
          q.requestId === requestId &&
          (q.nextIndex < q.urls.length || (!q.triedOAuth && q.track.drive_audio_id))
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
        if (playPromise !== undefined) await playPromise;

        setIsPlaying(true);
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
        if (
          q.track &&
          (q.nextIndex < q.urls.length || (!q.triedOAuth && q.track.drive_audio_id))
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
    tryNextFallbackSource,
    onSyncPush,
    onStatusMessage,
  ]);

  /**
   * Переход к следующему треку: по кругу по всему текущему списку (с учётом Smart Shuffle 70%).
   */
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

  /**
   * Завершение текущего трека:
   * - если кнопка повтора горит жёлтым (repeatMode === "one") — зацикливает текущий трек;
   * - иначе (repeatMode === "all") — переходит к следующему треку по кругу.
   */
  const handleTrackEnded = useCallback(() => {
    if (repeatModeRef.current === "one" && currentTrack) {
      const audio = getActiveAudio();
      if (
        audio &&
        String(loadedTrackIdRef.current) === String(currentTrack.id) &&
        !isEmptyOrPageSrc(audio)
      ) {
        audio.currentTime = 0;
        setCurrentTime(0);
        applyVolumeWithFade();
        const p = audio.play();
        if (p !== undefined) {
          p.catch(() => playTrack(currentTrack, { recordHistory: false }));
        }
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
    onSyncPush,
    handleNext,
  ]);

  const handlePrev = useCallback(() => {
    const audio = getActiveAudio();
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      setCurrentTime(0);
      applyVolumeWithFade();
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
    onSyncPush,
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
        if (onSyncPush) {
          onSyncPush({
            trackId: currentTrackIdRef.current,
            positionSec: safeTime,
            playing: isPlayingRef.current,
          });
        }
      }, 350);
    },
    [getActiveAudio, applyVolumeWithFade, onSyncPush]
  );

  const handleSeekCommit = useCallback(
    (time) => {
      if (seekSyncDebounceRef.current) {
        clearTimeout(seekSyncDebounceRef.current);
        seekSyncDebounceRef.current = null;
      }
      const safeTime = Math.max(0, Number(time) || 0);
      if (onSyncPush) {
        onSyncPush({
          trackId: currentTrackIdRef.current,
          positionSec: safeTime,
          playing: isPlayingRef.current,
        });
      }
    },
    [onSyncPush]
  );

  // Строго 2 состояния повтора: 'all' (список по кругу, кнопка потухшая) <-> 'one' (один трек, кнопка жёлтая)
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
        handleSeek(details.seekTime);
        handleSeekCommit(details.seekTime);
      }
    });
    setHandler("seekbackward", (details) => {
      const cur = getActiveAudio()?.currentTime || 0;
      const nextPos = Math.max(0, cur - (details.seekOffset || 10));
      handleSeek(nextPos);
      handleSeekCommit(nextPos);
    });
    setHandler("seekforward", (details) => {
      const audio = getActiveAudio();
      const cur = audio?.currentTime || 0;
      const dur = audio?.duration || cur;
      const nextPos = Math.min(dur, cur + (details.seekOffset || 10));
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

  // Слушатели событий для обоих тегов <audio>
  useEffect(() => {
    const primary = primaryAudioRef.current;
    const fallback = fallbackAudioRef.current;
    if (!primary || !fallback) return;

    const attach = (audio, isFallbackEl) => {
      const isCurrentActive = () =>
        useFallbackAudioRef.current === isFallbackEl;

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
        handleTrackEnded();
      };
      const onPlay = () => {
        if (!isCurrentActive()) return;
        setIsPlaying(true);
        if (onStatusMessage) onStatusMessage("");
      };
      const onPause = () => {
        if (!isCurrentActive()) return;
        setIsPlaying(false);
      };
      const onError = () => {
        if (isEmptyOrPageSrc(audio)) return;
        if (!isCurrentActive() || !currentSourceUrlRef.current) return;
        tryNextFallbackSource(audio.getAttribute("src"));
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