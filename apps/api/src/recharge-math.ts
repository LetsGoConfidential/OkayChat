import { createHmac, timingSafeEqual } from 'node:crypto';

export const RECHARGE_MIN_INR = 100;
export const RECHARGE_MAX_INR = 500_000;

export type RechargeEnv = Partial<Record<'RAZORPAY_KEY_ID' | 'RAZORPAY_KEY_SECRET' | 'RAZORPAY_WEBHOOK_SECRET' | 'WALLET_RECHARGE_GST_PERCENT', string | undefined>>;

export function rechargeSettings(env: RechargeEnv) {
  const keyId = (env.RAZORPAY_KEY_ID ?? '').trim() || null;
  const keySecret = (env.RAZORPAY_KEY_SECRET ?? '').trim() || null;
  const parsedGst = Number((env.WALLET_RECHARGE_GST_PERCENT ?? '18').trim());
  return {
    enabled: Boolean(keyId && keySecret),
    keyId,
    keySecret,
    webhookSecret: (env.RAZORPAY_WEBHOOK_SECRET ?? '').trim() || null,
    gstPercent: Number.isFinite(parsedGst) && parsedGst >= 0 && parsedGst <= 28 ? parsedGst : 18,
    testMode: Boolean(keyId?.startsWith('rzp_test_')),
  };
}

const rupees = (value: number) => Math.round(value * 100) / 100;

/**
 * The wallet is credited with `amountInr`; the customer pays that amount plus GST.
 * Razorpay takes the total in paise, so every figure is rounded to whole paise.
 */
export function rechargeBreakdown(amountInr: number, gstPercent: number) {
  const amount = rupees(amountInr);
  const gst = rupees(amount * gstPercent / 100);
  const total = rupees(amount + gst);
  return { amountInr: amount, gstInr: gst, totalInr: total, totalPaise: Math.round(total * 100) };
}

export function rechargeAmountError(amountInr: unknown): string | null {
  if (typeof amountInr !== 'number' || !Number.isFinite(amountInr)) return 'Enter the amount to add';
  if (Math.round(amountInr * 100) !== amountInr * 100) return 'Use at most 2 decimal places';
  if (amountInr < RECHARGE_MIN_INR) return `The minimum recharge is ₹${RECHARGE_MIN_INR}`;
  if (amountInr > RECHARGE_MAX_INR) return `The maximum recharge is ₹${RECHARGE_MAX_INR.toLocaleString('en-IN')}`;
  return null;
}

function safeEqualHex(expectedHex: string, received: string) {
  const expected = Buffer.from(expectedHex, 'hex');
  const actual = /^[0-9a-f]+$/i.test(received) ? Buffer.from(received, 'hex') : Buffer.alloc(0);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Checkout success signature: HMAC-SHA256 of "order_id|payment_id" with the key secret. */
export function isValidCheckoutSignature(orderId: string, paymentId: string, signature: string, keySecret: string) {
  return safeEqualHex(createHmac('sha256', keySecret).update(`${orderId}|${paymentId}`).digest('hex'), signature);
}

/** Webhook signature: HMAC-SHA256 of the raw request body with the webhook secret. */
export function isValidWebhookSignature(rawBody: Buffer | string, signature: string, webhookSecret: string) {
  return safeEqualHex(createHmac('sha256', webhookSecret).update(rawBody).digest('hex'), signature);
}
