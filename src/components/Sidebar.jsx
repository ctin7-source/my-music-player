import React, { useEffect, useState } from "react";
import {
  Cloud,
  Waves,
  RefreshCw,
  Users,
  User,
  LogOut,
  LogIn,
  ArrowLeftRight,
  ArrowLeft,
  Volume2,
  VolumeX,
  Trash2,
  ChevronRight,
} from "lucide-react";

/**
 * Содержимое бокового / выдвижного меню по макетам Krita:
 * - Без верхней шапки профиля и кнопки ✕ (на телефоне шторка закрывается тапом по тёмной области справа).
 * - Две крупные кнопки-карточки: «Облачный диск» (YouTube) и «ЯНДЕКС» (#FFCC00).
 * - Пункт «🗑 Удалённое» со счётчиком чёрного списка.
 * - Кнопка «ДРУЗЬЯ» внизу меню, плавно раскрывающая панель друзей поверх карточек разделов.
 * - Крупная нижняя кнопка «Выйти · Имя».
 */
function SidebarContent({
  activeView = { type: "my" },
  onSelectView,
  myCount = 0,
  yandexWaveCount = 0,
  yandexLikesCount = 0,
  deletedCount = 0,
  friends = [],
  currentUserName,
  needsDriveReauth,
  isReauthingDrive,
  onReauthDrive,
  onRefresh,
  onLogout,
  isLoading,
  syncEnabled = true,
  isSyncingNow = false,
  onToggleSyncEnabled,
  onSyncNow,
  volume = 1,
  onToggleMute,
  isMobileDrawer,
  onCloseDrawer,
}) {
  const [isSyncMenuOpen, setIsSyncMenuOpen] = useState(false);
  const [isFriendsPanelOpen, setIsFriendsPanelOpen] = useState(
    () => activeView.type === "friend"
  );

  // Синхронизируем состояние панели друзей, если внешний раздел переключили на друга
  useEffect(() => {
    if (activeView.type === "friend") {
      setIsFriendsPanelOpen(true);
    }
  }, [activeView.type]);

  const isMuted = !Number.isFinite(volume) ? false : volume === 0;
  const isCloudActive =
    activeView.type === "my" || activeView.type === "liked";
  const isYandexActive =
    activeView.type === "yandex_wave" || activeView.type === "yandex_likes";
  const isDeletedActive = activeView.type === "deleted";
  const isFriendSectionActive = activeView.type === "friend";
  const totalYandexCount = yandexWaveCount + yandexLikesCount;

  const handleSelect = (view) => {
    onSelectView(view);
    if (isMobileDrawer && onCloseDrawer) {
      onCloseDrawer();
    }
  };

  const handleOpenCloudDisk = () => {
    setIsFriendsPanelOpen(false);
    handleSelect({ type: "my" });
  };

  const handleOpenYandex = () => {
    setIsFriendsPanelOpen(false);
    // Если уже в одном из подразделов Яндекса — сохраняем его, иначе открываем «Мою волну» (или «Мои треки Яндекс»)
    if (activeView.type === "yandex_likes") {
      handleSelect({ type: "yandex_likes" });
    } else if (yandexWaveCount > 0 || yandexLikesCount === 0) {
      handleSelect({ type: "yandex_wave" });
    } else {
      handleSelect({ type: "yandex_likes" });
    }
  };

  return (
    <div className="flex flex-col justify-between h-full bg-[#181818] text-[#F5F5F5]">
      {/* Основная область с плавно выезжающей панелью друзей поверх карточек разделов */}
      <div className="relative flex-1 min-h-0 overflow-hidden">
        {/* Базовый слой: две крупные карточки «Облачный диск» и «ЯНДЕКС» + «Удалённое» */}
        <div
          className={`h-full overflow-y-auto p-3 flex flex-col gap-2.5 transition-all duration-300 ease-out ${
            isFriendsPanelOpen
              ? "opacity-20 scale-[0.98] pointer-events-none"
              : "opacity-100 scale-100"
          }`}
        >
          {/* Карточка 1: Облачный диск (YouTube-библиотека) */}
          <button
            type="button"
            onClick={handleOpenCloudDisk}
            className={`w-full flex flex-col justify-between gap-3 p-4 text-left border transition-colors ${
              isCloudActive
                ? "bg-[#121212] border-[#FFCC00] text-[#FFFFFF]"
                : "bg-[#141414] border-[#2A2A2A] text-[#E5E5E5] hover:bg-[#1E1E1E] hover:border-[#3A3A3A]"
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <div
                className={`w-9 h-9 flex items-center justify-center border ${
                  isCloudActive
                    ? "bg-[#1E1E1E] border-[#FFCC00]/60 text-[#FFCC00]"
                    : "bg-[#181818] border-[#2A2A2A] text-[#F5F5F5]"
                }`}
              >
                <Cloud size={18} strokeWidth={1.75} />
              </div>
              <span className="px-2 py-0.5 text-xs font-semibold tabular-nums bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5]">
                {myCount}
              </span>
            </div>
            <div>
              <div className="text-sm font-semibold text-[#FFFFFF] leading-tight">
                Облачный диск
              </div>
              <div className="text-[11px] text-[#8A8A8A] mt-0.5">
                YouTube и любимое
              </div>
            </div>
          </button>

          {/* Карточка 2: ЯНДЕКС в фирменном акценте #FFCC00 */}
          <button
            type="button"
            onClick={handleOpenYandex}
            className={`w-full flex flex-col justify-between gap-3 p-4 text-left border transition-colors ${
              isYandexActive
                ? "bg-[#FFCC00] border-[#FFCC00] text-[#000000]"
                : "bg-[#141414] border-[#FFCC00]/45 text-[#FFFFFF] hover:bg-[#1E1E1E] hover:border-[#FFCC00]"
            }`}
          >
            <div className="flex items-center justify-between gap-2 w-full">
              <div
                className={`w-9 h-9 flex items-center justify-center border ${
                  isYandexActive
                    ? "bg-[#000000] border-[#000000] text-[#FFCC00]"
                    : "bg-[#FFCC00]/15 border-[#FFCC00]/50 text-[#FFCC00]"
                }`}
              >
                <Waves size={18} strokeWidth={2} />
              </div>
              <span
                className={`px-2 py-0.5 text-xs font-semibold tabular-nums border ${
                  isYandexActive
                    ? "bg-[#000000]/15 border-[#000000]/25 text-[#000000]"
                    : "bg-[#FFCC00]/15 border-[#FFCC00]/40 text-[#FFCC00]"
                }`}
              >
                {totalYandexCount}
              </span>
            </div>
            <div>
              <div
                className={`text-sm font-bold tracking-wide leading-tight ${
                  isYandexActive ? "text-[#000000]" : "text-[#FFCC00]"
                }`}
              >
                ЯНДЕКС
              </div>
              <div
                className={`text-[11px] mt-0.5 ${
                  isYandexActive ? "text-[#000000]/75" : "text-[#8A8A8A]"
                }`}
              >
                Моя волна и треки
              </div>
            </div>
          </button>

          {/* Раздел «🗑 Удалённое» со счётчиком чёрного списка */}
          <button
            type="button"
            onClick={() => {
              setIsFriendsPanelOpen(false);
              handleSelect({ type: "deleted" });
            }}
            className={`w-full flex items-center justify-between gap-3 px-3.5 py-3 text-sm font-medium border transition-colors ${
              isDeletedActive
                ? "bg-[#121212] border-[#FFCC00] text-[#FFFFFF]"
                : "bg-[#141414] border-[#2A2A2A] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#1E1E1E]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Trash2
                size={16}
                strokeWidth={1.75}
                className={
                  isDeletedActive ? "text-[#FFCC00] shrink-0" : "shrink-0"
                }
              />
              <span className="truncate">Удалённое</span>
            </span>
            <span className="text-xs text-[#8A8A8A] tabular-nums shrink-0">
              {deletedCount}
            </span>
          </button>
        </div>

        {/* Выезжающая поверх разделов панель «ДРУЗЬЯ» с плавной CSS-анимацией */}
        <div
          aria-hidden={!isFriendsPanelOpen}
          className={`absolute inset-0 z-10 flex flex-col bg-[#181818] transition-all duration-300 ease-out ${
            isFriendsPanelOpen
              ? "translate-y-0 opacity-100 pointer-events-auto"
              : "translate-y-full opacity-0 pointer-events-none"
          }`}
        >
          <button
            type="button"
            onClick={() => setIsFriendsPanelOpen(false)}
            className="flex items-center gap-2 px-4 py-3 text-xs font-medium bg-[#121212] text-[#FFCC00] hover:bg-[#1E1E1E] border-b border-[#2A2A2A] shrink-0 transition-colors"
          >
            <ArrowLeft size={15} strokeWidth={2} />
            <span>Назад к разделам</span>
          </button>

          <div className="flex items-center justify-between px-4 py-2 text-[11px] uppercase tracking-wider text-[#8A8A8A] bg-[#151515] border-b border-[#2A2A2A] shrink-0">
            <span className="flex items-center gap-2">
              <Users size={13} strokeWidth={1.75} />
              <span>Друзья</span>
            </span>
            <span className="tabular-nums">{friends.length}</span>
          </div>

          <div className="flex-1 overflow-y-auto">
            {friends.length === 0 ? (
              <div className="px-4 py-6 text-xs text-[#666666] text-center">
                Пока нет друзей
              </div>
            ) : (
              friends.map((friend) => {
                const isFriendActive =
                  activeView.type === "friend" &&
                  activeView.email === friend.email;
                return (
                  <button
                    key={friend.email}
                    type="button"
                    onClick={() =>
                      handleSelect({
                        type: "friend",
                        email: friend.email,
                        name: friend.name,
                      })
                    }
                    className={`w-full flex items-center justify-between gap-2.5 px-4 py-3 text-sm border-b border-[#2A2A2A] text-left transition-colors ${
                      isFriendActive
                        ? "bg-[#121212] text-[#FFFFFF] font-semibold border-l-2 border-l-[#FFCC00]"
                        : "bg-[#181818] text-[#E5E5E5] hover:bg-[#202020]"
                    }`}
                  >
                    <span className="flex items-center gap-2.5 min-w-0">
                      <User
                        size={15}
                        strokeWidth={1.75}
                        className={
                          isFriendActive
                            ? "text-[#FFCC00] shrink-0"
                            : "text-[#8A8A8A] shrink-0"
                        }
                      />
                      <span className="truncate">{friend.name}</span>
                    </span>
                    <span className="text-xs text-[#8A8A8A] tabular-nums shrink-0">
                      {friend.count}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Нижняя часть меню: кнопка «ДРУЗЬЯ», Синхронизация + Звук, Обновить список, крупная кнопка Выйти */}
      <div className="flex flex-col border-t border-[#2A2A2A] shrink-0">
        {/* Кнопка открытия/скрытия панели «ДРУЗЬЯ» */}
        <button
          type="button"
          onClick={() => setIsFriendsPanelOpen((prev) => !prev)}
          className={`flex items-center justify-between gap-2 px-4 py-3 text-xs font-semibold uppercase tracking-wider border-b border-[#2A2A2A] transition-colors ${
            isFriendsPanelOpen || isFriendSectionActive
              ? "bg-[#121212] text-[#FFCC00]"
              : "bg-[#181818] text-[#F5F5F5] hover:bg-[#202020]"
          }`}
        >
          <span className="flex items-center gap-2.5 min-w-0">
            <Users size={15} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">ДРУЗЬЯ</span>
          </span>
          <span className="flex items-center gap-1.5 shrink-0">
            <span className="text-xs font-medium tabular-nums text-[#8A8A8A]">
              {friends.length}
            </span>
            <ChevronRight
              size={14}
              className={`transition-transform duration-300 ${
                isFriendsPanelOpen ? "rotate-90 text-[#FFCC00]" : "text-[#8A8A8A]"
              }`}
            />
          </span>
        </button>

        {/* Строка: переключатель «⇄ Синхронизация» и компактная кнопка звука Вкл/Выкл */}
        <div className="flex items-stretch border-b border-[#2A2A2A]">
          <button
            type="button"
            onClick={() => setIsSyncMenuOpen((prev) => !prev)}
            title={
              syncEnabled
                ? "Синхронизация между устройствами: Вкл"
                : "Синхронизация между устройствами: Выкл"
            }
            className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-4 py-3 text-xs transition-colors ${
              isSyncMenuOpen
                ? "bg-[#121212] text-[#FFFFFF]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2 min-w-0">
              <ArrowLeftRight
                size={14}
                strokeWidth={1.75}
                className={
                  syncEnabled
                    ? "text-[#FFCC00] shrink-0"
                    : "text-[#8A8A8A] shrink-0"
                }
              />
              <span className="truncate">Синхронизация</span>
            </span>
            <span
              className={`text-[11px] font-medium shrink-0 ${
                syncEnabled ? "text-[#FFCC00]" : "text-[#666666]"
              }`}
            >
              {syncEnabled ? "Вкл" : "Выкл"}
            </span>
          </button>

          {onToggleMute && (
            <button
              type="button"
              onClick={onToggleMute}
              aria-label={isMuted ? "Включить звук" : "Отключить звук"}
              title={isMuted ? "Вернуть сохранённую громкость" : "Отключить звук"}
              className={`w-11 flex items-center justify-center border-l transition-colors shrink-0 ${
                isMuted
                  ? "text-red-500 border-red-500/50 bg-red-500/10 hover:bg-red-500/20"
                  : "border-[#2A2A2A] bg-[#181818] text-[#FFCC00] hover:bg-[#202020]"
              }`}
            >
              {isMuted ? (
                <VolumeX size={15} strokeWidth={1.75} />
              ) : (
                <Volume2 size={15} strokeWidth={1.75} />
              )}
            </button>
          )}
        </div>

        {/* Компактное меню управления синхронизацией */}
        {isSyncMenuOpen && (
          <div className="px-4 py-3 bg-[#121212] border-b border-[#2A2A2A] space-y-2.5">
            <div className="text-[11px] text-[#8A8A8A] leading-snug">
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
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onToggleSyncEnabled}
                className={`flex-1 px-2.5 py-1.5 text-[11px] font-medium border border-[#2A2A2A] transition-colors ${
                  syncEnabled
                    ? "bg-[#1E1E1E] text-[#F5F5F5] hover:bg-[#262626]"
                    : "bg-[#FFCC00] text-[#000000] border-[#FFCC00] hover:bg-[#FFD633]"
                }`}
              >
                {syncEnabled ? "Выключить" : "Включить"}
              </button>

              <button
                type="button"
                onClick={() => onSyncNow && onSyncNow()}
                disabled={!syncEnabled || isSyncingNow}
                className="flex-1 flex items-center justify-center gap-1.5 px-2.5 py-1.5 text-[11px] font-medium bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#242424] disabled:opacity-40 transition-colors"
              >
                <RefreshCw
                  size={11}
                  className={isSyncingNow ? "animate-spin" : ""}
                />
                <span>Сейчас</span>
              </button>
            </div>
          </div>
        )}

        <button
          type="button"
          onClick={() => {
            onRefresh();
            if (isMobileDrawer && onCloseDrawer) onCloseDrawer();
          }}
          disabled={isLoading}
          className="flex items-center gap-2.5 px-4 py-3 text-xs text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020] border-b border-[#2A2A2A] transition-colors"
        >
          <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />
          <span>Обновить список</span>
        </button>

        {needsDriveReauth && onReauthDrive && (
          <button
            type="button"
            onClick={() => {
              onReauthDrive();
              if (isMobileDrawer && onCloseDrawer) onCloseDrawer();
            }}
            disabled={isReauthingDrive}
            className="flex items-center gap-2.5 px-4 py-3 text-xs text-[#000000] bg-[#FFCC00] hover:bg-[#FFD633] font-medium border-b border-[#2A2A2A] transition-colors"
          >
            <LogIn size={14} className="shrink-0" />
            <span>
              {isReauthingDrive ? "Подключение..." : "Войти в Google Диск"}
            </span>
          </button>
        )}

        {/* Крупная и заметная кнопка выхода внизу меню */}
        <button
          type="button"
          onClick={() => {
            if (isMobileDrawer && onCloseDrawer) onCloseDrawer();
            onLogout();
          }}
          title={currentUserName ? `Выйти (${currentUserName})` : "Выйти"}
          className="flex items-center gap-3 px-4 py-3.5 text-sm font-semibold text-[#F5F5F5] bg-[#141414] hover:text-[#FFFFFF] hover:bg-[#222222] transition-colors"
        >
          <LogOut size={17} strokeWidth={2} className="text-[#8A8A8A] shrink-0" />
          <span className="truncate">
            Выйти{currentUserName ? ` · ${currentUserName}` : ""}
          </span>
        </button>
      </div>
    </div>
  );
}

export default function Sidebar(props) {
  const { isMobileOpen = false, onCloseMobile } = props;

  return (
    <>
      {/* Постоянная левая колонка на ПК (>= 768px) */}
      <aside className="hidden md:flex flex-col w-60 border-r border-[#2A2A2A] bg-[#181818] shrink-0">
        <SidebarContent {...props} isMobileDrawer={false} />
      </aside>

      {/* Выдвижная боковая шторка на телефоне (< 768px) — закрывается по нажатию на тёмную область справа */}
      {isMobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <aside className="w-72 max-w-[82vw] h-full border-r border-[#2A2A2A] bg-[#181818] shrink-0">
            <SidebarContent
              {...props}
              isMobileDrawer={true}
              onCloseDrawer={onCloseMobile}
            />
          </aside>
          <div
            onClick={onCloseMobile}
            className="flex-1 bg-[#000000]/75"
            aria-hidden="true"
          />
        </div>
      )}
    </>
  );
}