import { randomInt } from 'node:crypto';

export type EmbeddedSignupEnv = Partial<Record<'META_APP_ID' | 'META_APP_SECRET' | 'META_EMBEDDED_SIGNUP_CONFIG_ID' | 'META_SOLUTION_ID' | 'META_GRAPH_API_VERSION' | 'META_EMBEDDED_SIGNUP_REGISTER_PHONE', string | undefined>>;

export type EmbeddedSignupSettings = {
  enabled: boolean;
  appId: string | null;
  configId: string | null;
  solutionId: string | null;
  graphApiVersion: string;
  registerPhone: boolean;
  missing: string[];
};

const clean = (value: string | undefined) => (value ?? '').trim() || null;

/**
 * Reads Embedded Signup settings from the environment. The flow is enabled only when the app ID,
 * app secret and Embedded Signup configuration ID are all present. A Multi-Partner Solution ID is
 * optional; when set, onboarded customers share the BSP partner's credit line.
 */
export function embeddedSignupSettings(env: EmbeddedSignupEnv): EmbeddedSignupSettings {
  const appId = clean(env.META_APP_ID);
  const configId = clean(env.META_EMBEDDED_SIGNUP_CONFIG_ID);
  const missing = [
    ...(appId ? [] : ['META_APP_ID']),
    ...(clean(env.META_APP_SECRET) ? [] : ['META_APP_SECRET']),
    ...(configId ? [] : ['META_EMBEDDED_SIGNUP_CONFIG_ID']),
  ];
  return {
    enabled: missing.length === 0,
    appId,
    configId,
    solutionId: clean(env.META_SOLUTION_ID),
    graphApiVersion: (clean(env.META_GRAPH_API_VERSION) ?? 'v23.0').replace(/^\/+/, ''),
    registerPhone: !['off', 'false', '0', 'no'].includes((env.META_EMBEDDED_SIGNUP_REGISTER_PHONE ?? '').trim().toLowerCase()),
    missing,
  };
}

/** Meta object IDs (WABA, phone number, business) are numeric strings. */
export function isMetaId(value: unknown): value is string {
  return typeof value === 'string' && /^\d{5,30}$/.test(value);
}

/** Turns a Graph API error body into a short message that is safe to show to a customer. */
export function metaErrorMessage(body: unknown, fallback: string): string {
  const error = body && typeof body === 'object' ? (body as { error?: { message?: unknown; error_user_msg?: unknown; error_user_title?: unknown } }).error : undefined;
  const text = [error?.error_user_msg, error?.message].find(value => typeof value === 'string' && value.trim());
  if (typeof text !== 'string') return fallback;
  // Never echo anything that looks like a credential back to the browser.
  return text.replace(/(access_token|client_secret|code)=[^&\s]+/gi, '$1=[hidden]').slice(0, 300);
}

/** Six-digit two-step verification PIN set when OkayChat registers a number for Cloud API. */
export function generateRegistrationPin(random: (min: number, max: number) => number = randomInt): string {
  return String(random(0, 1_000_000)).padStart(6, '0');
}
