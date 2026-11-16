/**
 * Keycloak sign-in, browser only.
 *
 * Keycloak is used only to sign in. The tokens it hands back live in localStorage
 * ("token", "refreshToken"), shared by every tab, and are used until they expire
 * or the API rejects them. There is no refresh: the user signs in again.
 */
import Cookies from "js-cookie";
import { jwtDecode, type JwtPayload } from "jwt-decode";
import { loadKeycloakConfig, oidcEndpoint } from "./config";

const TOKEN_KEY = "token";
const REFRESH_TOKEN_KEY = "refreshToken";
const KEPT_COOKIES = ["sidebar_state"];

export type UserInfo = {
  sub: string;
  email?: string;
  name?: string;
  preferred_username?: string;
  [claim: string]: unknown;
};

export type UserInfoResult =
  | { status: "valid"; user: UserInfo }
  | { status: "invalid"; statusCode: number }
  | { status: "error"; error: unknown };

const decode = (token: string | null): JwtPayload | null => {
  if (!token) return null;
  try {
    return jwtDecode<JwtPayload>(token);
  } catch {
    return null;
  }
};

const getToken = (): string | null => localStorage.getItem(TOKEN_KEY);
const getRefreshToken = (): string | null => localStorage.getItem(REFRESH_TOKEN_KEY);
const isLoggedIn = (): boolean => !!getToken();

/** Missing, unreadable, or past its `exp` all count as expired. */
const isTokenExpired = (token: string | null = getToken()): boolean => {
  const exp = decode(token)?.exp;
  return !exp || exp * 1000 <= Date.now();
};

const removeTokens = (): void => {
  localStorage.removeItem(TOKEN_KEY);
  localStorage.removeItem(REFRESH_TOKEN_KEY);
};

/** Returns false when Keycloak is redirecting to its login page. */
const signIn = async (): Promise<boolean> => {
  const cfg = await loadKeycloakConfig();
  const { default: Keycloak } = await import("keycloak-js");

  const kc = new Keycloak({ url: cfg["auth-server-url"], realm: cfg.realm, clientId: cfg.resource });
  const ok = await kc.init({ onLoad: "login-required", pkceMethod: "S256", checkLoginIframe: false });
  if (!ok || !kc.token || !kc.refreshToken) {
    await kc.login();
    return false;
  }

  localStorage.setItem(TOKEN_KEY, kc.token);
  localStorage.setItem(REFRESH_TOKEN_KEY, kc.refreshToken);
  return true;
};

let watchingOtherTabs = false;

/** Follows a logout or account switch made in another tab. */
const watchOtherTabs = (): void => {
  if (watchingOtherTabs) return;
  watchingOtherTabs = true;

  const currentSub = decode(getToken())?.sub;
  window.addEventListener("storage", (e) => {
    if (e.key !== TOKEN_KEY && e.key !== null) return;
    if (decode(getToken())?.sub !== currentSub) {
      // A full page load on purpose: drops this tab's in-memory session and cache.
      // eslint-disable-next-line @next/next/no-location-assign-relative-destination
      window.location.href = "/";
    }
  });
};

/**
 * Runs once per page load. Calls onAuthenticated when a usable token is stored;
 * does nothing more while a redirect to Keycloak is in progress.
 */
const initKeycloak = async (
  onAuthenticated: () => void,
  onError?: (error: unknown) => void
): Promise<void> => {
  try {
    if (isTokenExpired()) {
      removeTokens();
      if (!(await signIn())) return;
    }
    watchOtherTabs();
    onAuthenticated();
  } catch (error) {
    console.error("[auth] Keycloak sign-in failed:", error);
    onError?.(error);
  }
};

/** Asks Keycloak whether the token is still good. Network errors and 5xx are "error", never "invalid". */
const getUserInfo = async (token: string | null = getToken()): Promise<UserInfoResult> => {
  if (!token) return { status: "invalid", statusCode: 401 };
  try {
    const cfg = await loadKeycloakConfig();
    const res = await fetch(oidcEndpoint(cfg, "userinfo"), {
      headers: { Authorization: `Bearer ${token}` },
      cache: "no-store",
    });
    if (res.ok) return { status: "valid", user: (await res.json()) as UserInfo };
    if (res.status === 401 || res.status === 403) return { status: "invalid", statusCode: res.status };
    return { status: "error", error: new Error(`userinfo returned HTTP ${res.status}`) };
  } catch (error) {
    return { status: "error", error };
  }
};

const clearAllStorage = (): void => {
  for (const name of Object.keys(Cookies.get())) {
    if (KEPT_COOKIES.includes(name)) continue;
    Cookies.remove(name, { path: "/" });
    Cookies.remove(name);
  }
  removeTokens();
  sessionStorage.clear();
  // A full page load on purpose: nothing from the old session survives in
  // memory, and landing on "/" is where a new sign-in starts.
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  window.location.href = "/";
};

/** Ends the Keycloak session (when `notifyServer`), then the local one. */
const doLogout = async (notifyServer = true): Promise<void> => {
  try {
    if (notifyServer) {
      const cfg = await loadKeycloakConfig();
      await fetch(oidcEndpoint(cfg, "logout"), {
        method: "POST",
        cache: "no-store",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: cfg.resource,
          refresh_token: getRefreshToken() ?? "",
        }),
      });
    }
  } catch (err) {
    // The local session is cleared either way.
    console.error("[auth] Logout error:", err);
  } finally {
    clearAllStorage();
  }
};

export const UserService = {
  getToken,
  getRefreshToken,
  isLoggedIn,
  isTokenExpired,
  signIn,
  initKeycloak,
  getUserInfo,
  doLogout,
  clearAllStorage,
};
