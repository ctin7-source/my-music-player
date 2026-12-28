import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "../lib/supabase";

const SYNC_PLAYING_INTERVAL_MS = 3000;
const SYNC_POLL_PAUSED_INTERVAL_MS = 5000;
const SYNC_ENABLED_STORAGE_KEY = "player_sync_enabled";
const DEVICE_ID_SESSION_KEY = "player_device_id";
const SIMPLE_VIEW_TYPES = new Set([
  "my",
  "liked",
  "yandex_wave",
  "yandex_likes",
  "deleted",
]);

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
 * Сериализует объект activeView в компактную JSON-строку для колонки active_view в playback_state.
 */
function serializeActiveView(view) {
  if (!view || typeof view !== "object" || !view.type) return null;
  if (SIMPLE_VIEW_TYPES.has(view.type)) {
    return JSON.stringify({ type: view.type });
  }
  if (view.type === "friend" && typeof view.email === "string" && view.email.trim()) {
    return JSON.stringify({
      type: "friend",
      email: view.email.trim().toLowerCase(),
      name: (view.name || "").trim() || view.email.trim().toLowerCase(),
    });
  }
  return null;
}

/**
 * Восстанавливает объект activeView из значения колонки active_view (поддерживает TEXT и JSONB).
 */
function parseActiveView(raw) {
  if (!raw) return null;
  let candidate = raw;

  if (typeof candidate === "string") {
    const trimmed = candidate.trim();
    if (!trimmed) return null;
    if (SIMPLE_VIEW_TYPES.has(trimmed)) {
      return { type: trimmed };
    }
    try {
      candidate = JSON.parse(trimmed);
      if (typeof candidate === "string") {
        candidate = JSON.parse(candidate);
      }
    } catch {
      return null;
    }
  }

  if (!candidate || typeof candidate !== "object") return null;
  if (SIMPLE_VIEW_TYPES.has(candidate.type)) {
    return { type: candidate.type };
  }
  if (
    candidate.type === "friend" &&
    typeof candidate.email === "string" &&
    candidate.email.trim()
  ) {
    const email = candidate.email.trim().toLowerCase();
    return {
      type: "friend",
      email,
      name: (candidate.name || "").trim() || email,
    };
  }
  return null;
}

function isMissingActiveViewColumnError(error) {
  if (!error) return false;
  const msg = String(error.message || "").toLowerCase();
  const code = String(error.code || "");
  return (
    msg.includes("active_view") ||
    code === "PGRST204" ||
    code === "42703"
  );
}

/**
 * Хук синхронизации позиции воспроизведения и активной вкладки между устройствами (точность YouTube):
 * - Supabase Realtime + резервный опрос каждые 5 сек на паузе;
 * - мгновенный upsert при паузе, перемотке, смене вкладки, visibilitychange / pagehide и каждые 3 сек при игре;
 * - синхронизация activeView (категории и подвкладки) между ПК и телефоном;
 * - переключатель «⇄ Синхронизация» с сохранением в localStorage (player_sync_enabled).
 */
export function usePlaybackSync({
  authStatus,
  ownerEmail,
  rawTracks,
  activeView,
  onApplyRemoteActiveView,
  currentTrackId,
  isPlaying,
  loadedTrackIdRef,
  currentSourceUrlRef,
  getActiveAudio,
  loadRemoteTrackPaused,
  applyRemotePositionToCurrent,
}) {
  const deviceIdRef = useRef(getOrCreateDeviceId());
  const [syncEnabled, setSyncEnabled] = useState(() => readSavedSyncEnabled());
  const [isSyncingNow, setIsSyncingNow] = useState(false);

  const syncEnabledRef = useRef(syncEnabled);
  const ownerEmailRef = useRef(ownerEmail);
  const rawTracksRef = useRef(rawTracks);
  const activeViewRef = useRef(activeView);
  const currentTrackIdRef = useRef(currentTrackId);
  const isPlayingRef = useRef(isPlaying);

  // Автоматическая защита: если колонка active_view ещё не добавлена в БД, синхронизация трека продолжит работать
  const supportsActiveViewColumnRef = useRef(true);
  const lastRemoteAppliedKeyRef = useRef("");
  const initialSyncDoneRef = useRef(false);

  useEffect(() => {
    syncEnabledRef.current = syncEnabled;
    try {
      localStorage.setItem(SYNC_ENABLED_STORAGE_KEY, String(syncEnabled));
    } catch {
      // Игнорируем ошибку записи localStorage
    }
  }, [syncEnabled]);

  useEffect(() => {
    ownerEmailRef.current = ownerEmail;
  }, [ownerEmail]);

  useEffect(() => {
    rawTracksRef.current = rawTracks;
  }, [rawTracks]);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  useEffect(() => {
    currentTrackIdRef.current = currentTrackId;
  }, [currentTrackId]);

  useEffect(() => {
    isPlayingRef.current = isPlaying;
  }, [isPlaying]);

  /**
   * Отправляет текущую позицию, статус воспроизведения и открытую вкладку activeView в playback_state.
   */
  const pushPlaybackState = useCallback(
    async ({
      trackId,
      positionSec,
      playing,
      activeView: explicitActiveView,
      useKeepalive = false,
    } = {}) => {
      if (!syncEnabledRef.current) return;
      const email = ownerEmailRef.current;
      if (!email) return;

      const resolvedTrackId =
        trackId !== undefined ? trackId : currentTrackIdRef.current;
      const resolvedView =
        explicitActiveView !== undefined
          ? explicitActiveView
          : activeViewRef.current;
      const serializedView = serializeActiveView(resolvedView);

      // Если трек ещё не выбран, но переключилась вкладка — обновляем только active_view (не затирая track_id)
      if (!resolvedTrackId) {
        if (!serializedView || !supportsActiveViewColumnRef.current) return;
        try {
          const { error } = await supabase
            .from("playback_state")
            .update({
              active_view: serializedView,
              device_id: deviceIdRef.current,
              updated_at: new Date().toISOString(),
            })
            .eq("owner_email", email);

          if (error && isMissingActiveViewColumnError(error)) {
            supportsActiveViewColumnRef.current = false;
          }
        } catch {
          // Игнорируем сетевую ошибку при фоновом обновлении вкладки
        }
        return;
      }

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

      const basePayload = {
        owner_email: email,
        track_id: String(resolvedTrackId),
        position_sec: safePos,
        is_playing: safePlaying,
        device_id: deviceIdRef.current,
        updated_at: new Date().toISOString(),
      };

      const payload =
        supportsActiveViewColumnRef.current && serializedView
          ? { ...basePayload, active_view: serializedView }
          : basePayload;

      // При сворачивании/закрытии вкладки используем fetch с keepalive: true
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
          // Фоллбэк на клиент Supabase
        }
      }

      try {
        const { error } = await supabase
          .from("playback_state")
          .upsert(payload, { onConflict: "owner_email" });

        if (error) {
          // Если в таблице ещё нет колонки active_view — повторяем запись без неё, чтобы не терять синхронизацию позиции
          if (
            supportsActiveViewColumnRef.current &&
            isMissingActiveViewColumnError(error)
          ) {
            supportsActiveViewColumnRef.current = false;
            await supabase
              .from("playback_state")
              .upsert(basePayload, { onConflict: "owner_email" });
            return;
          }
          console.error("Ошибка записи playback_state в Supabase:", error);
        }
      } catch (err) {
        console.error("Исключение при записи playback_state:", err);
      }
    },
    [getActiveAudio]
  );

  /**
   * Применяет состояние playback_state с другого устройства:
   * - подтягивает открытую категорию/подвкладку activeView;
   * - обновляет currentTime до точной секунды, даже если тот же track_id уже открыт;
   * - при смене track_id сбрасывает оба <audio> и подгружает новый трек на паузе.
   */
  const applyRemotePlaybackState = useCallback(
    (row, { force = false } = {}) => {
      if (!syncEnabledRef.current || !row) return;
      if (!force && row.device_id === deviceIdRef.current) return;
      if (!force && isPlayingRef.current) return;

      const remoteTrackId = row.track_id ? String(row.track_id) : "";
      const remotePos = Number(row.position_sec) || 0;
      const remoteView = parseActiveView(row.active_view);
      const serializedRemoteView = serializeActiveView(remoteView) || "";

      if (!remoteTrackId && !remoteView) return;

      const remoteKey = `${remoteTrackId}:${Math.round(remotePos * 2)}:${serializedRemoteView}:${row.updated_at || ""}`;
      if (!force && remoteKey === lastRemoteAppliedKeyRef.current) return;

      lastRemoteAppliedKeyRef.current = remoteKey;

      // Синхронизируем открытую категорию и подвкладку
      if (remoteView && onApplyRemoteActiveView) {
        onApplyRemoteActiveView(remoteView);
      }

      if (!remoteTrackId) return;

      const targetTrack = rawTracksRef.current.find(
        (t) => String(t.id) === remoteTrackId
      );
      if (!targetTrack) return;

      if (
        String(currentTrackIdRef.current) === remoteTrackId &&
        String(loadedTrackIdRef.current) === remoteTrackId &&
        currentSourceUrlRef.current
      ) {
        applyRemotePositionToCurrent(remotePos);
        return;
      }

      loadRemoteTrackPaused(targetTrack, remotePos);
    },
    [
      onApplyRemoteActiveView,
      loadedTrackIdRef,
      currentSourceUrlRef,
      applyRemotePositionToCurrent,
      loadRemoteTrackPaused,
    ]
  );

  const pullRemotePlaybackState = useCallback(
    async ({ force = false } = {}) => {
      if (!syncEnabledRef.current) return;
      const email = ownerEmailRef.current;
      if (!email) return;

      try {
        const { data, error } = await supabase
          .from("playback_state")
          .select("*")
          .eq("owner_email", email)
          .maybeSingle();

        if (!error && data) {
          applyRemotePlaybackState(data, { force });
        }
      } catch (err) {
        console.warn("Исключение при чтении playback_state:", err);
      }
    },
    [applyRemotePlaybackState]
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
          activeView: activeViewRef.current,
        });
      } else {
        await pullRemotePlaybackState({ force: true });
      }
    } finally {
      setIsSyncingNow(false);
    }
  }, [isSyncingNow, pushPlaybackState, pullRemotePlaybackState]);

  const resetSyncState = useCallback(() => {
    initialSyncDoneRef.current = false;
    lastRemoteAppliedKeyRef.current = "";
  }, []);

  // Первичное чтение позиции и активной вкладки при открытии плеера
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
  }, [
    authStatus,
    syncEnabled,
    ownerEmail,
    rawTracks.length,
    pullRemotePlaybackState,
  ]);

  // Подписка Supabase Realtime на playback_state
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

  // Отправка позиции и вкладки каждые 3 сек при игре и фоновый опрос каждые 5 сек на паузе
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

  // Мгновенная отправка при сворачивании/закрытии вкладки и чтение при возврате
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

  return {
    syncEnabled,
    isSyncingNow,
    pushPlaybackState,
    pullRemotePlaybackState,
    handleToggleSyncEnabled,
    handleSyncNow,
    resetSyncState,
  };
}

export default usePlaybackSync;