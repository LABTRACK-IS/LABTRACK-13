import React, { createContext, useContext, useState } from 'react';

export interface AuthContextType {
  user: any;
  token: string | null;
  isAuthenticated: boolean;
  login: (user: any, token?: string) => void;
  setSession: (user: any, token?: string) => void;
  updateUser: (user: any) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<any>(() => {
    try {
      const rawUser = sessionStorage.getItem("labtrack_user");
      return rawUser ? JSON.parse(rawUser) : null;
    } catch {
      return null;
    }
  });
  const [token, setToken] = useState<string | null>(() => {
    try {
      return sessionStorage.getItem("labtrack_token");
    } catch {
      return null;
    }
  });

  const setSession = (u: any, t?: string) => {
    setUser(u);
    if (t) setToken(t);
    sessionStorage.setItem("labtrack_user", JSON.stringify(u));
    if (t) sessionStorage.setItem("labtrack_token", t);
  };

  const login = (u: any, t?: string) => {
    setSession(u, t);
  };

  const logout = () => {
    const roleLower = String(user?.role || '').toLowerCase();
    setUser(null);
    setToken(null);
    sessionStorage.removeItem("labtrack_user");
    sessionStorage.removeItem("labtrack_token");
    sessionStorage.removeItem("labtrack_pin_verified");
    localStorage.removeItem("labtrack_user");
    localStorage.removeItem("labtrack_token");
    if (roleLower.includes('instructor') || roleLower.includes('teacher')) {
      localStorage.removeItem("labtrack_portal_session_instructor");
    } else if (roleLower.includes('admin') || roleLower.includes('tech')) {
      localStorage.removeItem("labtrack_portal_session_admin");
    } else {
      localStorage.removeItem("labtrack_portal_session_admin");
      localStorage.removeItem("labtrack_portal_session_instructor");
    }
    window.dispatchEvent(new Event("labtrack-auth-updated"));
  };

  const updateUser = (u: any) => {
    setUser(u);
    sessionStorage.setItem("labtrack_user", JSON.stringify(u));
    try {
      const roleLower = String(u?.role || '').toLowerCase();
      const key =
        roleLower.includes('instructor') || roleLower.includes('teacher')
          ? 'labtrack_portal_session_instructor'
          : 'labtrack_portal_session_admin';
      const existing = localStorage.getItem(key);
      if (existing) {
        const parsed = JSON.parse(existing);
        localStorage.setItem(key, JSON.stringify({ ...parsed, userStr: JSON.stringify(u) }));
      }
    } catch {}
  };

  return (
    <AuthContext.Provider value={{ user, token, isAuthenticated: !!token || !!user, login, setSession, updateUser, logout }}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
};

export const useAuthContext = useAuth;

export default AuthContext;