import { createContext, useContext, useState, useEffect, useCallback } from "react";
import { API } from "../config";

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [user, setUser]   = useState(null);
  const [token, setToken] = useState(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    try {
      const stored = localStorage.getItem("gco_token");
      const storedUser = localStorage.getItem("gco_user");
      if (stored && storedUser) {
        const parsed = JSON.parse(storedUser);
        if (parsed && typeof parsed === "object") {
          setToken(stored);
          setUser(parsed);
        } else {
          localStorage.removeItem("gco_token");
          localStorage.removeItem("gco_user");
        }
      }
    } catch {
      localStorage.removeItem("gco_token");
      localStorage.removeItem("gco_user");
    }
    setReady(true);
  }, []);

  const login = useCallback((tokenVal, userVal) => {
    localStorage.setItem("gco_token", tokenVal);
    localStorage.setItem("gco_user", JSON.stringify(userVal));
    setToken(tokenVal);
    setUser(userVal);
    setReady(true);
  }, []);

  const logout = useCallback(() => {
    const activeToken = token || (() => {
      try { return localStorage.getItem("gco_token"); } catch { return null; }
    })();
    localStorage.removeItem("gco_token");
    localStorage.removeItem("gco_user");
    setToken(null);
    setUser(null);
    if (activeToken && typeof fetch === "function") {
      try {
        fetch(`${API}/auth/logout`, {
          method: "POST",
          headers: { Authorization: `Bearer ${activeToken}` },
        }).catch(() => {});
      } catch {
        /* best-effort server revocation */
      }
    }
  }, [token]);

  const isAdmin = user?.role === "admin";

  const authHeader = token ? { Authorization: `Bearer ${token}` } : {};

  return (
    <AuthContext.Provider value={{ user, token, login, logout, isAdmin, ready, authHeader }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
