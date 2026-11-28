export type RateCategory = 'MARKETING' | 'UTILITY' | 'AUTHENTICATION' | 'SERVICE';

export const RATE_CATEGORIES: readonly RateCategory[] = ['MARKETING', 'UTILITY', 'AUTHENTICATION', 'SERVICE'];

/** Rate-card country used when a recipient is outside India and no specific row exists. */
export const INTERNATIONAL_RATE_COUNTRY = 'INTL';

const CATEGORY_ALIASES: Record<string, RateCategory> = {
  marketing: 'MARKETING',
  marketing_lite: 'MARKETING',
  utility: 'UTILITY',
  authentication: 'AUTHENTICATION',
  authentication_international: 'AUTHENTICATION',
  service: 'SERVICE',
};

/** Maps a Meta pricing or template category ("marketing", "UTILITY", ...) to a rate-card category. */
export function normalizeRateCategory(raw: unknown): RateCategory | null {
  if (typeof raw !== 'string') return null;
  return CATEGORY_ALIASES[raw.trim().toLowerCase()] ?? null;
}

/**
 * Reads the `pricing` object of a Meta message status webhook and returns the category to charge,
 * or null when the message is free (customer-service window, free entry point) or carries no pricing.
 */
export function billableCategoryFromStatus(status: unknown): RateCategory | null {
  if (!status || typeof status !== 'object') return null;
  const pricing = (status as { pricing?: unknown }).pricing;
  if (!pricing || typeof pricing !== 'object') return null;
  const { billable, type, category } = pricing as { billable?: unknown; type?: unknown; category?: unknown };
  if (billable === false) return null;
  if (typeof type === 'string' && type.toLowerCase().startsWith('free')) return null;
  if (billable !== true && type !== 'regular') return null;
  return normalizeRateCategory(category);
}

/** Only delivered/read statuses are charged, so a message that never reaches the customer is never billed. */
export function isChargeableDeliveryStatus(status: unknown): boolean {
  return status === 'delivered' || status === 'read';
}

export function rateCountryForPhone(phone: string | null | undefined): string {
  const digits = (phone ?? '').replace(/[^\d+]/g, '');
  return digits.startsWith('+91') || (!digits.startsWith('+') && digits.startsWith('91') && digits.length === 12) ? 'IN' : INTERNATIONAL_RATE_COUNTRY;
}

/** Rounds rupee amounts to the 4 decimal places stored in the database. */
export function roundInr(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function estimateCostInr(recipientCount: number, ratePerMessageInr: number): number {
  if (!Number.isFinite(recipientCount) || recipientCount <= 0) return 0;
  if (!Number.isFinite(ratePerMessageInr) || ratePerMessageInr <= 0) return 0;
  return roundInr(recipientCount * ratePerMessageInr);
}

/** Wallet checks are on unless WALLET_ENFORCEMENT is explicitly turned off (useful for local development). */
export function walletEnforcementEnabled(value: string | undefined): boolean {
  return !['off', 'false', '0', 'no'].includes((value ?? '').trim().toLowerCase());
}

/** True when a balance moved from at-or-above the threshold to below it. */
export function crossedLowBalance(previousInr: number, nextInr: number, thresholdInr: number): boolean {
  return previousInr >= thresholdInr && nextInr < thresholdInr;
}
