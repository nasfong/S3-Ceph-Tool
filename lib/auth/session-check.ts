/**
 * An API error that looks like an auth failure does not log the user out by
 * itself: Keycloak is asked first, and only a rejected token ends the session.
 */
import { UserService } from "./auth";

export type ApiErrorInfo = {
  statusCode?: number;
  code?: string;
  message?: string;
};

const AUTH_CODES = new Set([
  "UNAUTHENTICATED",
  "UNAUTHORIZED",
  "INVALID_TOKEN",
  "TOKEN_EXPIRED",
  "EXPIRED_TOKEN",
  "JWT_EXPIRED",
]);

const AUTH_MESSAGE =
  /unauthori[sz]ed|unauthenticated|not\s+authenticated|authori[sz]ation\s+missing|invalid\s+token|token\s+(is\s+)?(expired|invalid)|jwt\s+expired|session\s+expired/i;

// The gateway's FORBIDDEN "Not allowed." is a permission answer for one
// service, not a session problem.
const PERMISSION_MESSAGE = /^not\s+allowed\.?$/i;

/**
 * Same rules as the dashboard's Apollo error link: an HTTP 401; a FORBIDDEN
 * that isn't the "Not allowed." permission answer; an auth error code; or an
 * auth-sounding message.
 */
export const looksLikeAuthError = ({ statusCode, code, message = "" }: ApiErrorInfo): boolean => {
  if (statusCode !== undefined) return statusCode === 401;

  const normalizedCode = (code ?? "").toUpperCase();
  if (normalizedCode === "FORBIDDEN") return !PERMISSION_MESSAGE.test(message.trim());
  return AUTH_CODES.has(normalizedCode) || AUTH_MESSAGE.test(message);
};

// Several requests fail together when a session ends; they share one check.
let inFlight: Promise<void> | null = null;

const checkSession = (): Promise<void> =>
  (inFlight ??= (async () => {
    const result = await UserService.getUserInfo();
    if (result.status === "invalid") await UserService.doLogout();
  })().finally(() => {
    inFlight = null;
  }));

/** Logs out only when Keycloak says the token is invalid; otherwise the error stands. */
export const handleApiErrors = async (errors: ApiErrorInfo[]): Promise<void> => {
  if (errors.some(looksLikeAuthError)) await checkSession();
};
