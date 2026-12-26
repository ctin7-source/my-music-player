import React from "react";
import { Music, Heart, RefreshCw, Users, User, LogOut } from "lucide-react";

export default function Sidebar({
  activeView, // { type: "my" } | { type: "liked" } | { type: "friend", email, name }
  onSelectView,
  myCount,
  likedCount,
  friends, // [{ email, name, count }]
  currentUserName,
  onRefresh,
  onLogout,
  isLoading,
}) {
  const isMyActive = activeView.type === "my";
  const isLikedActive = activeView.type === "liked";

  return (
    <aside className="flex flex-col justify-between bg-[#181818] border-b md:border-b-0 md:border-r border-[#2A2A2A] md:w-56 shrink-0">
      {/* Верхняя часть: вкладки «Мои треки» и «Любимое» */}
      <nav className="flex md:flex-col">
        <button
          type="button"
          onClick={() => onSelectView({ type: "my" })}
          className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium border-r md:border-r-0 md:border-b border-[#2A2A2A] flex-1 md:flex-none transition-colors ${
            isMyActive
              ? "bg-[#0F0F0F] text-[#FFFFFF]"
              : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
          }`}
        >
          <span className="flex items-center gap-2.5 truncate">
            <Music size={16} strokeWidth={1.75} className="shrink-0" />
            <span className="truncate">Мои треки</span>
          </span>
          <span className="text-xs text-[#8A8A8A] tabular-nums">{myCount}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelectView({ type: "liked" })}
          className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium md:border-b border-[#2A2A2A] flex-1 md:flex-none transition-colors ${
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

      {/* Мобильная полоса «Друзья» и кнопки обновления/выхода (только на узком экране) */}
      <div className="flex md:hidden items-center justify-between border-t border-[#2A2A2A] bg-[#181818]">
        <div className="flex items-center overflow-x-auto flex-1 min-w-0">
          <span className="px-3 py-2 text-[11px] uppercase tracking-wider text-[#8A8A8A] shrink-0">
            Друзья
          </span>
          {friends.length === 0 ? (
            <span className="px-2 py-2 text-xs text-[#666666] shrink-0">—</span>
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
                    onSelectView({
                      type: "friend",
                      email: friend.email,
                      name: friend.name,
                    })
                  }
                  className={`px-3 py-2 text-xs border-l border-[#2A2A2A] shrink-0 transition-colors ${
                    isFriendActive
                      ? "bg-[#0F0F0F] text-[#FFFFFF] font-medium"
                      : "text-[#8A8A8A] hover:text-[#F5F5F5]"
                  }`}
                >
                  {friend.name}
                </button>
              );
            })
          )}
        </div>
        <button
          type="button"
          onClick={onRefresh}
          disabled={isLoading}
          aria-label="Обновить список"
          className="p-2.5 border-l border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] shrink-0"
        >
          <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />
        </button>
        <button
          type="button"
          onClick={onLogout}
          aria-label="Выйти"
          className="p-2.5 border-l border-[#2A2A2A] text-[#8A8A8A] hover:text-[#FFFFFF] shrink-0"
        >
          <LogOut size={14} />
        </button>
      </div>

      {/* Нижняя часть на ПК: блок «Друзья» над «Обновить список» и «Выйти» */}
      <div className="hidden md:flex flex-col min-h-0">
        {/* Компактный блок «Друзья» */}
        <div className="border-t border-[#2A2A2A] flex flex-col max-h-56">
          <div className="flex items-center gap-2 px-4 py-2.5 text-[11px] uppercase tracking-wider text-[#8A8A8A] border-b border-[#2A2A2A]">
            <Users size={13} strokeWidth={1.75} />
            <span>Друзья</span>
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
                      onSelectView({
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

        {/* Технические кнопки в самом низу */}
        <div className="flex flex-col border-t border-[#2A2A2A]">
          <button
            type="button"
            onClick={onRefresh}
            disabled={isLoading}
            className="flex items-center gap-2.5 px-4 py-3 text-xs text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020] border-b border-[#2A2A2A] transition-colors"
          >
            <RefreshCw size={14} className={isLoading ? "animate-spin" : ""} />
            <span>Обновить список</span>
          </button>

          <button
            type="button"
            onClick={onLogout}
            title={currentUserName ? `Выйти (${currentUserName})` : "Выйти"}
            className="flex items-center justify-between gap-2 px-4 py-3 text-xs text-[#8A8A8A] hover:text-[#FFFFFF] hover:bg-[#202020] transition-colors"
          >
            <span className="flex items-center gap-2.5 min-w-0">
              <LogOut size={14} className="shrink-0" />
              <span className="truncate">
                Выйти{currentUserName ? ` · ${currentUserName}` : ""}
              </span>
            </span>
          </button>
        </div>
      </div>
    </aside>
  );
}
