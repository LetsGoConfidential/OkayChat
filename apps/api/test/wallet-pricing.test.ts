import assert from 'node:assert/strict';
import test from 'node:test';
import { billableCategoryFromStatus, crossedLowBalance, estimateCostInr, isChargeableDeliveryStatus, normalizeRateCategory, rateCountryForPhone, roundInr, walletEnforcementEnabled } from '../src/wallet-pricing.ts';

test('maps Meta pricing and template categories to rate-card categories', () => {
  assert.equal(normalizeRateCategory('marketing'), 'MARKETING');
  assert.equal(normalizeRateCategory('MARKETING'), 'MARKETING');
  assert.equal(normalizeRateCategory('marketing_lite'), 'MARKETING');
  assert.equal(normalizeRateCategory('Utility'), 'UTILITY');
  assert.equal(normalizeRateCategory('authentication_international'), 'AUTHENTICATION');
  assert.equal(normalizeRateCategory('service'), 'SERVICE');
  assert.equal(normalizeRateCategory('referral_conversion'), null);
  assert.equal(normalizeRateCategory(undefined), null);
});

test('charges billable regular messages by their category', () => {
  assert.equal(billableCategoryFromStatus({ status: 'delivered', pricing: { billable: true, pricing_model: 'PMP', category: 'marketing', type: 'regular' } }), 'MARKETING');
  assert.equal(billableCategoryFromStatus({ status: 'delivered', pricing: { pricing_model: 'PMP', category: 'utility', type: 'regular' } }), 'UTILITY');
});

test('does not charge free or unpriced messages', () => {
  assert.equal(billableCategoryFromStatus({ status: 'delivered', pricing: { billable: false, category: 'service', type: 'free_customer_service' } }), null);
  assert.equal(billableCategoryFromStatus({ status: 'delivered', pricing: { billable: true, category: 'referral_conversion', type: 'free_entry_point' } }), null);
  assert.equal(billableCategoryFromStatus({ status: 'delivered' }), null);
  assert.equal(billableCategoryFromStatus(null), null);
});

test('only delivered and read statuses are chargeable', () => {
  assert.equal(isChargeableDeliveryStatus('delivered'), true);
  assert.equal(isChargeableDeliveryStatus('read'), true);
  assert.equal(isChargeableDeliveryStatus('sent'), false);
  assert.equal(isChargeableDeliveryStatus('failed'), false);
});

test('detects Indian recipients for the rate card', () => {
  assert.equal(rateCountryForPhone('+919876543210'), 'IN');
  assert.equal(rateCountryForPhone('919876543210'), 'IN');
  assert.equal(rateCountryForPhone('+14155550123'), 'INTL');
  assert.equal(rateCountryForPhone(null), 'INTL');
});

test('estimates campaign cost in rupees with 4-decimal rounding', () => {
  assert.equal(estimateCostInr(10000, 1.05), 10500);
  assert.equal(estimateCostInr(3, 0.16), 0.48);
  assert.equal(estimateCostInr(0, 1.05), 0);
  assert.equal(roundInr(0.86312), 0.8631);
});

test('wallet enforcement is on unless explicitly turned off', () => {
  assert.equal(walletEnforcementEnabled(undefined), true);
  assert.equal(walletEnforcementEnabled(''), true);
  assert.equal(walletEnforcementEnabled('off'), false);
  assert.equal(walletEnforcementEnabled('FALSE'), false);
});

test('low-balance alert fires only when the balance crosses the threshold', () => {
  assert.equal(crossedLowBalance(101, 99.5, 100), true);
  assert.equal(crossedLowBalance(99, 98, 100), false);
  assert.equal(crossedLowBalance(500, 499, 100), false);
});
