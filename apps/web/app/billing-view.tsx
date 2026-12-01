'use client';

import { useCallback, useEffect, useState } from 'react';
import { AlertCircle, BadgeCheck, CalendarDays, CreditCard, Users, UserRound, Send, RotateCw, Wallet } from 'lucide-react';
import './billing.css';
import { WalletRecharge, type RechargeSettings } from './wallet-recharge';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';
type Plan = { id: string; name: string; monthlyPriceInr: number | null; priceLabel: string; features: string[] };
type BillingData = {
  subscription: { plan: string; status: string; currentPeriodStart: string | null; currentPeriodEnd: string | null; cancelAtPeriodEnd: boolean };
  usage: { teamMembers: number; contacts: number; campaigns: number };
  plans: Plan[];
  paymentsEnabled: boolean;
};
type WalletEntry = { id: string; type: string; amountInr: number; balanceAfterInr: number; pricingCategory: string | null; reference: string | null; note: string | null; createdAt: string };
type WalletData = {
  wallet: { currency: string; balanceInr: number; lowBalanceThresholdInr: number; lowBalance: boolean; enforced: boolean };
  rateCard: Array<{ category: string; country: string; priceInr: number }>;
  recharge: RechargeSettings;
  entries: WalletEntry[];
};

const inr = (value: number, digits = 2) => `₹${value.toLocaleString('en-IN', { minimumFractionDigits: digits, maximumFractionDigits: digits })}`;
const ENTRY_LABELS: Record<string, string> = { RECHARGE: 'Recharge', MESSAGE_CHARGE: 'Message charge', REFUND: 'Refund', ADJUSTMENT: 'Adjustment' };
const CATEGORY_LABELS: Record<string, string> = { MARKETING: 'Marketing', UTILITY: 'Utility', AUTHENTICATION: 'Authentication (OTP)', SERVICE: 'Service' };

export function BillingView() {
  const [data, setData] = useState<BillingData | null>(null);
  const [wallet, setWallet] = useState<WalletData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const response = await fetch(`${API}/billing/current`, { credentials: 'include' });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result.message ?? 'Could not load billing information');
      setData(result);
      const walletResponse = await fetch(`${API}/billing/wallet`, { credentials: 'include' });
      const walletResult = await walletResponse.json().catch(() => ({}));
      if (!walletResponse.ok) throw new Error(walletResult.message ?? 'Could not load wallet');
      setWallet(walletResult);
      setError('');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load billing information'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { void load(); }, [load]);

  if (loading) return <div className="billing-loading" aria-live="polite">Loading your billing overview…</div>;
  if (error) return <section className="billing-error" role="alert"><AlertCircle size={18}/><span>{error}</span><button type="button" onClick={() => void load()}><RotateCw size={14}/>Retry</button></section>;
  if (!data) return null;

  const currentPlan = data.plans.find(plan => plan.id === data.subscription.plan);
  return <section className="billing-page">
    {wallet && <WalletPanel wallet={wallet} onRecharged={load}/>}
    <div className="billing-current-card">
      <div className="billing-current-icon"><CreditCard size={20}/></div>
      <div className="billing-current-copy"><span>YOUR CURRENT PLAN</span><h2>{currentPlan?.name ?? data.subscription.plan}</h2><p>{data.subscription.status === 'ACTIVE' ? 'Active' : data.subscription.status.replaceAll('_', ' ').toLowerCase()}{data.subscription.currentPeriodEnd ? ` · Renews ${new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium' }).format(new Date(data.subscription.currentPeriodEnd))}` : ' · No renewal date set'}</p></div>
      <div className="billing-current-price"><b>{currentPlan?.priceLabel ?? 'Custom'}</b><span>{currentPlan?.monthlyPriceInr === 0 ? 'forever' : 'per month'}</span></div>
    </div>

    <div className="billing-usage-heading"><div><h2>Workspace usage</h2><p>Your current workspace counts.</p></div></div>
    <div className="billing-usage-grid">
      <UsageCard icon={Users} label="Team members" value={data.usage.teamMembers}/>
      <UsageCard icon={UserRound} label="Contacts" value={data.usage.contacts}/>
      <UsageCard icon={Send} label="Campaigns" value={data.usage.campaigns}/>
    </div>

    <div className="billing-usage-heading billing-plans-heading"><div><h2>Plans</h2><p>Proposed monthly pricing in INR. Checkout is not connected yet.</p></div></div>
    <div className="billing-plan-grid">
      {data.plans.map(plan => <article className={`billing-plan-card ${plan.id === data.subscription.plan ? 'is-current' : ''}`} key={plan.id}>
        <div className="billing-plan-title"><div><h3>{plan.name}</h3><p>{plan.monthlyPriceInr === null ? 'Talk to us' : plan.monthlyPriceInr === 0 ? 'For getting started' : 'For growing teams'}</p></div>{plan.id === data.subscription.plan && <span className="billing-current-pill"><BadgeCheck size={12}/>Current</span>}</div>
        <div className="billing-plan-price"><b>{plan.priceLabel}</b><span>{plan.monthlyPriceInr === 0 ? 'forever' : plan.monthlyPriceInr === null ? '' : '/ month'}</span></div>
        <ul>{plan.features.map(feature => <li key={feature}><BadgeCheck size={13}/>{feature}</li>)}</ul>
        <button type="button" className="billing-plan-action" disabled={!data.paymentsEnabled || plan.id === data.subscription.plan}>{plan.id === data.subscription.plan ? 'Current plan' : data.paymentsEnabled ? 'Choose plan' : 'Payments not connected'}</button>
      </article>)}
    </div>

    <div className="billing-note"><CalendarDays size={16}/><span><b>Billing history and payment methods</b><small>These will appear here after a payment provider and subscription webhooks are configured. No payment can be taken from this page yet.</small></span></div>
  </section>;
}

function UsageCard({ icon: Icon, label, value }: { icon: typeof Users; label: string; value: number }) {
  return <article className="billing-usage-card"><span><Icon size={16}/></span><div><small>{label}</small><b>{value.toLocaleString('en-IN')}</b></div></article>;
}

function WalletPanel({ wallet, onRecharged }: { wallet: WalletData; onRecharged: () => void | Promise<void> }) {
  const indiaRates = wallet.rateCard.filter(rate => rate.country === 'IN');
  return <>
    <div className={`billing-wallet-card ${wallet.wallet.lowBalance ? 'is-low' : ''}`}>
      <div className="billing-current-icon"><Wallet size={20}/></div>
      <div className="billing-current-copy"><span>WALLET BALANCE</span><h2>{inr(wallet.wallet.balanceInr)}</h2><p>{wallet.wallet.lowBalance ? `Low balance · recharge before it drops below zero` : `Alert below ${inr(wallet.wallet.lowBalanceThresholdInr, 0)}`}{wallet.wallet.enforced ? '' : ' · Wallet checks are off in this environment'}</p></div>
      <WalletRecharge settings={wallet.recharge} onRecharged={onRecharged}/>
    </div>

    <div className="billing-usage-heading"><div><h2>Message rates</h2><p>Charged per delivered WhatsApp message to Indian numbers, before 18% GST. Replies inside the 24-hour window are free when WhatsApp does not bill them.</p></div></div>
    <div className="billing-usage-grid billing-rate-grid">
      {indiaRates.map(rate => <article className="billing-usage-card" key={rate.category}><span><Send size={16}/></span><div><small>{CATEGORY_LABELS[rate.category] ?? rate.category}</small><b>{inr(rate.priceInr, 2)}</b></div></article>)}
    </div>

    <div className="billing-usage-heading"><div><h2>Wallet history</h2><p>Latest recharges and message charges.</p></div></div>
    {wallet.entries.length ? <div className="billing-ledger" role="table" aria-label="Wallet history">
      <div className="billing-ledger-row billing-ledger-head" role="row"><span role="columnheader">Date</span><span role="columnheader">Details</span><span role="columnheader">Amount</span><span role="columnheader">Balance</span></div>
      {wallet.entries.map(entry => <div className="billing-ledger-row" role="row" key={entry.id}>
        <span role="cell">{new Intl.DateTimeFormat('en-IN', { dateStyle: 'medium', timeStyle: 'short' }).format(new Date(entry.createdAt))}</span>
        <span role="cell">{ENTRY_LABELS[entry.type] ?? entry.type}{entry.pricingCategory ? ` · ${CATEGORY_LABELS[entry.pricingCategory] ?? entry.pricingCategory}` : ''}{entry.note ? ` · ${entry.note}` : ''}</span>
        <span role="cell" className={entry.amountInr < 0 ? 'is-debit' : 'is-credit'}>{entry.amountInr < 0 ? '−' : '+'}{inr(Math.abs(entry.amountInr), entry.type === 'MESSAGE_CHARGE' ? 4 : 2)}</span>
        <span role="cell">{inr(entry.balanceAfterInr)}</span>
      </div>)}
    </div> : <div className="billing-note"><Wallet size={16}/><span><b>No wallet activity yet</b><small>Recharges and per-message charges will appear here.</small></span></div>}
  </>;
}
