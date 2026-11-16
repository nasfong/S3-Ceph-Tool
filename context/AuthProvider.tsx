"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { UserService } from "@/lib/auth/auth";
import type { S3UserDetail } from "@/lib/graphql-s3";
import { s3Keys, useS3UserDetail } from "@/lib/s3-api";
import { clearSession, loadCredentials } from "@/lib/session";
import { Constants } from "@/constants/constants";
import type { AuthMode, S3Credentials } from "@/lib/types";
import { AuthError, FullScreenSpinner, NoS3Account } from "@/app/components/auth/AuthScreens";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AuthContextType {
  mode: AuthMode;
  credentials: S3Credentials;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

const credentialsFromUserDetail = (detail: S3UserDetail): S3Credentials => ({
  accessKey: detail.accessKey,
  secretKey: detail.secretKey,
  endpoint: Constants.S3_ENDPOINT || "",
  rejectUnauthorized: Constants.CERTIFICATE,
});

// ─── Keycloak sign-in: once per page load ─────────────────────────────────────
// Module-level, so StrictMode's double effect and a gate that unmounts and
// remounts never start a second sign-in.

let authReady = false;
let authStart: Promise<void> | null = null;

const startAuth = () =>
  (authStart ??= new Promise<void>((resolve, reject) =>
    UserService.initKeycloak(
      () => {
        authReady = true;
        resolve();
      },
      (error) => {
        authStart = null;
        reject(error);
      }
    )
  ));

// ─── Access-key session (sessionStorage) ──────────────────────────────────────
// Read through useSyncExternalStore: null while server-rendering and hydrating
// (storage can't be read there), then whether this tab signed in with keys.

const noSubscription = () => () => {};
const hasAccessKeySession = () => loadCredentials() !== null;
const unknownOnServer = () => null;

// ─── Gate ─────────────────────────────────────────────────────────────────────

/**
 * Wraps protected routes only. Nothing inside renders until the user is signed
 * in, either with S3 access keys (this tab) or through Keycloak.
 */
export function AuthGate({ children }: { children: ReactNode }) {
  const router = useRouter();
  const queryClient = useQueryClient();

  const accessKeyMode = useSyncExternalStore(noSubscription, hasAccessKeySession, unknownOnServer);
  // Set while an access-key logout navigates away, so the now-empty
  // sessionStorage isn't mistaken for "start a Keycloak sign-in".
  const [signingOut, setSigningOut] = useState(false);

  const [keycloakReady, setKeycloakReady] = useState(authReady);
  const [keycloakFailed, setKeycloakFailed] = useState(false);

  useEffect(() => {
    if (accessKeyMode !== false || signingOut || keycloakReady) return;
    let cancelled = false;
    startAuth().then(
      () => !cancelled && setKeycloakReady(true),
      () => !cancelled && setKeycloakFailed(true)
    );
    return () => {
      cancelled = true;
    };
  }, [accessKeyMode, signingOut, keycloakReady]);

  // One shared, cached request: StrictMode, remounts and client-side
  // navigation reuse it instead of asking the gateway again.
  const userDetail = useS3UserDetail(
    accessKeyMode === false && keycloakReady && !!UserService.getToken()
  );

  const accessKeyCredentials = useMemo(
    () => (accessKeyMode ? loadCredentials() : null),
    [accessKeyMode]
  );
  const keycloakCredentials = useMemo(
    () => (userDetail.data ? credentialsFromUserDetail(userDetail.data) : null),
    [userDetail.data]
  );

  const logout = useCallback(async () => {
    if (accessKeyMode) {
      // Access keys: stay in the app. Query keys don't include the credential,
      // so cached buckets/files must never outlive the session that fetched them.
      setSigningOut(true);
      clearSession();
      queryClient.clear();
      router.replace("/");
      return;
    }

    // The next user must never see this account (doLogout also reloads the page).
    queryClient.removeQueries({ queryKey: s3Keys.userDetail() });
    await UserService.doLogout();
  }, [accessKeyMode, queryClient, router]);

  // ── Access keys ──
  if (accessKeyMode === null || signingOut) return <FullScreenSpinner />;
  if (accessKeyMode && accessKeyCredentials) {
    return (
      <AuthContext.Provider value={{ mode: "credentials", credentials: accessKeyCredentials, logout }}>
        {children}
      </AuthContext.Provider>
    );
  }

  // ── Keycloak ──
  if (keycloakFailed || userDetail.isError) return <AuthError onLogout={logout} />;
  if (!keycloakReady || userDetail.isPending) return <FullScreenSpinner />;
  if (!keycloakCredentials) return <NoS3Account onLogout={logout} />;

  return (
    <AuthContext.Provider value={{ mode: "keycloak", credentials: keycloakCredentials, logout }}>
      {children}
    </AuthContext.Provider>
  );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthGate");
  }
  return context;
};
