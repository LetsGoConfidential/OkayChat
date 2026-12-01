'use client';

import { useState } from 'react';
import { CreditCard } from 'lucide-react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';
const PRESETS = [500, 1000, 2500, 5000];

export type RechargeSettings = { enabled: boolean; gstPercent: number; testMode: boolean; minInr: number; maxInr: number };
type CheckoutSuccess = { razorpay_payment_id: string; razorpay_order_id: string; razorpay_signature: string };
type CheckoutInstance = { open(): void; on(event: 'payment.failed', handler: (response: { error?: { description?: string } }) => void): void };
declare global { interface Window { Razorpay?: new (options: Record<string, unknown>) => CheckoutInstance } }

let checkoutScript: Promise<void> | null = null;
function loadCheckout(): Promise<void> {
  if (window.Razorpay) return Promise.resolve();
  if (checkoutScript) return checkoutScript;
  checkoutScript = new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => { checkoutScript = null; reject(new Error('Could not load the payment window. Check your internet connection and try again.')); };
    document.body.appendChild(script);
  });
  return checkoutScript;
}

const inr = (value: number) => `₹${value.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const messageOf = (result: { message?: string | string[] }, fallback: string) => Array.isArray(result.message) ? result.message.join(', ') : result.message ?? fallback;

/** Lets owners/admins add money to the wallet with Razorpay Checkout (UPI, cards, netbanking). */
export function WalletRecharge({ settings, onRecharged, onToast }: { settings: RechargeSettings; onRecharged: () => void | Promise<void>; onToast?: (message: string) => void }) {
  const [amount, setAmount] = useState('1000');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const value = Number(amount);
  const valid = Number.isFinite(value) && value >= settings.minInr && value <= settings.maxInr && Math.round(value * 100) === value * 100;
  const gst = valid ? Math.round(value * settings.gstPercent) / 100 : 0;

  if (!settings.enabled) return <div className="billing-current-price"><b>Recharge</b><span>Contact OkayChat support to add money. Online UPI recharge is coming soon.</span></div>;

  const start = async () => {
    if (!valid || busy) return;
    setBusy(true); setError('');
    try {
      await loadCheckout();
      const response = await fetch(`${API}/billing/wallet/recharges`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ amountInr: value }) });
      const order = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(messageOf(order, 'Could not start the recharge'));
      if (!window.Razorpay) throw new Error('The payment window did not load. Please try again.');
      const checkout = new window.Razorpay({
        key: order.keyId,
        order_id: order.orderId,
        amount: order.amountPaise,
        currency: order.currency,
        name: 'OkayChat.in',
        description: `Wallet recharge ${inr(order.amountInr)} + GST ${inr(order.gstInr)}`,
        theme: { color: '#23885a' },
        modal: { ondismiss: () => setBusy(false) },
        handler: async (success: CheckoutSuccess) => {
          try {
            const verify = await fetch(`${API}/billing/wallet/recharges/${encodeURIComponent(order.rechargeId)}/verify`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ razorpayOrderId: success.razorpay_order_id, razorpayPaymentId: success.razorpay_payment_id, razorpaySignature: success.razorpay_signature }) });
            const result = await verify.json().catch(() => ({}));
            if (!verify.ok) throw new Error(messageOf(result, 'Payment received but not confirmed yet. Your wallet will update automatically.'));
            onToast?.(`${inr(result.creditedInr)} added to your wallet`);
            await onRecharged();
          } catch (cause) {
            setError(cause instanceof Error ? cause.message : 'Payment received but not confirmed yet. Your wallet will update automatically.');
            await onRecharged();
          } finally { setBusy(false); }
        },
      });
      checkout.on('payment.failed', failure => setError(failure.error?.description ?? 'The payment failed. No money was added. You can try again.'));
      checkout.open();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not start the recharge');
      setBusy(false);
    }
  };

  return <div className="wallet-recharge">
    <div className="wallet-recharge-presets" role="group" aria-label="Recharge amount">
      {PRESETS.map(preset => <button type="button" key={preset} className={value === preset ? 'is-active' : ''} onClick={() => setAmount(String(preset))}>₹{preset.toLocaleString('en-IN')}</button>)}
    </div>
    <label className="wallet-recharge-field"><span>Amount to add (₹)</span><input type="number" inputMode="decimal" min={settings.minInr} max={settings.maxInr} step="1" value={amount} onChange={event => setAmount(event.target.value)}/></label>
    <small className="wallet-recharge-total">{valid ? `You pay ${inr(value + gst)} (incl. ${settings.gstPercent}% GST ${inr(gst)})` : `Enter ₹${settings.minInr.toLocaleString('en-IN')} to ₹${settings.maxInr.toLocaleString('en-IN')}`}{settings.testMode ? ' · Test mode' : ''}</small>
    <button type="button" className="wallet-recharge-button" onClick={() => void start()} disabled={!valid || busy}><CreditCard size={14}/>{busy ? 'Waiting for payment…' : 'Recharge with UPI / card'}</button>
    {error && <span className="wallet-recharge-error" role="alert">{error}</span>}
  </div>;
}
