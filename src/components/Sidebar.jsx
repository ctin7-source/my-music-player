import React from "react";
import {
  Music,
  Heart,
  RefreshCw,
  Users,
  User,
  LogOut,
  LogIn,
  X,
} from "lucide-react";

function SidebarContent({
  activeView,
  onSelectView,
  myCount,
  likedCount,
  friends,
  currentUserName,
  currentUserEmail,
  needsDriveReauth,
  isReauthingDrive,
  onReauthDrive,
  onRefresh,
  onLogout,
  isLoading,
  isMobileDrawer,
  onCloseDrawer,
}) {
  const isMyActive = activeView.type === "my";
  const isLikedActive = activeView.type === "liked";

  const handleSelect = (view) => {
    onSelectView(view);
    if (isMobileDrawer && onCloseDrawer) {
      onCloseDrawer();
    }
  };

  return (
    <div className="flex flex-col justify-between h-full bg-[#181818] text-[#F5F5F5]">
      <div className="flex flex-col min-h-0 flex-1">
        {/* Шапка выдвижной шторки (только на мобильном) */}
        {isMobileDrawer && (
          <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-[#2A2A2A] bg-[#0F0F0F] shrink-0">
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

        {/* Вкладки: Мои треки и Любимое */}
        <nav className="flex flex-col shrink-0">
          <button
            type="button"
            onClick={() => handleSelect({ type: "my" })}
            className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium border-b border-[#2A2A2A] transition-colors ${
              isMyActive
                ? "bg-[#0F0F0F] text-[#FFFFFF]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Music size={16} strokeWidth={1.75} className="shrink-0" />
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
                ? "bg-[#0F0F0F] text-[#FFFFFF]"
                : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Heart size={16} strokeWidth={1.75} className="shrink-0" />
              <span className="truncate">Любимое</span>
            </span>
            <span className="text-xs text-[#8A8A8A] tabular-nums">
              {likedCount}
            </span>
          </button>
        </nav>

        <div className="flex-1 min-h-0" />

        {/* Компактный блок «Друзья» над кнопкой «Обновить список» */}
        <div className="border-t border-[#2A2A2A] flex flex-col max-h-60 shrink-0">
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
                        ? "bg-[#0F0F0F] text-[#FFFFFF] font-medium"
                        : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
                    }`}
                  >
                    <span className="flex items-center gap-2 min-w-0">
                      <User size={13} strokeWidth={1.75} className="shrink-0" />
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

      {/* Нижняя техническая панель */}
      <div className="flex flex-col border-t border-[#2A2A2A] shrink-0">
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
            className="flex items-center gap-2.5 px-4 py-3 text-xs text-[#FFFFFF] bg-[#0F0F0F] hover:bg-[#202020] border-b border-[#2A2A2A] transition-colors"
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
