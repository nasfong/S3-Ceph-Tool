import { env } from "@/constants/constants";

/** The keys we use from the Keycloak adapter JSON; the rest are ignored. */
export type KeycloakAdapterConfig = {
  "auth-server-url": string;
  realm: string;
  resource: string;
};

const configFile = (): string =>
  env === "production" ? "keycloak.json" : `keycloak-${env}.json`;

let configRequest: Promise<KeycloakAdapterConfig> | null = null;

/** Fetched once per page load; a failed fetch is retried on the next call. */
export const loadKeycloakConfig = (): Promise<KeycloakAdapterConfig> =>
  (configRequest ??= fetch(`/${configFile()}?t=${Date.now()}`)
    .then(async (res) => {
      if (!res.ok) throw new Error(`Failed to load /${configFile()} (HTTP ${res.status})`);
      return (await res.json()) as KeycloakAdapterConfig;
    })
    .catch((error) => {
      configRequest = null;
      throw error;
    }));

export const oidcEndpoint = (cfg: KeycloakAdapterConfig, endpoint: string): string =>
  `${cfg["auth-server-url"].replace(/\/+$/, "")}/realms/${cfg.realm}/protocol/openid-connect/${endpoint}`;
