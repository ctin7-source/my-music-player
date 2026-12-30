import React from "react";
import { Lock, LogIn, LogOut, Music } from "lucide-react";

export default function AuthScreen({
  status, // "checking" | "unauthenticated" | "denied"
  userEmail,
  error,
  isAuthenticating,
  onLogin,
  onGuestLogin,
  onLogout,
}) {
  return (
    <div className="h-full w-full bg-[#0F0F0F] text-[#F5F5F5] flex items-center justify-center p-4">
      <div className="w-full max-w-sm bg-[#181818] border border-[#2A2A2A] p-6">
        {status === "checking" && (
          <div className="space-y-3 text-center py-4">
            <div className="w-10 h-10 mx-auto bg-[#0F0F0F] border border-[#2A2A2A] flex items-center justify-center">
              <Music size={18} strokeWidth={1.75} className="text-[#F5F5F5]" />
            </div>
            <div className="text-sm text-[#8A8A8A]">Проверка доступа...</div>
          </div>
        )}

        {status === "unauthenticated" && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-[#0F0F0F] border border-[#2A2A2A] flex items-center justify-center shrink-0">
                <Music size={18} strokeWidth={1.75} className="text-[#FFFFFF]" />
              </div>
              <div>
                <h1 className="text-base font-semibold text-[#FFFFFF]">
                  MyMusicPlayer
                </h1>
                <p className="text-xs text-[#8A8A8A]">
                  Личная библиотека · вход по приглашению
                </p>
              </div>
            </div>

            {error && (
              <div className="p-3 bg-[#0F0F0F] border border-[#2A2A2A] text-xs text-[#F5F5F5]">
                {error}
              </div>
            )}

            <button
              type="button"
              onClick={onLogin}
              disabled={isAuthenticating}
              className="w-full flex items-center justify-center gap-2.5 px-4 py-3 bg-[#FFFFFF] text-[#0F0F0F] text-sm font-medium hover:bg-[#E0E0E0] disabled:opacity-50 transition-colors"
            >
              <LogIn size={16} strokeWidth={2} />
              <span>
                {isAuthenticating ? "Подключение..." : "Войти через Google"}
              </span>
            </button>
            <button type="button" onClick={onGuestLogin} disabled={isAuthenticating} className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0F0F0F] border border-[#2A2A2A] text-[#F5F5F5] text-sm font-medium hover:bg-[#222222] disabled:opacity-50 transition-colors"><span>Слушать как гость (без изменений)</span></button>
          </div>
        )}

        {status === "denied" && (
          <div className="space-y-5">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 bg-[#0F0F0F] border border-[#2A2A2A] flex items-center justify-center shrink-0">
                <Lock size={18} strokeWidth={1.75} className="text-[#F5F5F5]" />
              </div>
              <div className="min-w-0">
                <h1 className="text-base font-semibold text-[#FFFFFF]">
                  Доступ ограничен
                </h1>
                {userEmail && (
                  <p className="text-xs text-[#8A8A8A] truncate">{userEmail}</p>
                )}
              </div>
            </div>

            <p className="text-sm text-[#F5F5F5] leading-relaxed border-t border-[#2A2A2A] pt-4">
              Доступ закрыт. Попросите владельца добавить вашу почту в список
              друзей
            </p>


            <button type="button" onClick={onGuestLogin} disabled={isAuthenticating} className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0F0F0F] border border-[#2A2A2A] text-[#F5F5F5] text-sm font-medium hover:bg-[#222222] disabled:opacity-50 transition-colors"><span>Слушать как гость (без изменений)</span></button>
            <button
              type="button"
              onClick={onLogout}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 bg-[#0F0F0F] border border-[#2A2A2A] text-[#F5F5F5] text-sm font-medium hover:bg-[#202020] hover:text-[#FFFFFF] transition-colors"
            >
              <LogOut size={15} strokeWidth={1.75} />
              <span>Выйти</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
