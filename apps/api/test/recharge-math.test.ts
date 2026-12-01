import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import test from 'node:test';
import { isValidCheckoutSignature, isValidWebhookSignature, rechargeAmountError, rechargeBreakdown, rechargeSettings } from '../src/recharge-math.ts';

test('recharge adds GST on top of the wallet credit, in whole paise', () => {
  assert.deepEqual(rechargeBreakdown(1000, 18), { amountInr: 1000, gstInr: 180, totalInr: 1180, totalPaise: 118000 });
  assert.deepEqual(rechargeBreakdown(999.99, 18), { amountInr: 999.99, gstInr: 180, totalInr: 1179.99, totalPaise: 117999 });
  assert.deepEqual(rechargeBreakdown(500, 0), { amountInr: 500, gstInr: 0, totalInr: 500, totalPaise: 50000 });
});

test('recharge amounts are bounded and use at most two decimals', () => {
  assert.equal(rechargeAmountError(500), null);
  assert.match(rechargeAmountError(99) ?? '', /minimum/);
  assert.match(rechargeAmountError(500001) ?? '', /maximum/);
  assert.match(rechargeAmountError(100.123) ?? '', /2 decimal/);
  assert.match(rechargeAmountError('500') ?? '', /Enter/);
});

test('recharge is enabled only with both Razorpay keys', () => {
  assert.equal(rechargeSettings({ RAZORPAY_KEY_ID: 'rzp_test_x' }).enabled, false);
  const settings = rechargeSettings({ RAZORPAY_KEY_ID: 'rzp_test_x', RAZORPAY_KEY_SECRET: 's' });
  assert.equal(settings.enabled, true);
  assert.equal(settings.testMode, true);
  assert.equal(settings.gstPercent, 18);
  assert.equal(rechargeSettings({ WALLET_RECHARGE_GST_PERCENT: '99' }).gstPercent, 18);
});

test('checkout signature must match order and payment', () => {
  const signature = createHmac('sha256', 'secret').update('order_A|pay_B').digest('hex');
  assert.equal(isValidCheckoutSignature('order_A', 'pay_B', signature, 'secret'), true);
  assert.equal(isValidCheckoutSignature('order_A', 'pay_C', signature, 'secret'), false);
  assert.equal(isValidCheckoutSignature('order_A', 'pay_B', signature, 'other'), false);
  assert.equal(isValidCheckoutSignature('order_A', 'pay_B', 'not-hex', 'secret'), false);
});

test('webhook signature covers the raw body', () => {
  const body = Buffer.from('{"event":"payment.captured"}');
  const signature = createHmac('sha256', 'whsec').update(body).digest('hex');
  assert.equal(isValidWebhookSignature(body, signature, 'whsec'), true);
  assert.equal(isValidWebhookSignature(Buffer.from('{"event":"payment.failed"}'), signature, 'whsec'), false);
});
