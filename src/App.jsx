import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
  getAudioObjectUrl,
  getCachedAudioIds,
  getCoverObjectUrl,
} from "./lib/mediaCache";
import AuthScreen from "./components/AuthScreen";
import Sidebar from "./components/Sidebar";
import TrackList from "./components/TrackList";
import VolumeBar from "./components/VolumeBar";
import PlayerBar from "./components/PlayerBar";
import LyricsView from "./components/LyricsView";

const FADE_OUT_SECONDS = 4;
const AUTH_CHECK_TIMEOUT_MS = 3000;

const IS_MOBILE_UA =
  typeof navigator !== "undefined" &&
  /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);

function isMobileViewport() {
  return typeof window !== "undefined" && window.innerWidth < 768;
}

function normalizeEmail(email) {
  return (email || "").trim().toLowerCase();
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

export default function App() {
  const initialSession = useMemo(() => getSavedSession(), []);

  // Если user_email уже сохранён в localStorage — сразу открываем интерфейс без экрана ожидания
  const [authStatus, setAuthStatus] = useState(() => {
    if (initialSession.userEmail) return "allowed";
    if (initialSession.isTokenValid) return "checking";
    return "unauthenticated";
  });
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
  const [allowedUsers, setAllowedUsers] = useState([]);
  const [needsDriveReauth, setNeedsDriveReauth] = useState(false);
  const [isReauthingDrive, setIsReauthingDrive] = useState(false);

  // Данные плеера
  const [rawTracks, setRawTracks] = useState([]);
  const [likedIds, setLikedIds] = useState(new Set());
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  const [activeView, setActiveView] = useState({ type: "my" });
  const [currentTrackId, setCurrentTrackId] = useState(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);

  // На мобильном экране (< 768px) всегда стартуем со 100% громкостью, игнорируя 0 из localStorage
  const [volume, setVolume] = useState(() => {
    if (isMobileViewport()) return 1;
    const saved = Number(localStorage.getItem("player_volume"));
    return Number.isFinite(saved) && saved >= 0 && saved <= 1 ? saved : 0.8;
  });

  const [shuffle, setShuffle] = useState(false);
  const [repeatMode, setRepeatMode] = useState("all");
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [cachedIds, setCachedIds] = useState(new Set());
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  // Аудио и Web Audio API ссылки
  const audioRef = useRef(null);
  const audioCtxRef = useRef(null);
  const gainNodeRef = useRef(null);
  const sourceNodeRef = useRef(null);
  const objectUrlRef = useRef(null);
  const volumeRef = useRef(volume);
  const playRequestIdRef = useRef(0);
  const playPromiseRef = useRef(null);
  const isTrackLoadingRef = useRef(false);

  useEffect(() => {
    volumeRef.current = volume;
    if (!isMobileViewport()) {
      localStorage.setItem("player_volume", String(volume));
    }
  }, [volume]);

  // При монтировании плеера на мобильной ширине принудительно выставляем audio.muted = false и audio.volume = 1
  useEffect(() => {
    if (authStatus !== "allowed") return;
    const audio = audioRef.current;
    if (isMobileViewport()) {
      volumeRef.current = 1;
      setVolume(1);
      if (audio) {
        audio.muted = false;
        audio.volume = 1;
      }
    } else if (audio) {
      audio.muted = volumeRef.current === 0;
      audio.volume = volumeRef.current;
    }
  }, [authStatus]);

  // Загрузка библиотеки треков и лайков из Supabase
  const loadLibrary = useCallback(async (userEmail) => {
    const email = normalizeEmail(userEmail);
    if (!email) return;

    setIsLoading(true);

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
        setIsLoading(false);
        return;
      }

      const loadedTracks = tracksRes.data || [];
      setRawTracks(loadedTracks);

      if (!likesRes.error && Array.isArray(likesRes.data)) {
        setUseUserLikesTable(true);
        setLikedIds(new Set(likesRes.data.map((row) => row.track_id)));
      } else {
        setUseUserLikesTable(false);
        setLikedIds(
          new Set(loadedTracks.filter((t) => t.is_liked).map((t) => t.id))
        );
      }

      const cached = await getCachedAudioIds(
        loadedTracks.map((t) => t.drive_audio_id)
      );
      setCachedIds(cached);
    } catch (err) {
      setStatusMessage("Ошибка сети при обновлении списка: " + err.message);
    } finally {
      setIsLoading(false);
    }
  }, []);

  // Проверка email в allowed_users с жёстким таймаутом 3 секунды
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

  // Полная проверка нового входа через токен Google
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

    if (session.userEmail) {
      loadLibrary(session.userEmail);

      checkAllowedUser(session.userEmail)
        .then(({ list, matched }) => {
          if (!active) return;
          if (!matched) {
            setAuthStatus("denied");
            return;
          }
          const resolvedName = getUserDisplayName(matched);
          setAllowedUsers(list);
          setSavedUserName(resolvedName);
          saveUserSession({ email: session.userEmail, name: resolvedName });
        })
        .catch(() => {
          // При офлайне или таймауте > 3 сек оставляем пользователя в плеере (кэш работает)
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
    }

    if (session.isTokenValid && session.accessToken) {
      verifySessionWithToken(session.accessToken);
    } else {
      setAuthStatus("unauthenticated");
    }

    return () => {
      active = false;
    };
  }, [checkAllowedUser, loadLibrary, verifySessionWithToken]);

  // Заблаговременное тихое обновление токена за 2 минуты до истечения (раз в час)
  useEffect(() => {
    if (authStatus !== "allowed" || !currentUserEmail) return;
    const session = getSavedSession();
    if (!session.isTokenValid || !session.expiresAt) return;

    const refreshDelay = Math.max(
      10_000,
      session.expiresAt - Date.now() - 120_000
    );

    const timer = setTimeout(() => {
      refreshTokenSilently(currentUserEmail)
        .then((newToken) => {
          setAccessToken(newToken);
          setNeedsDriveReauth(false);
        })
        .catch(() => {
          setNeedsDriveReauth(true);
        });
    }, refreshDelay);

    return () => clearTimeout(timer);
  }, [authStatus, accessToken, currentUserEmail]);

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

  // Ручное обновление токена по кнопке в плашке (без сброса интерфейса)
  const handleReauthDrive = async () => {
    setIsReauthingDrive(true);
    setStatusMessage("");
    try {
      let token;
      try {
        token = await requestGoogleToken({
          prompt: "",
          hint: currentUserEmail || "",
          timeoutMs: 15_000,
        });
      } catch {
        token = await requestGoogleToken({
          prompt: "select_account",
          hint: currentUserEmail || "",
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

    if (audioRef.current) {
      audioRef.current.removeAttribute("src");
      audioRef.current.load();
    }
    if (objectUrlRef.current) {
      URL.revokeObjectURL(objectUrlRef.current);
      objectUrlRef.current = null;
    }

    logoutGoogle(accessToken);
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
      (u) => normalizeEmail(u.email) === currentUserEmail
    );
    if (me) return getUserDisplayName(me);
    return savedUserName;
  }, [allowedUsers, currentUserEmail, savedUserName]);

  const myTracks = useMemo(() => {
    if (!currentUserEmail) return [];
    return tracks.filter(
      (t) => normalizeEmail(t.owner_email) === currentUserEmail
    );
  }, [tracks, currentUserEmail]);

  const likedTracks = useMemo(
    () => tracks.filter((t) => t.is_liked),
    [tracks]
  );

  const friends = useMemo(() => {
    return allowedUsers
      .filter((u) => {
        const em = normalizeEmail(u.email);
        return em && em !== currentUserEmail;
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
  }, [allowedUsers, currentUserEmail, tracks]);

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
        "В «Моих треках» пока нет музыки. Загрузи треки через Telegram-бота или привяжи owner_email в Supabase.",
    };
  }, [activeView]);

  // Web Audio API используется только на ПК для плавного fade-out.
  // На Android/мобильном экране играем напрямую через нативный <audio>.
  const ensureDesktopAudioGraph = useCallback(() => {
    if (IS_MOBILE_UA || isMobileViewport()) return;
    const audio = audioRef.current;
    if (!audio) return;

    if (!audioCtxRef.current) {
      const AudioContextClass =
        window.AudioContext || window.webkitAudioContext;
      if (!AudioContextClass) return;
      const ctx = new AudioContextClass();
      const source = ctx.createMediaElementSource(audio);
      const gainNode = ctx.createGain();
      gainNode.gain.value = 1;

      source.connect(gainNode);
      gainNode.connect(ctx.destination);

      audioCtxRef.current = ctx;
      sourceNodeRef.current = source;
      gainNodeRef.current = gainNode;
    }

    if (audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume().catch(() => {});
    }
  }, []);

  // Плавное затухание за 4 секунды до конца и синхронизация громкости с <audio>
  const applyGainWithFade = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const dur = audio.duration;
    const cur = audio.currentTime;
    let fadeFactor = 1;

    if (Number.isFinite(dur) && dur > FADE_OUT_SECONDS * 2) {
      const remaining = dur - cur;
      if (remaining <= FADE_OUT_SECONDS) {
        fadeFactor = Math.max(0, remaining / FADE_OUT_SECONDS);
      }
    }

    const baseVolume = volumeRef.current;
    audio.muted = baseVolume === 0;

    if (
      IS_MOBILE_UA ||
      isMobileViewport() ||
      !gainNodeRef.current ||
      !audioCtxRef.current
    ) {
      audio.volume = Math.max(0, Math.min(1, baseVolume * fadeFactor));
      return;
    }

    audio.volume = baseVolume;
    gainNodeRef.current.gain.setTargetAtTime(
      fadeFactor,
      audioCtxRef.current.currentTime,
      0.04
    );
  }, []);

  useEffect(() => {
    applyGainWithFade();
  }, [volume, applyGainWithFade]);

  // Переключение Mute / Unmute (100% громкость в один тап на телефоне)
  const handleToggleMute = useCallback(() => {
    const audio = audioRef.current;
    const shouldUnmute = isMobileViewport()
      ? volumeRef.current < 1
      : volumeRef.current === 0;
    const nextVolume = shouldUnmute ? 1 : 0;

    volumeRef.current = nextVolume;
    setVolume(nextVolume);

    if (audio) {
      audio.muted = nextVolume === 0;
      audio.volume = nextVolume;
    }
  }, []);

  // Получение аудио с автоматическим тихим обновлением токена при 401
  const loadAudioWithSilentRefresh = useCallback(
    async (fileId) => {
      const session = getSavedSession();
      let token = accessToken || session.accessToken;

      try {
        return await getAudioObjectUrl(fileId, token);
      } catch (err) {
        if (err.message !== "AUTH_REQUIRED" && err.message !== "AUTH_EXPIRED") {
          throw err;
        }

        try {
          const freshToken = await refreshTokenSilently(currentUserEmail);
          setAccessToken(freshToken);
          setNeedsDriveReauth(false);
          return await getAudioObjectUrl(fileId, freshToken);
        } catch {
          setNeedsDriveReauth(true);
          throw new Error(
            "Нужно обновить доступ к Google Диску — нажми кнопку вверху списка."
          );
        }
      }
    },
    [accessToken, currentUserEmail]
  );

  // Запуск конкретного трека без гонки play() / pause()
  const playTrack = useCallback(
    async (track) => {
      if (!track) return;
      const audio = audioRef.current;
      if (!audio) return;

      const requestId = ++playRequestIdRef.current;
      isTrackLoadingRef.current = true;
      setCurrentTrackId(track.id);
      setCurrentTime(0);
      setDuration(0);
      setStatusMessage("");

      // На мобильном экране при каждом запуске трека принудительно выставляем 100% звук
      if (isMobileViewport()) {
        volumeRef.current = 1;
        setVolume(1);
      }

      // 1. Синхронно внутри пользовательского клика вызываем ТОЛЬКО audio.load()
      audio.muted = false;
      audio.volume = isMobileViewport() ? 1 : volumeRef.current;
      ensureDesktopAudioGraph();
      audio.load();

      try {
        const url = await loadAudioWithSilentRefresh(track.drive_audio_id);

        if (requestId !== playRequestIdRef.current) {
          URL.revokeObjectURL(url);
          return;
        }

        if (objectUrlRef.current) {
          URL.revokeObjectURL(objectUrlRef.current);
        }
        objectUrlRef.current = url;

        // 2. Подставляем готовый blobUrl, гарантируем включённый звук и запускаем
        if (isMobileViewport()) {
          volumeRef.current = 1;
          setVolume(1);
        }

        audio.src = url;
        audio.muted = false;
        audio.volume = isMobileViewport() ? 1 : volumeRef.current;

        if (
          !IS_MOBILE_UA &&
          !isMobileViewport() &&
          gainNodeRef.current &&
          audioCtxRef.current
        ) {
          gainNodeRef.current.gain.cancelScheduledValues(
            audioCtxRef.current.currentTime
          );
          gainNodeRef.current.gain.setValueAtTime(
            1,
            audioCtxRef.current.currentTime
          );
        }

        const playPromise = audio.play();
        playPromiseRef.current = playPromise;

        if (playPromise !== undefined) {
          await playPromise;
        }

        if (requestId !== playRequestIdRef.current) return;

        setIsPlaying(true);
        setCachedIds((prev) => new Set(prev).add(track.drive_audio_id));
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
    [ensureDesktopAudioGraph, loadAudioWithSilentRefresh]
  );

  const handleSelectTrack = (track) => {
    if (
      currentTrack?.id === track.id &&
      objectUrlRef.current &&
      !isTrackLoadingRef.current
    ) {
      setIsLyricsOpen(true);
      return;
    }
    playTrack(track);
  };

  const handleTogglePlay = useCallback(async () => {
    const audio = audioRef.current;
    if (!audio || !currentTrack) return;

    if (isTrackLoadingRef.current) return;

    if (!objectUrlRef.current) {
      playTrack(currentTrack);
      return;
    }

    audio.muted = volumeRef.current === 0;
    audio.volume = volumeRef.current;
    ensureDesktopAudioGraph();

    if (audio.paused) {
      try {
        const playPromise = audio.play();
        playPromiseRef.current = playPromise;
        if (playPromise !== undefined) {
          await playPromise;
        }
        setIsPlaying(true);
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
      }
    }
  }, [currentTrack, ensureDesktopAudioGraph, playTrack]);

  const handleNext = useCallback(() => {
    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;

    if (repeatMode === "one" && currentTrack) {
      playTrack(currentTrack);
      return;
    }

    if (shuffle && list.length > 1) {
      let nextIdx;
      const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
      do {
        nextIdx = Math.floor(Math.random() * list.length);
      } while (nextIdx === curIdx);
      playTrack(list[nextIdx]);
      return;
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

  const handlePrev = useCallback(() => {
    const audio = audioRef.current;
    if (audio && audio.currentTime > 3) {
      audio.currentTime = 0;
      applyGainWithFade();
      return;
    }

    const list = visibleTracks.length > 0 ? visibleTracks : tracks;
    if (list.length === 0) return;
    const curIdx = list.findIndex((t) => t.id === currentTrack?.id);
    const prevIdx = curIdx <= 0 ? list.length - 1 : curIdx - 1;
    playTrack(list[prevIdx]);
  }, [visibleTracks, tracks, currentTrack, playTrack, applyGainWithFade]);

  const handleSeek = useCallback(
    (time) => {
      const audio = audioRef.current;
      if (!audio || isTrackLoadingRef.current) return;
      audio.currentTime = time;
      setCurrentTime(time);
      applyGainWithFade();
    },
    [applyGainWithFade]
  );

  // Лайк: добавляет трек (свой или друга) в «Любимое» текущего пользователя
  const handleToggleLike = async (track) => {
    const nextLiked = !likedIds.has(track.id);

    setLikedIds((prev) => {
      const next = new Set(prev);
      if (nextLiked) next.add(track.id);
      else next.delete(track.id);
      return next;
    });

    let error = null;
    if (useUserLikesTable && currentUserEmail) {
      if (nextLiked) {
        const res = await supabase.from("user_likes").upsert(
          { user_email: currentUserEmail, track_id: track.id },
          { onConflict: "user_email,track_id" }
        );
        error = res.error;
      } else {
        const res = await supabase
          .from("user_likes")
          .delete()
          .eq("user_email", currentUserEmail)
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
      loadLibrary(currentUserEmail);
    }
  };

  const handleLyricsLoaded = (trackId, lyrics) => {
    setRawTracks((prev) =>
      prev.map((t) => (t.id === trackId ? { ...t, lyrics } : t))
    );
  };

  const cycleRepeat = () => {
    setRepeatMode((prev) =>
      prev === "off" ? "all" : prev === "all" ? "one" : "off"
    );
  };

  // Media Session API: экран блокировки Android и мультимедийные клавиши Windows 10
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
        // Некоторые действия могут не поддерживаться конкретным браузером
      }
    };

    setHandler("play", () => handleTogglePlay());
    setHandler("pause", () => handleTogglePlay());
    setHandler("previoustrack", () => handlePrev());
    setHandler("nexttrack", () => handleNext());
    setHandler("seekto", (details) => {
      if (details.seekTime !== undefined) handleSeek(details.seekTime);
    });
    setHandler("seekbackward", (details) => {
      const offset = details.seekOffset || 10;
      const cur = audioRef.current?.currentTime || 0;
      handleSeek(Math.max(0, cur - offset));
    });
    setHandler("seekforward", (details) => {
      const offset = details.seekOffset || 10;
      const cur = audioRef.current?.currentTime || 0;
      const dur = audioRef.current?.duration || cur;
      handleSeek(Math.min(dur, cur + offset));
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

  // Синхронизация статуса Play/Pause на экране блокировки Android
  useEffect(() => {
    if (authStatus === "allowed" && "mediaSession" in navigator) {
      navigator.mediaSession.playbackState = isPlaying ? "playing" : "paused";
    }
  }, [authStatus, isPlaying]);

  // Синхронизация полосы прогресса на экране блокировки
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

  // События элемента <audio>
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    const onTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
      applyGainWithFade();
    };
    const onLoadedMetadata = () => {
      setDuration(audio.duration || 0);
    };
    const onEnded = () => {
      if (!isTrackLoadingRef.current) {
        handleNext();
      }
    };
    const onPlay = () => setIsPlaying(true);
    const onPause = () => setIsPlaying(false);

    audio.addEventListener("timeupdate", onTimeUpdate);
    audio.addEventListener("loadedmetadata", onLoadedMetadata);
    audio.addEventListener("ended", onEnded);
    audio.addEventListener("play", onPlay);
    audio.addEventListener("pause", onPause);

    return () => {
      audio.removeEventListener("timeupdate", onTimeUpdate);
      audio.removeEventListener("loadedmetadata", onLoadedMetadata);
      audio.removeEventListener("ended", onEnded);
      audio.removeEventListener("play", onPlay);
      audio.removeEventListener("pause", onPause);
    };
  }, [authStatus, handleNext, applyGainWithFade]);

  if (authStatus !== "allowed") {
    return (
      <AuthScreen
        status={authStatus}
        userEmail={currentUserEmail}
        error={authError}
        isAuthenticating={isAuthenticating}
        onLogin={handleLogin}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="h-full flex flex-col bg-[#0F0F0F] text-[#F5F5F5]">
      <audio ref={audioRef} preload="auto" playsInline />

      {/* Рабочая область: 3 колонки на ПК, адаптивная колонка на Android */}
      <div className="flex-1 flex flex-col md:flex-row min-h-0 overflow-hidden">
        <Sidebar
          activeView={activeView}
          onSelectView={setActiveView}
          myCount={myTracks.length}
          likedCount={likedTracks.length}
          friends={friends}
          currentUserName={currentUserName}
          onRefresh={() => loadLibrary(currentUserEmail)}
          onLogout={handleLogout}
          isLoading={isLoading}
        />

        <TrackList
          tracks={visibleTracks}
          currentTrack={currentTrack}
          isPlaying={isPlaying}
          cachedIds={cachedIds}
          accessToken={accessToken}
          sectionTitle={sectionMeta.title}
          emptyMessage={sectionMeta.empty}
          needsDriveReauth={needsDriveReauth}
          isReauthingDrive={isReauthingDrive}
          onReauthDrive={handleReauthDrive}
          onSelectTrack={handleSelectTrack}
          onToggleLike={handleToggleLike}
          statusMessage={statusMessage}
        />

        <VolumeBar volume={volume} onChange={setVolume} />
      </div>

      {/* Нижняя панель управления */}
      <PlayerBar
        track={currentTrack}
        isPlaying={isPlaying}
        currentTime={currentTime}
        duration={duration}
        volume={volume}
        shuffle={shuffle}
        repeatMode={repeatMode}
        accessToken={accessToken}
        isLyricsOpen={isLyricsOpen}
        onTogglePlay={handleTogglePlay}
        onPrev={handlePrev}
        onNext={handleNext}
        onSeek={handleSeek}
        onToggleMute={handleToggleMute}
        onToggleShuffle={() => setShuffle((s) => !s)}
        onCycleRepeat={cycleRepeat}
        onToggleLike={handleToggleLike}
        onToggleLyrics={() => setIsLyricsOpen((v) => !v)}
      />

      {/* Полноэкранный режим текста песни (без обложки) */}
      {isLyricsOpen && currentTrack && (
        <LyricsView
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
