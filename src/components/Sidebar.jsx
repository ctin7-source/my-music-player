import React from "react";
import { Music, Heart, HardDrive, RefreshCw } from "lucide-react";

export default function Sidebar({
  activeTab,
  onSelectTab,
  totalCount,
  likedCount,
  isDriveConnected,
  onConnectDrive,
  onRefresh,
  isLoading,
}) {
  return (
    <aside className="flex md:flex-col justify-between bg-[#181818] border-b md:border-b-0 md:border-r border-[#2A2A2A] md:w-56 shrink-0">
      {/* Вкладки: ровно две — Общее и Любимое */}
      <nav className="flex md:flex-col flex-1">
        <button
          type="button"
          onClick={() => onSelectTab("all")}
          className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium border-r md:border-r-0 md:border-b border-[#2A2A2A] flex-1 md:flex-none transition-colors ${
            activeTab === "all"
              ? "bg-[#0F0F0F] text-[#FFFFFF]"
              : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Music size={16} strokeWidth={1.75} />
            <span>Общее</span>
          </span>
          <span className="text-xs text-[#8A8A8A] tabular-nums">{totalCount}</span>
        </button>

        <button
          type="button"
          onClick={() => onSelectTab("liked")}
          className={`flex items-center justify-between gap-3 px-4 py-3.5 text-sm font-medium md:border-b border-[#2A2A2A] flex-1 md:flex-none transition-colors ${
            activeTab === "liked"
              ? "bg-[#0F0F0F] text-[#FFFFFF]"
              : "bg-[#181818] text-[#8A8A8A] hover:text-[#F5F5F5] hover:bg-[#202020]"
          }`}
        >
          <span className="flex items-center gap-2.5">
            <Heart size={16} strokeWidth={1.75} />
            <span>Любимое</span>
          </span>
          <span className="text-xs text-[#8A8A8A] tabular-nums">{likedCount}</span>
        </button>
      </nav>

      {/* Нижняя техническая панель в левой колонке */}
      <div className="hidden md:flex flex-col border-t border-[#2A2A2A]">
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
          onClick={onConnectDrive}
          className="flex items-center gap-2.5 px-4 py-3 text-xs text-left hover:bg-[#202020] transition-colors"
        >
          <HardDrive
            size={14}
            className={isDriveConnected ? "text-[#F5F5F5]" : "text-[#8A8A8A]"}
          />
          <span className={isDriveConnected ? "text-[#F5F5F5]" : "text-[#8A8A8A]"}>
            {isDriveConnected ? "Google Диск подключён" : "Подключить Google Диск"}
          </span>
        </button>
      </div>
    </aside>
  );
}
