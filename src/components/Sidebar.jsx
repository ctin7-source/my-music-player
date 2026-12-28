import React, { useState } from "react";
import {
  Music,
  Heart,
  RefreshCw,
  Users,
  User,
  LogOut,
  LogIn,
  X,
  ArrowLeftRight,
  Waves,
  Volume2,
  VolumeX,
  Trash2,
} from "lucide-react";

function SidebarContent({
  activeView = { type: "my" },
  onSelectView,
  myCount = 0,
  likedCount = 0,
  yandexWaveCount = 0,
  yandexLikesCount = 0,
  deletedCount = 0,
  friends = [],
  currentUserName,
  currentUserEmail,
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

  const isMuted = !Number.isFinite(volume) ? false : volume === 0;
  const isMyActive = activeView.type === "my";
  const isLikedActive = activeView.type === "liked";
  const isYandexWaveActive = activeView.type === "yandex_wave";
  const isYandexLikesActive = activeView.type === "yandex_likes";
  const isDeletedActive = activeView.type === "deleted";

  const handleSelect = (view) => {
    onSelectView(view);
    if (isMobileDrawer && onCloseDrawer) {
      onCloseDrawer();
    }
  };

  return (
    <div className="flex flex-col justify-between h-full bg-[#181818] text-[#F5F5F5]">
      <div className="flex flex-col min-h-0 flex-1 overflow-y-auto">
        {/* Шапка выдвижной шторки (только на мобильном) */}
        {isMobileDrawer && (
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#2A2A2A] bg-[#121212] shrink-0">
            <div className="min-w-0">
              <div className="text-sm font-semibold text-[#FFFFFF] truncate">
                {currentUserName || "Профиль"}
              </div>
              {currentUserEmail && (
                <div className="text-[11px] text-[#8A8A8A] truncate">
                  {currentUserEmail}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onCloseDrawer}
              aria-label="Закрыть меню"
              className="p-1.5 bg-[#181818] border border-[#2A2A2A] text-[#F5F5F5] hover:bg-[#202020] shrink-0"
            >
              <X size={16} strokeWidth={1.75} />
            </button>
          </div>
        )}

        {/* Основные вкладки: Мои треки (YouTube/ручные) и Любимое */}
        <nav className="flex flex-col shrink-0">
          <button
            type="button"
            onClick={() => handleSelect({ type: "my" })}
            className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium border-b border-[#2A2A2A] transition-colors ${
              isMyActive
                ? "bg-[#121212] text-[#FFFFFF] border-l-2 border-l-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Music
                size={16}
                strokeWidth={1.75}
                className={isMyActive ? "text-[#FFCC00] shrink-0" : "shrink-0"}
              />
              <span className="truncate">Мои треки</span>
            </span>
            <span className="text-xs text-[#8A8A8A] tabular-nums">
              {myCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSelect({ type: "liked" })}
            className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium border-b border-[#2A2A2A] transition-colors ${
              isLikedActive
                ? "bg-[#121212] text-[#FFFFFF] border-l-2 border-l-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Heart
                size={16}
                strokeWidth={1.75}
                className={
                  isLikedActive ? "text-[#FFCC00] shrink-0" : "shrink-0"
                }
              />
              <span className="truncate">Любимое</span>
            </span>
            <span className="text-xs text-[#8A8A8A] tabular-nums">
              {likedCount}
            </span>
          </button>
        </nav>

        {/* Блок «ЯНДЕКС» под пунктом «Любимое» */}
        <div className="flex flex-col shrink-0 border-b border-[#2A2A2A]">
          <div className="flex items-center justify-between gap-2 px-4 py-2 text-[11px] font-semibold uppercase tracking-wider text-[#FFCC00] bg-[#151515] border-b border-[#2A2A2A]">
            <span>ЯНДЕКС</span>
          </div>

          <button
            type="button"
            onClick={() => handleSelect({ type: "yandex_wave" })}
            className={`flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium border-b border-[#2A2A2A] transition-colors ${
              isYandexWaveActive
                ? "bg-[#121212] text-[#FFFFFF] border-l-2 border-l-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Waves
                size={16}
                strokeWidth={1.75}
                className={
                  isYandexWaveActive ? "text-[#FFCC00] shrink-0" : "shrink-0"
                }
              />
              <span className="truncate">Моя волна</span>
            </span>
            <span className="text-xs text-[#8A8A8A] tabular-nums">
              {yandexWaveCount}
            </span>
          </button>

          <button
            type="button"
            onClick={() => handleSelect({ type: "yandex_likes" })}
            className={`flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium transition-colors ${
              isYandexLikesActive
                ? "bg-[#121212] text-[#FFFFFF] border-l-2 border-l-[#FFCC00]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Music
                size={16}
                strokeWidth={1.75}
                className={
                  isYandexLikesActive ? "text-[#FFCC00] shrink-0" : "shrink-0"
                }
              />
              <span className="truncate">Мои треки</span>
            </span>
            <span className="text-xs text-[#8A8A8A] tabular-nums">
              {yandexLikesCount}
            </span>
          </button>
        </div>

        {/* Раздел «Удалённое» (управление чёрным списком ignored_tracks) */}
        <button
          type="button"
          onClick={() => handleSelect({ type: "deleted" })}
          className={`flex items-center justify-between gap-3 px-4 py-3 text-sm font-medium border-b border-[#2A2A2A] shrink-0 transition-colors ${
            isDeletedActive
              ? "bg-[#121212] text-[#FFFFFF] border-l-2 border-l-[#FFCC00]"
              : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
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
          <span className="text-xs text-[#8A8A8A] tabular-nums">
            {deletedCount}
          </span>
        </button>

        <div className="flex-1 min-h-0" />

        {/* Компактный блок «Друзья» над нижней технической панелью */}
        <div className="border-t border-[#2A2A2A] flex flex-col max-h-56 shrink-0">
          <div className="flex items-center justify-between gap-2 px-4 py-2.5 text-[11px] uppercase tracking-wider text-[#8A8A8A] border-b border-[#2A2A2A]">
            <span className="flex items-center gap-2">
              <Users size={13} strokeWidth={1.75} />
              <span>Друзья</span>
            </span>
            <span className="tabular-nums">{friends.length}</span>
          </div>

          <div className="overflow-y-auto">
            {friends.length === 0 ? (
              <div className="px-4 py-3 text-xs text-[#666666]">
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
                    className={`w-full flex items-center justify-between gap-2 px-4 py-2.5 text-xs border-b border-[#2A2A2A] last:border-b-0 transition-colors text-left ${
                      isFriendActive
                        ? "bg-[#121212] text-[#FFFFFF] font-medium border-l-2 border-l-[#FFCC00]"
                        : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <User
                        size={13}
                        strokeWidth={1.75}
                        className={
                          isFriendActive
                            ? "text-[#FFCC00] shrink-0"
                            : "shrink-0"
                        }
                      />
                      <span className="truncate">{friend.name}</span>
                    </span>
                    <span className="text-[11px] text-[#8A8A8A] tabular-nums shrink-0">
                      {friend.count}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* Нижняя техническая панель: Синхронизация ⇄ + Звук, Обновить список, Выйти */}
      <div className="flex flex-col border-t border-[#2A2A2A] shrink-0">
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

        <button
          type="button"
          onClick={() => {
            if (isMobileDrawer && onCloseDrawer) onCloseDrawer();
            onLogout();
          }}
          title={currentUserName ? `Выйти (${currentUserName})` : "Выйти"}
          className="flex items-center gap-2.5 px-4 py-3 text-xs text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] transition-colors"
        >
          <LogOut size={14} className="shrink-0" />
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
      <aside className="hidden md:flex flex-col w-56 border-r border-[#2A2A2A] bg-[#181818] shrink-0">
        <SidebarContent {...props} isMobileDrawer={false} />
      </aside>

      {/* Выдвижная боковая шторка на телефоне (< 768px) */}
      {isMobileOpen && (
        <div className="fixed inset-0 z-40 flex md:hidden">
          <aside className="w-72 max-w-[85vw] h-full border-r border-[#2A2A2A] bg-[#181818] shrink-0">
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