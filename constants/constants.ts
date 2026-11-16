// App-wide constants and environment config.
//
// Values are read in this order:
//   1. Browser: window.__ENV__, written to /env.js by docker-entrypoint.sh when
//      the container starts — so one image can serve every environment.
//   2. SSR / build time / local dev: process.env (from .env), with the
//      defaults below.
// Safe on the server: nothing here touches window unless it exists.

declare global {
  interface Window {
    __ENV__?: Record<string, string>;
  }
}

// process.env must be read with literal keys: Next.js inlines NEXT_PUBLIC_*
// values at build time only when written out like this.
const buildTimeEnv: Record<string, string> = {
  NEXT_PUBLIC_APP_ENV: process.env.NEXT_PUBLIC_APP_ENV ?? "testing",
  NEXT_PUBLIC_GATEWAY_URL:
    process.env.NEXT_PUBLIC_GATEWAY_URL ?? "https://cloud-gateway.testing.sabay.com/graphql",
  NEXT_PUBLIC_S3_ENDPOINT: process.env.NEXT_PUBLIC_S3_ENDPOINT ?? "https://fsgw.sabay.test",
  NEXT_PUBLIC_CERTIFICATE: process.env.NEXT_PUBLIC_CERTIFICATE ?? "false",
  // Feature flags — disabled by default, set to "true" to enable.
  NEXT_PUBLIC_ENABLE_CREATE_BUCKET: process.env.NEXT_PUBLIC_ENABLE_CREATE_BUCKET ?? "false",
  NEXT_PUBLIC_ENABLE_BUCKET_ACL_TOGGLE: process.env.NEXT_PUBLIC_ENABLE_BUCKET_ACL_TOGGLE ?? "false",
  NEXT_PUBLIC_ENABLE_DELETE_BUCKET: process.env.NEXT_PUBLIC_ENABLE_DELETE_BUCKET ?? "false",
};

function getEnv(key: string): string {
  if (typeof window !== "undefined" && window.__ENV__?.[key]) {
    return window.__ENV__[key];
  }
  return buildTimeEnv[key] ?? "";
}

/**
 * The deployment environment. Picks the Keycloak adapter config:
 * "production" → /keycloak.json, anything else → /keycloak-{env}.json.
 */
export const env = getEnv("NEXT_PUBLIC_APP_ENV");

/** Sent as the "service-code" header on gateway requests. */
export const SERVICE_CODE_HEADER = "cloud_user";

export const Constants = {
  GATEWAY_GQL_URL: getEnv("NEXT_PUBLIC_GATEWAY_URL"),
  S3_ENDPOINT: getEnv("NEXT_PUBLIC_S3_ENDPOINT"),
  /** Verify the S3 endpoint's TLS certificate. */
  CERTIFICATE: getEnv("NEXT_PUBLIC_CERTIFICATE") === "true",
  ENABLE_CREATE_BUCKET: getEnv("NEXT_PUBLIC_ENABLE_CREATE_BUCKET") === "true",
  ENABLE_BUCKET_ACL_TOGGLE: getEnv("NEXT_PUBLIC_ENABLE_BUCKET_ACL_TOGGLE") === "true",
  ENABLE_DELETE_BUCKET: getEnv("NEXT_PUBLIC_ENABLE_DELETE_BUCKET") === "true",
};
