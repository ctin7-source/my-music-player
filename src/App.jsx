// ... existing code ...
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
} from "lucide-react";
import { supabase } from "./lib/supabase";
import { cleanTrackMetadata } from "./lib/lyrics";
// ... existing code ...
const VOLUME_STORAGE_KEY = "player_volume";
const DEFAULT_RESTORE_VOLUME = 0.7;
const PLAYBACK_SYNC_INTERVAL_MS = 3000;
const SEEK_SYNC_DEBOUNCE_MS = 250;
const DEVICE_ID_STORAGE_KEY = "music_player_device_id";
const SYNC_ENABLED_STORAGE_KEY = "player_sync_enabled";

// Ключи локального кэша метаданных, чтобы список треков открывался и без интернета
// ... existing code ...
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
// ... existing code ...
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

function seekAudioSafely(audio, targetTime) {
// ... existing code ...
  // Мобильная навигация: шторка меню, выпадающий список друзей и меню синхронизации
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileFriendsOpen, setIsMobileFriendsOpen] = useState(false);
  const [isMobileSyncMenuOpen, setIsMobileSyncMenuOpen] = useState(false);

  // Управление межплатформенной синхронизацией (сохраняется в localStorage: player_sync_enabled)
  const [syncEnabled, setSyncEnabled] = useState(() => getInitialSyncEnabled());
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  // Данные плеера (при наличии сохранённой сессии сразу подхватываем кэш метаданных для офлайна)
// ... existing code ...
  // Ссылки для синхронизации воспроизведения между устройствами (Supabase Realtime + опрос)
  const rawTracksRef = useRef(rawTracks);
  const currentTrackIdRef = useRef(currentTrackId);
  const isPlayingRef = useRef(isPlaying);
  const ownerEmailRef = useRef(ownerEmail);
  const syncEnabledRef = useRef(syncEnabled);
  const isApplyingRemoteSyncRef = useRef(false);
// ... existing code ...
  useEffect(() => {
    ownerEmailRef.current = ownerEmail;
  }, [ownerEmail]);

  useEffect(() => {
    syncEnabledRef.current = syncEnabled;
    try {
      localStorage.setItem(SYNC_ENABLED_STORAGE_KEY, String(syncEnabled));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [syncEnabled]);

  useEffect(() => {
// ... existing code ...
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

  // Загрузка списка треков, друзей и лайков из Supabase
// ... existing code ...
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setIsMobileMenuOpen(false);
    setIsMobileFriendsOpen(false);
    setIsMobileSyncMenuOpen(false);

    [primaryAudioRef.current, fallbackAudioRef.current].forEach((el) => {
// ... existing code ...
  // Сброс буфера перемешивания и стека истории при смене вкладки / раздела
  const handleSelectView = useCallback((view) => {
    shuffleHistoryRef.current = [];
    playHistoryRef.current = [];
    setActiveView(view);
    setIsMobileFriendsOpen(false);
    setIsMobileMenuOpen(false);
    setIsMobileSyncMenuOpen(false);
  }, []);
// ... existing code ...
  /**
   * Применение удалённого состояния воспроизведения (с другого устройства или при первом входе):
   * подгружает трек (сначала из IndexedDB, иначе с Google Диска) и ставит на паузу
   * на точной секунде position_sec — в том числе, если этот же track_id уже открыт на экране.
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

        // Если на этом устройстве уже открыт тот же самый track_id — точно обновляем currentTime до position_sec
        if (String(currentTrackIdRef.current) === targetTrackId) {
          if (currentSourceUrlRef.current && audioRef.current) {
            audioRef.current.pause();
            seekAudioSafely(audioRef.current, targetPos);
            setCurrentTime(targetPos);
            setIsPlaying(false);
            pendingSeekSecRef.current = null;
            applyVolumeWithFade({ immediate: true });
            return;
          }

          // Если трек открыт, но поток ещё не подгружен — всё равно обновляем секунду на экране и в отложенной позиции
          setCurrentTime(targetPos);
          setIsPlaying(false);
          pendingSeekSecRef.current = {
            trackId: targetTrackId,
            positionSec: targetPos,
          };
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
      // Если трек сейчас играет на этом устройстве — отправляем текущую секунду в Supabase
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

      // Иначе принудительно забираем последнюю позицию из Supabase и применяем её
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
        if (!active || !syncEnabledRef.current || !data || !data.track_id) return;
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
  // и немедленное подтягивание позиции при возврате на вкладку (как в YouTube)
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

        if (!active || !syncEnabledRef.current || !data || !data.track_id) return;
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
          : 0;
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

    // Запасной опрос раз в 3 секунды, когда музыка на текущем устройстве стоит на паузе
    const pollTimer = !isPlaying
      ? setInterval(pullRemoteState, PLAYBACK_SYNC_INTERVAL_MS)
      : null;

    return () => {
      active = false;
      if (pollTimer) clearInterval(pollTimer);
      document.removeEventListener("visibilitychange", onVisibilityChange);
      window.removeEventListener("pagehide", onPageHide);
    };
  }, [authStatus, syncEnabled, ownerEmail, isPlaying, pushPlaybackStateKeepalive]);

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
   * Кнопка скачивания/удаления трека в постоянное хранилище IndexedDB (стиль Яндекс Музыки).
// ... existing code ...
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

  // Явные команды Play и Pause для системного Media Session API (шторка и экран блокировки)
  const handleMediaSessionPlay = useCallback(async () => {
    const audio = audioRef.current || primaryAudioRef.current;
    if (!currentTrack) return;
    if (!audio || audio.paused || !currentSourceUrlRef.current) {
      await handleTogglePlay();
    }
  }, [currentTrack, handleTogglePlay]);

  const handleMediaSessionPause = useCallback(async () => {
    const audio = audioRef.current || primaryAudioRef.current;
    if (!audio || !currentTrack || audio.paused) return;
    await handleTogglePlay();
  }, [currentTrack, handleTogglePlay]);

  // Следующий трек (с умным Shuffle и 70%-ным буфером истории)
// ... existing code ...
  const handleSeek = useCallback(
    (time) => {
      const audio = audioRef.current;
      if (!audio || isTrackLoadingRef.current) return;

      const safeTime = Number.isFinite(time) && time >= 0 ? time : 0;
      audio.currentTime = safeTime;
      setCurrentTime(safeTime);
      applyVolumeWithFade();

      // Обновляем позицию в системной шторке Media Session сразу при перемотке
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

  const handleToggleLike = async (track) => {
// ... existing code ...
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

      // Если обложки нет — подставляем заглушку icon-512.png (работает и на Vercel, и на GitHub Pages)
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
// ... existing code ...
  return (
    <div className="fixed inset-0 flex flex-col bg-[#121212] text-[#F5F5F5] overflow-hidden">
      {/* Основной <audio> для Web Audio API (эквалайзер «Поп» + компрессор) */}
      <audio
        ref={primaryAudioRef}
        crossOrigin="anonymous"
        preload="auto"
        playsInline
      />
      {/* Резервный <audio> без crossOrigin и Web Audio API для CORS-fallback */}
      <audio ref={fallbackAudioRef} preload="auto" playsInline />

      {/* Мобильная верхняя навигация (< 768px): Меню, Друзья, Синхронизация ⇄, Войти/Выйти + вкладки */}
      <div className="flex flex-col md:hidden shrink-0 bg-[#181818] border-b border-[#2A2A2A]">
        {/* Строка 1: ☰ Меню | 👥 Друзья | ⇄ | Войти / Выйти */}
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
              className={`flex items-center justify-center p-1.5 border transition-colors ${
                isMobileSyncMenuOpen
                  ? "bg-[#242424] border-[#FFCC00]"
                  : "bg-[#121212] border-[#2A2A2A] hover:bg-[#242424]"
              } ${syncEnabled ? "text-[#FFCC00]" : "text-[#8A8A8A]"}`}
            >
              <ArrowLeftRight size={15} strokeWidth={1.75} />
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
// ... existing code ...
        {/* Строка 2: Быстрые вкладки «Мои треки» и «Любимое» */}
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
          isMobileOpen={isMobileMenuOpen}
          onCloseMobile={() => setIsMobileMenuOpen(false)}
        />

        <TrackList
// ... existing code ...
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

      {/* Полноэкранный режим текста песни (Шаг 4: караоке + умная очистка lrclib) */}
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
    </div>
  );
}