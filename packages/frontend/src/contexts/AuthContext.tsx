import { api, apiEvents, ApiError } from "@/api/client";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { useNavigate } from "react-router-dom";
import { auth } from "@/utils/auth";

interface User {
  id: string;
  email: string;
  username: string;
  role: string;
}

interface AuthContextType {
  user: User | null;
  isLoading: boolean;
  login: (token: string, userData: User) => void;
  logout: () => void;
}

const AuthContext = createContext<AuthContextType | null>(null);

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error("useAuth must be used within an AuthProvider");
  }
  return context;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    let cancelled = false;

    async function loadUser() {
      const token = auth.getToken();
      if (!token) {
        setIsLoading(false);
        return;
      }

      try {
        const data = await api.auth.me(token);
        if (!cancelled) setUser(data.user);
      } catch (error) {
        // Only forget the token if it was rejected. A network error or server
        // error doesn't mean the token is invalid.
        if (
          error instanceof ApiError &&
          (error.status === 401 || error.status === 403)
        ) {
          auth.removeToken();
        }
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }

    loadUser();

    return () => {
      cancelled = true;
    };
  }, []);

  // If any request finds the token has been rejected (e.g. it expired), the
  // user is no longer logged in. (The API client removes the token.)
  useEffect(
    () =>
      apiEvents.onUnauthorized(() => {
        setUser(null);
      }),
    []
  );

  const login = useCallback((token: string, userData: User) => {
    auth.setToken(token);
    setUser(userData);
  }, []);

  const logout = useCallback(() => {
    auth.removeToken();
    setUser(null);
    navigate("/login");
  }, [navigate]);

  const value = useMemo(
    () => ({ user, isLoading, login, logout }),
    [user, isLoading, login, logout]
  );

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}
