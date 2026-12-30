import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { supabase } from "./lib/supabase";
import {
  clearTokenOnly, fetchGoogleUserEmail, getSavedSession, logoutGoogle, requestGoogleToken, saveUserSession,
} from "./lib/googleDrive";
import {
  downloadAndCacheTrack, getAllCachedTrackIds, removeCachedAudio, requestPersistentStorage,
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
    return localStorage.getItem(LAST_CLOUD_TAB_KEY) === "liked" ? "liked" : "my";
  } catch {
    return "my";
  }
}

function readLastYandexTab() {
  try {
    return localStorage.getItem(LAST_YANDEX_TAB_KEY) === "yandex_likes" ? "yandex_likes" : "yandex_wave";
  } catch {
    return "yandex_wave";
  }
}

function readLastActiveView() {
  try {
    const raw = localStorage.getItem(LAST_ACTIVE_VIEW_KEY);
    if (!raw) return { type: readLastCloudTab() };
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === "object" && ["my", "liked", "yandex_wave", "yandex_likes", "deleted"].includes(parsed.type)) {
      return { type: parsed.type };
    }
    if (parsed && parsed.type === "friend" && typeof parsed.email === "string" && parsed.email.trim()) {
      const email = normalizeEmail(parsed.email);
      return { type: "friend", email, name: (parsed.name || "").trim() || email };
    }
  } catch {}
  return { type: readLastCloudTab() };
}

function persistActiveView(view) {
  if (!view || typeof view !== "object" || !view.type) return;
  try {
    localStorage.setItem(LAST_ACTIVE_VIEW_KEY, JSON.stringify(view));
    if (isCloudViewType(view.type)) localStorage.setItem(LAST_CLOUD_TAB_KEY, view.type);
    else if (isYandexViewType(view.type)) localStorage.setItem(LAST_YANDEX_TAB_KEY, view.type);
  } catch {}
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
    new Promise((_, reject) => setTimeout(() => reject(new Error(errorMessage)), ms)),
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
  } catch {}
}
export default function App() {
  const initialSession = useMemo(() => {
    const s = getSavedSession();
    const validEmail = isValidEmail(s.userEmail) ? normalizeEmail(s.userEmail) : null;
    if (!validEmail && s.userEmail) logoutGoogle(null);
    return { ...s, userEmail: validEmail };
  }, []);

  const [authStatus, setAuthStatus] = useState(() =>
    initialSession.userEmail ? "allowed" : "unauthenticated"
  );
  const [authError, setAuthError] = useState("");
  const [isAuthenticating, setIsAuthenticating] = useState(false);
  const [accessToken, setAccessToken] = useState(() => initialSession.accessToken);
  const [currentUserEmail, setCurrentUserEmail] = useState(() => initialSession.userEmail);
  const [savedUserName, setSavedUserName] = useState(() => initialSession.userName);
  const [allowedUsers, setAllowedUsers] = useState(() => readJsonFromStorage(OFFLINE_USERS_KEY, []));
  const [needsDriveReauth, setNeedsDriveReauth] = useState(false);
  const [isReauthingDrive, setIsReauthingDrive] = useState(false);

  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [rawTracks, setRawTracks] = useState(() => readJsonFromStorage(OFFLINE_TRACKS_KEY, []));
  const [likedIds, setLikedIds] = useState(() => new Set(readJsonFromStorage(OFFLINE_LIKES_KEY, [])));
  const [useUserLikesTable, setUseUserLikesTable] = useState(true);
  const [activeView, setActiveView] = useState(() => readLastActiveView());
  const activeViewRef = useRef(activeView);
  const [isLyricsOpen, setIsLyricsOpen] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");

  const [cachedIds, setCachedIds] = useState(() => new Set());
  const [downloadingIds, setDownloadingIds] = useState(() => new Set());
  const [togglingStarIds, setTogglingStarIds] = useState(() => new Set());
  const [copyingFriendIds, setCopyingFriendIds] = useState(() => new Set());
  const [cloudDeleteTrack, setCloudDeleteTrack] = useState(null);
  const [isDeletingFromCloud, setIsDeletingFromCloud] = useState(false);
  const [editingLyricsTrack, setEditingLyricsTrack] = useState(null);

  const [ignoredTracks, setIgnoredTracks] = useState([]);
  const [isLoadingIgnored, setIsLoadingIgnored] = useState(false);
  const [restoringIgnoredIds, setRestoringIgnoredIds] = useState(() => new Set());
  const [isRefreshingWave, setIsRefreshingWave] = useState(false);
  const [waveStatusText, setWaveStatusText] = useState("");
  const [savingWaveIds, setSavingWaveIds] = useState(() => new Set());
  const wavePollTimerRef = useRef(null);
  const waveBaselineCountRef = useRef(0);

  useEffect(() => {
    activeViewRef.current = activeView;
  }, [activeView]);

  const resolveOwnerEmail = useCallback(() => {
    const candidate = currentUserEmail || getSavedSession().userEmail || "";
    const normalized = normalizeEmail(candidate);
    return isValidEmail(normalized) ? normalized : "";
  }, [currentUserEmail]);

  const [isGuest, setIsGuest] = useState(() => typeof localStorage !== "undefined" && localStorage.getItem("guest_mode") === "1");
  const ownerEmail = useMemo(() => (isGuest ? "" : resolveOwnerEmail()), [isGuest, resolveOwnerEmail]);

  const tracks = useMemo(
    () => rawTracks.map((t) => ({ ...t, is_liked: likedIds.has(t.id) })),
    [rawTracks, likedIds]
  );

  const currentUserName = useMemo(() => {
    if (isGuest) return "Гость (только чтение)";
    const me = allowedUsers.find((u) => normalizeEmail(u.email) === ownerEmail);
    return me ? getUserDisplayName(me) : savedUserName;
  }, [isGuest, allowedUsers, ownerEmail, savedUserName]);

  const myTracks = useMemo(() => {
    if (isGuest) return tracks.filter((t) => { const s = normalizeSource(t.source); return !s || s === "youtube"; });
    if (!ownerEmail) return [];
    return tracks.filter((t) => {
      if (normalizeEmail(t.owner_email) !== ownerEmail) return false;
      const src = normalizeSource(t.source);
      return !src || src === "youtube";
    });
  }, [tracks, ownerEmail, isGuest]);

  const likedTracks = useMemo(() => tracks.filter((t) => t.is_liked), [tracks]);

  const yandexWaveTracks = useMemo(() => {
    if (isGuest) return tracks.filter((t) => normalizeSource(t.source) === "yandex_wave");
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) => normalizeEmail(t.owner_email) === ownerEmail && normalizeSource(t.source) === "yandex_wave"
    );
  }, [tracks, ownerEmail]);

  const yandexLikesTracks = useMemo(() => {
    if (isGuest) return tracks.filter((t) => normalizeSource(t.source) === "yandex_likes");
    if (!ownerEmail) return [];
    return tracks.filter(
      (t) => normalizeEmail(t.owner_email) === ownerEmail && normalizeSource(t.source) === "yandex_likes"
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
        return {
          email: em,
          name: getUserDisplayName(u),
          count: tracks.filter((t) => normalizeEmail(t.owner_email) === em).length,
        };
      });
  }, [allowedUsers, ownerEmail, tracks]);

  const visibleTracks = useMemo(() => {
    if (activeView.type === "my") return myTracks;
    if (activeView.type === "liked") return likedTracks;
    if (activeView.type === "yandex_wave") return yandexWaveTracks;
    if (activeView.type === "yandex_likes") return yandexLikesTracks;
    if (activeView.type === "friend") {
      return tracks.filter((t) => normalizeEmail(t.owner_email) === activeView.email);
    }
    return myTracks;
  }, [activeView, myTracks, likedTracks, yandexWaveTracks, yandexLikesTracks, tracks]);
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
        empty: "В «Моей волне» пока нет треков. Нажми «Обновить Волну (+5 треков)» ниже.",
      };
    }
    if (activeView.type === "yandex_likes") {
      return {
        title: null,
        empty: "В разделе «ЯНДЕКС · Мои треки» пока пусто. Сохрани треки из «Моей волны».",
      };
    }
    if (activeView.type === "deleted") {
      return {
        title: "Удалённое",
        empty: "Список «Удалённое» пуст. Треки, удалённые из облака удержанием кнопки скачивания, появятся здесь.",
      };
    }
    if (activeView.type === "liked") {
      return {
        title: null,
        empty: "В «Любимом» пока пусто. Нажми на сердце у любого своего трека или трека друга.",
      };
    }
    return {
      title: null,
      empty: "В «Моих треках» пока нет музыки. Загрузи треки через Telegram-бота.",
    };
  }, [activeView]);

  const handleApplyRemoteActiveView = useCallback((remoteView) => {
    if (!remoteView || !remoteView.type) return;
    setActiveView((prev) => {
      if (prev?.type === remoteView.type && (prev?.email || "") === (remoteView.email || "")) {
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
    onStatusMessage: setStatusMessage,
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
    };
  }, []);

  useEffect(() => {
    if (authStatus !== "allowed") return;
    const channel = supabase
      .channel("tracks_video_realtime")
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "tracks" },
        (payload) => {
          const updatedRow = payload?.new;
          if (!updatedRow || !updatedRow.id) return;
          setRawTracks((prev) => {
            const exists = prev.some((t) => String(t.id) === String(updatedRow.id));
            if (!exists) return prev;
            const next = prev.map((t) =>
              String(t.id) === String(updatedRow.id) ? { ...t, ...updatedRow } : t
            );
            writeJsonToStorage(OFFLINE_TRACKS_KEY, next);
            return next;
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [authStatus]);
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
        const res = await supabase.from("ignored_tracks").select("*").eq("owner_email", email);
        data = res.data;
        error = res.error;
      }
      if (error) return [];
      const dbRows = Array.isArray(data) ? data : [];
      setIgnoredTracks((prev) => {
        const now = Date.now();
        const pending = prev.filter((item) => {
          if (!item._isOptimistic || now - (item._addedAt || 0) > 60_000) return false;
          return !dbRows.some(
            (r) =>
              (item.youtube_id && r.youtube_id === item.youtube_id) ||
              (item.yandex_track_id && String(r.yandex_track_id) === String(item.yandex_track_id))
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

  const loadGuestLibrary = useCallback(async () => {
    setIsLoading(true); setStatusMessage("");
    try {
      const [tr, us] = await Promise.all([supabase.from("tracks").select("*").order("created_at", { ascending: false }), supabase.from("allowed_users").select("*")]);
      if (us.data) setAllowedUsers(us.data);
      if (!tr.error) setRawTracks(tr.data || []);
      setLikedIds(new Set());
      const c = await getAllCachedTrackIds(); setCachedIds(new Set(c.map(String)));
    } finally { setIsLoading(false); }
  }, []);
  const handleGuestLogin = useCallback(() => { localStorage.setItem("guest_mode", "1"); setIsGuest(true); setAuthError(""); setAuthStatus("guest"); loadGuestLibrary(); }, [loadGuestLibrary]);
  const loadLibrary = useCallback(
    async (userEmail) => {
      const email = normalizeEmail(userEmail);
      if (!isValidEmail(email)) return null;
      setIsLoading(true);
      setStatusMessage("");
      loadIgnoredTracks(email);
      try {
        const [tracksRes, usersRes, likesRes] = await Promise.all([
          supabase.from("tracks").select("*").order("created_at", { ascending: false }),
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
          setStatusMessage("Ошибка загрузки Supabase: " + tracksRes.error.message);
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
        setStatusMessage("Офлайн-режим или ошибка сети: " + (err?.message || String(err)));
        return null;
      } finally {
        setIsLoading(false);
      }
    },
    [loadIgnoredTracks]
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
      if (localStorage.getItem("guest_mode") === "1") { setIsGuest(true); setAuthStatus("guest"); loadGuestLibrary(); } else { setAuthStatus("unauthenticated"); }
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
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [checkAllowedUser, loadLibrary]);

  const handleLogin = async () => {
    localStorage.removeItem("guest_mode"); setIsGuest(false);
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
      const token = await requestGoogleToken({
        prompt: "select_account",
        hint: resolveOwnerEmail(),
        timeoutMs: 60_000,
      });
      setAccessToken(token);
      setNeedsDriveReauth(false);
    } catch (err) {
      setStatusMessage("Не удалось войти в Google Диск: " + err.message);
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
            try { await reg.update(); } catch {}
            try { await reg.unregister(); } catch {}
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
    localStorage.removeItem("guest_mode"); setIsGuest(false);
    setIsMobileMenuOpen(false);
    setCloudDeleteTrack(null);
    setEditingLyricsTrack(null);
    setIsRefreshingWave(false);
    setWaveStatusText("");
    if (wavePollTimerRef.current) {
      clearInterval(wavePollTimerRef.current);
      wavePollTimerRef.current = null;
    }
    audio.resetAudioState();
    sync.resetSyncState();
    logoutGoogle(accessToken);

    setAccessToken(null);
    setCurrentUserEmail(null);
    setSavedUserName("");
    setAllowedUsers([]);
    setRawTracks([]);
    setIgnoredTracks([]);
    setLikedIds(new Set());
    setIsLyricsOpen(false);
    setNeedsDriveReauth(false);
    setActiveView({ type: "my" });
    setStatusMessage("");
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
    if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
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
        { owner_email: email, status: "pending", requested_at: new Date().toISOString() },
        { onConflict: "owner_email" }
      );
      if (error) throw new Error(error.message);
      setWaveStatusText("Бот подбирает и загружает 5 свежих треков...");
      let attempts = 0;
      wavePollTimerRef.current = setInterval(async () => {
        attempts += 1;
        const freshTracks = await loadLibrary(email);
        if (Array.isArray(freshTracks)) {
          const newCount = freshTracks.filter(
            (t) => normalizeEmail(t.owner_email) === email && normalizeSource(t.source) === "yandex_wave"
          ).length;
          if (newCount > waveBaselineCountRef.current) {
            clearInterval(wavePollTimerRef.current);
            wavePollTimerRef.current = null;
            setIsRefreshingWave(false);
            setWaveStatusText("Волна обновлена");
            setTimeout(() => setWaveStatusText(""), 4000);
            return;
          }
        }
        if (attempts >= 10) {
          clearInterval(wavePollTimerRef.current);
          wavePollTimerRef.current = null;
          setIsRefreshingWave(false);
          setWaveStatusText("Список обновлён.");
          setTimeout(() => setWaveStatusText(""), 4000);
        }
      }, 6000);
    } catch (err) {
      setIsRefreshingWave(false);
      setWaveStatusText("");
      setStatusMessage("Не удалось обновить Волну: " + (err?.message || String(err)));
    }
  }, [resolveOwnerEmail, isRefreshingWave, yandexWaveTracks.length, loadLibrary]);
  const handleSaveWaveTrack = useCallback(
    async (track) => {
      if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
      if (!track || normalizeSource(track.source) !== "yandex_wave") return;
      const key = String(track.id);
      setSavingWaveIds((prev) => new Set(prev).add(key));
      try {
        const { error } = await supabase.from("tracks").update({ source: "yandex_likes" }).eq("id", track.id);
        if (error) throw new Error(error.message);
        setRawTracks((prev) => {
          const updated = prev.map((t) => (String(t.id) === key ? { ...t, source: "yandex_likes" } : t));
          writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
          return updated;
        });
      } catch (err) {
        setStatusMessage("Не удалось сохранить трек из Волны: " + (err?.message || String(err)));
      } finally {
        setSavingWaveIds((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    []
  );

  const handleAddFriendTrack = useCallback(
    async (track) => {
      if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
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
          setStatusMessage("Трек удалён из Моих треков");
          return null;
        }
        const basePayload = {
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
        if (track.duration != null) basePayload.duration = track.duration;
        let { data, error } = await supabase
          .from("tracks")
          .insert({ ...basePayload, drive_video_id: track.drive_video_id || null, is_starred: false })
          .select()
          .single();
        if (error) {
          const retry = await supabase.from("tracks").insert(basePayload).select().single();
          data = retry.data;
          error = retry.error;
        }
        if (error) throw new Error(error.message);
        setStatusMessage("Трек добавлен в Мои треки");
        if (data) {
          setRawTracks((prev) => {
            const updated = [data, ...prev];
            writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
            return updated;
          });
        }
        return data || null;
      } catch (err) {
        setStatusMessage("Ошибка копирования: " + (err?.message || String(err)));
        return null;
      } finally {
        setCopyingFriendIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [resolveOwnerEmail, copyingFriendIds, rawTracks, audio]
  );

  const handleCopyFriendTrack = handleAddFriendTrack;

  const addedFriendTrackKeys = useMemo(() => {
    const email = resolveOwnerEmail();
    const keys = new Set();
    if (!email) return keys;
    for (const t of rawTracks) {
      if (normalizeEmail(t.owner_email) !== email) continue;
      if (t.drive_audio_id) keys.add("d:" + t.drive_audio_id);
      if (t.youtube_id) keys.add("y:" + t.youtube_id);
      if (t.yandex_track_id) keys.add("ym:" + String(t.yandex_track_id));
    }
    return keys;
  }, [rawTracks, resolveOwnerEmail]);

  const handleToggleStar = useCallback(
    async (track) => {
      if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
      const email = resolveOwnerEmail();
      if (!track || !email) return;
      const trackKey = String(track.id);
      if (togglingStarIds.has(trackKey)) return;
      const nextStarred = !Boolean(track.is_starred);
      setTogglingStarIds((prev) => new Set(prev).add(trackKey));
      try {
        const { error } = await supabase.from("tracks").update({ is_starred: nextStarred }).eq("id", track.id);
        if (error) throw new Error(error.message);
        if (nextStarred && !track.drive_video_id) {
          await supabase.from("video_download_queue").upsert(
            {
              track_id: track.id,
              owner_email: email,
              youtube_id: track.youtube_id || null,
              status: "pending",
            },
            { onConflict: "track_id" }
          );
        } else if (!nextStarred) {
          await supabase.from("video_download_queue").delete().eq("track_id", track.id);
        }
        setRawTracks((prev) => {
          const updated = prev.map((t) => (String(t.id) === trackKey ? { ...t, is_starred: nextStarred, drive_video_id: nextStarred ? t.drive_video_id : null } : t));
          writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
          return updated;
        });
      } catch (err) {
        setStatusMessage("Не удалось обновить звезду: " + (err?.message || String(err)));
      } finally {
        setTogglingStarIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [resolveOwnerEmail, togglingStarIds]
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
          setStatusMessage("Не удалось удалить трек из памяти: " + (err?.message || String(err)));
        }
        return;
      }

      if (!track.drive_audio_id) {
        setStatusMessage("У трека отсутствует файл на Google Диске.");
        return;
      }

      setStatusMessage("");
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
        setStatusMessage("Ошибка скачивания: " + (err?.message || String(err)));
      } finally {
        setDownloadingIds((prev) => {
          const next = new Set(prev);
          next.delete(trackKey);
          return next;
        });
      }
    },
    [cachedIds, downloadingIds, accessToken, resolveOwnerEmail, audio]
  );

  const handleRequestCloudDelete = useCallback(
    (track) => {
      if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
      if (!track) return;
      const key = String(track.id);
      if (downloadingIds.has(key) || cachedIds.has(key)) return;
      setCloudDeleteTrack(track);
    },
    [cachedIds, downloadingIds]
  );

  const handleConfirmCloudDelete = useCallback(async () => {
    if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
      if (!cloudDeleteTrack || isDeletingFromCloud) return;
    const track = cloudDeleteTrack;
    const trackKey = String(track.id);
    const deleteOwner = normalizeEmail(track.owner_email) || resolveOwnerEmail();

    setIsDeletingFromCloud(true);
    setStatusMessage("");

    try {
      await supabase.from("drive_delete_queue").insert({
        owner_email: deleteOwner,
        drive_audio_id: track.drive_audio_id || null,
        drive_cover_id: track.drive_cover_id || null,
        drive_video_id: track.drive_video_id || null,
        youtube_id: track.youtube_id || null,
        yandex_track_id: track.yandex_track_id || null,
        title: track.title || null,
        artist: track.artist || null,
      });

      await supabase.from("video_download_queue").delete().eq("track_id", trackKey);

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
          source: track.source || (track.yandex_track_id ? "yandex_likes" : "youtube"),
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
      setStatusMessage("Не удалось удалить трек: " + (err?.message || String(err)));
    } finally {
      setIsDeletingFromCloud(false);
    }
  }, [cloudDeleteTrack, isDeletingFromCloud, resolveOwnerEmail, audio]);
  const handleRestoreIgnoredTrack = useCallback(
    async (row) => {
      if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
      if (!row?.id) return;
      const key = String(row.id);
      if (restoringIgnoredIds.has(key)) return;
      setRestoringIgnoredIds((prev) => new Set(prev).add(key));
      try {
        if (row._isOptimistic) {
          const email = resolveOwnerEmail();
          if (email && row.youtube_id) {
            await supabase.from("ignored_tracks").delete().eq("owner_email", email).eq("youtube_id", row.youtube_id);
          } else if (email && row.yandex_track_id) {
            await supabase.from("ignored_tracks").delete().eq("owner_email", email).eq("yandex_track_id", row.yandex_track_id);
          }
        } else {
          const { error } = await supabase.from("ignored_tracks").delete().eq("id", row.id);
          if (error) throw new Error(error.message);
        }
        setIgnoredTracks((prev) => prev.filter((item) => String(item.id) !== key));
      } catch (err) {
        setStatusMessage("Не удалось вернуть трек: " + (err?.message || String(err)));
      } finally {
        setRestoringIgnoredIds((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [restoringIgnoredIds, resolveOwnerEmail]
  );

  const handleToggleLike = useCallback(
    async (track) => {
      if (isGuest) { setStatusMessage("Гостевой режим: изменение библиотеки недоступно"); return; }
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
          const res = await supabase.from("user_likes").upsert({ user_email: email, track_id: track.id }, { onConflict: "user_email,track_id" });
          error = res.error;
        } else {
          const res = await supabase.from("user_likes").delete().eq("user_email", email).eq("track_id", track.id);
          error = res.error;
        }
      } else {
        const res = await supabase.from("tracks").update({ is_liked: nextLiked }).eq("id", track.id);
        error = res.error;
      }
      if (nextLiked && normalizeSource(track.source) === "yandex_wave") handleSaveWaveTrack(track);
      if (error) {
        setStatusMessage("Не удалось сохранить лайк: " + error.message);
        loadLibrary(email);
      }
    },
    [resolveOwnerEmail, likedIds, useUserLikesTable, handleSaveWaveTrack, loadLibrary]
  );

  const handleLyricsLoaded = useCallback((trackId, lyrics) => {
    setRawTracks((prev) => {
      const updated = prev.map((t) => (String(t.id) === String(trackId) ? { ...t, lyrics } : t));
      writeJsonToStorage(OFFLINE_TRACKS_KEY, updated);
      return updated;
    });
  }, []);

  const currentTrackKey = audio.currentTrack ? String(audio.currentTrack.id) : "";

  if (!isGuest && (authStatus !== "allowed" || !isValidEmail(ownerEmail))) {
    return (
      <AuthScreen
        status={authStatus === "allowed" ? "unauthenticated" : authStatus}
        userEmail={currentUserEmail}
        error={authError}
        isAuthenticating={isAuthenticating}
        onLogin={handleLogin}
        onGuestLogin={handleGuestLogin}
        onLogout={handleLogout}
      />
    );
  }

  return (
    <div className="fixed inset-0 h-screen flex flex-col md:flex-row bg-[#121212] text-[#F5F5F5] overflow-hidden">
      <audio ref={audio.primaryAudioRef} crossOrigin="anonymous" preload="auto" playsInline />
      <audio ref={audio.fallbackAudioRef} preload="auto" playsInline />
      <MobileHeader activeView={activeView} onSelectView={handleSelectView} myCount={myTracks.length} likedCount={likedTracks.length} yandexWaveCount={yandexWaveTracks.length} yandexLikesCount={yandexLikesTracks.length} deletedCount={ignoredTracks.length} syncEnabled={sync.syncEnabled} isSyncingNow={sync.isSyncingNow} onToggleSyncEnabled={sync.handleToggleSyncEnabled} onSyncNow={sync.handleSyncNow} isMuted={audio.isMuted} onToggleMute={audio.handleToggleMute} onOpenMenu={() => setIsMobileMenuOpen(true)} />
      <Sidebar activeView={activeView} onSelectView={handleSelectView} myCount={myTracks.length} yandexWaveCount={yandexWaveTracks.length} yandexLikesCount={yandexLikesTracks.length} deletedCount={ignoredTracks.length} friends={friends} currentUserName={currentUserName} needsDriveReauth={needsDriveReauth} isReauthingDrive={isReauthingDrive} onReauthDrive={handleReauthDrive} onRefresh={handleHardRefresh} onLogout={handleLogout} isLoading={isLoading} syncEnabled={sync.syncEnabled} isSyncingNow={sync.isSyncingNow} onToggleSyncEnabled={sync.handleToggleSyncEnabled} onSyncNow={sync.handleSyncNow} volume={audio.isMuted ? 0 : audio.volume} isMuted={audio.isMuted} onToggleMute={audio.handleToggleMute} isMobileOpen={isMobileMenuOpen} onCloseMobile={() => setIsMobileMenuOpen(false)} />
      <div className="flex-1 flex flex-col min-w-0 min-h-0 md:h-full overflow-hidden">
        <TrackList tracks={visibleTracks} currentTrack={audio.currentTrack} isPlaying={audio.isPlaying} cachedIds={cachedIds} downloadingIds={downloadingIds} savingWaveIds={savingWaveIds} togglingStarIds={togglingStarIds} copyingFriendIds={copyingFriendIds} addedFriendTrackKeys={addedFriendTrackKeys} accessToken={accessToken} sectionTitle={sectionMeta.title} emptyMessage={sectionMeta.empty} activeView={activeView} onSelectView={handleSelectView} myCount={myTracks.length} likedCount={likedTracks.length} yandexWaveCount={yandexWaveTracks.length} yandexLikesCount={yandexLikesTracks.length} isYandexWaveView={activeView.type === "yandex_wave"} isRefreshingWave={isRefreshingWave} waveStatusText={waveStatusText} onRefreshWave={handleRefreshWave} onSaveWaveTrack={handleSaveWaveTrack} onAddFriendTrack={handleAddFriendTrack} onCopyFriendTrack={handleCopyFriendTrack} isDeletedView={activeView.type === "deleted"} ignoredTracks={ignoredTracks} isLoadingIgnored={isLoadingIgnored} restoringIgnoredIds={restoringIgnoredIds} onRestoreIgnoredTrack={handleRestoreIgnoredTrack} needsDriveReauth={false} isReauthingDrive={isReauthingDrive} onReauthDrive={handleReauthDrive} onSelectTrack={audio.handleSelectTrack} onToggleStar={handleToggleStar} onToggleLike={handleToggleLike} onToggleDownload={handleToggleDownload} onRequestCloudDelete={handleRequestCloudDelete} statusMessage={statusMessage} />
        <PlayerBar audioRef={audio.activeAudioProxyRef} track={audio.currentTrack} isPlaying={audio.isPlaying} currentTime={audio.currentTime} duration={audio.duration} shuffle={audio.shuffle} repeatMode={audio.repeatMode} accessToken={accessToken} isLyricsOpen={isLyricsOpen} isTrackCached={Boolean(currentTrackKey) && cachedIds.has(currentTrackKey)} isTrackDownloading={Boolean(currentTrackKey) && downloadingIds.has(currentTrackKey)} onTogglePlay={audio.handleTogglePlay} onPrev={audio.handlePrev} onNext={audio.handleNext} onSeek={audio.handleSeek} onSeekCommit={audio.handleSeekCommit} onToggleShuffle={() => audio.setShuffle((s) => !s)} onCycleRepeat={audio.cycleRepeat} onToggleLike={handleToggleLike} onToggleDownload={handleToggleDownload} onToggleLyrics={() => setIsLyricsOpen((v) => !v)} />
      </div>
      <VolumeBar volume={audio.volume} isMuted={audio.isMuted} onChange={audio.setVolume} onToggleMute={audio.handleToggleMute} />
      {isLyricsOpen && audio.currentTrack && (
        <LyricsView audioRef={audio.activeAudioProxyRef} isPlaying={audio.isPlaying} track={audio.currentTrack} currentTime={audio.currentTime} duration={audio.duration} accessToken={accessToken} shuffle={audio.shuffle} repeatMode={audio.repeatMode} onTogglePlay={audio.handleTogglePlay} onPrev={audio.handlePrev} onNext={audio.handleNext} onSeek={audio.handleSeek} onSeekCommit={audio.handleSeekCommit} onToggleShuffle={() => audio.setShuffle((s) => !s)} onCycleRepeat={audio.cycleRepeat} onToggleLike={handleToggleLike} onClose={() => setIsLyricsOpen(false)} onLyricsLoaded={handleLyricsLoaded} isGuest={isGuest} />
      )}
      <PlayerBars cloudDeleteTrack={cloudDeleteTrack} isDeletingFromCloud={isDeletingFromCloud} onCancelCloudDelete={() => setCloudDeleteTrack(null)} onConfirmCloudDelete={handleConfirmCloudDelete} editingLyricsTrack={editingLyricsTrack} onCloseLyricsEditor={() => setEditingLyricsTrack(null)} onLyricsSaved={handleLyricsLoaded} />
    </div>
  );
}
