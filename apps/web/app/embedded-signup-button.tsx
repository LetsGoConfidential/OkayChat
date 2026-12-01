'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, Facebook } from 'lucide-react';

const API = process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:4000/api/v1';

type SignupConfig = { enabled: boolean; appId: string | null; configId: string | null; solutionId: string | null; graphApiVersion: string };
type LoginResponse = { authResponse?: { code?: string } | null; status?: string };
type FacebookSdk = {
  init(options: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(callback: (response: LoginResponse) => void, options: Record<string, unknown>): void;
};
declare global { interface Window { FB?: FacebookSdk; fbAsyncInit?: () => void } }

type Phase = 'loading' | 'unavailable' | 'ready' | 'signing-up' | 'finishing';

let sdkPromise: Promise<FacebookSdk> | null = null;
function loadFacebookSdk(appId: string, version: string): Promise<FacebookSdk> {
  if (sdkPromise) return sdkPromise;
  sdkPromise = new Promise((resolve, reject) => {
    if (window.FB) { window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version }); resolve(window.FB); return; }
    window.fbAsyncInit = () => {
      if (!window.FB) { reject(new Error('Facebook SDK did not load')); return; }
      window.FB.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB);
    };
    const script = document.createElement('script');
    script.src = 'https://connect.facebook.net/en_US/sdk.js';
    script.async = true; script.defer = true; script.crossOrigin = 'anonymous';
    script.onerror = () => { sdkPromise = null; reject(new Error('Could not load Facebook. Check your internet connection or ad blocker and try again.')); };
    document.body.appendChild(script);
  });
  return sdkPromise;
}

const isFacebookOrigin = (origin: string) => {
  try { const host = new URL(origin).hostname; return host === 'facebook.com' || host.endsWith('.facebook.com'); } catch { return false; }
};

/**
 * Launches Meta's Embedded Signup so a business connects its WhatsApp number in a popup,
 * then sends the one-time code plus the WABA and phone number IDs to the API to finish onboarding.
 */
export function EmbeddedSignupButton({ onConnected, onToast }: { onConnected: () => void | Promise<void>; onToast: (message: string) => void }) {
  const [config, setConfig] = useState<SignupConfig | null>(null);
  const [phase, setPhase] = useState<Phase>('loading');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const code = useRef<string | null>(null);
  const session = useRef<{ wabaId: string; phoneNumberId: string } | null>(null);
  const finishing = useRef(false);
  const waitTimer = useRef<number | null>(null);

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const response = await fetch(`${API}/channels/whatsapp/embedded-signup/config`, { credentials: 'include' });
        const result = await response.json().catch(() => ({})) as SignupConfig;
        if (!active) return;
        if (!response.ok || !result.enabled || !result.appId || !result.configId) { setPhase('unavailable'); return; }
        setConfig(result);
        await loadFacebookSdk(result.appId, result.graphApiVersion);
        if (active) setPhase('ready');
      } catch (cause) {
        if (!active) return;
        setError(cause instanceof Error ? cause.message : 'Could not prepare WhatsApp signup');
        setPhase('unavailable');
      }
    })();
    return () => { active = false; };
  }, []);

  const reset = useCallback(() => {
    code.current = null; session.current = null; finishing.current = false;
    if (waitTimer.current) { window.clearTimeout(waitTimer.current); waitTimer.current = null; }
  }, []);

  const finish = useCallback(async () => {
    if (finishing.current || !code.current || !session.current) return;
    finishing.current = true;
    if (waitTimer.current) { window.clearTimeout(waitTimer.current); waitTimer.current = null; }
    setPhase('finishing'); setError('');
    try {
      const response = await fetch(`${API}/channels/whatsapp/embedded-signup/complete`, {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: code.current, wabaId: session.current.wabaId, phoneNumberId: session.current.phoneNumberId }),
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(Array.isArray(result.message) ? result.message.join(', ') : result.message ?? 'Could not connect WhatsApp');
      if (result.warning) setNotice(`Number saved, but it is not active yet: ${result.warning}`);
      else onToast('WhatsApp number connected');
      await onConnected();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not connect WhatsApp');
    } finally {
      reset(); setPhase('ready');
    }
  }, [onConnected, onToast, reset]);

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (!isFacebookOrigin(event.origin) || typeof event.data !== 'string') return;
      let data: { type?: string; event?: string; data?: Record<string, string> };
      try { data = JSON.parse(event.data); } catch { return; }
      if (data.type !== 'WA_EMBEDDED_SIGNUP') return;
      if (data.event === 'FINISH' && data.data?.waba_id && data.data?.phone_number_id) {
        session.current = { wabaId: data.data.waba_id, phoneNumberId: data.data.phone_number_id };
        void finish();
      } else if (data.event === 'FINISH_ONLY_WABA') {
        reset(); setPhase('ready'); setError('Your WhatsApp Business Account was created, but no phone number was added. Start again and add the number you want to use.');
      } else if (data.event === 'CANCEL') {
        reset(); setPhase('ready'); setError(data.data?.error_message ? `Signup stopped: ${data.data.error_message}` : 'Signup was closed before it finished. You can start again any time.');
      } else if (data.event === 'ERROR') {
        reset(); setPhase('ready'); setError(data.data?.error_message ?? 'Meta reported an error during signup. Please try again.');
      }
    };
    window.addEventListener('message', listener);
    return () => window.removeEventListener('message', listener);
  }, [finish, reset]);

  const launch = () => {
    if (!config?.configId || !window.FB) return;
    reset(); setError(''); setNotice(''); setPhase('signing-up');
    // FB.login must run directly inside the click handler so the browser allows the popup.
    window.FB.login(response => {
      const returned = response.authResponse?.code;
      if (!returned) {
        if (!finishing.current) { reset(); setPhase('ready'); setError(current => current || 'Signup was closed before it finished. You can start again any time.'); }
        return;
      }
      code.current = returned;
      void finish();
      // The number details arrive as a separate message; give Meta a few seconds to send them.
      waitTimer.current = window.setTimeout(() => {
        if (!finishing.current && !session.current) { reset(); setPhase('ready'); setError('Meta did not share the phone number details. Please start the signup again.'); }
      }, 10_000);
    }, {
      config_id: config.configId,
      response_type: 'code',
      override_default_response_type: true,
      extras: { setup: config.solutionId ? { solutionID: config.solutionId } : {} },
    });
  };

  if (phase === 'loading') return <div className="signup-card"><span className="signup-muted">Preparing WhatsApp signup…</span></div>;
  if (phase === 'unavailable') return error ? <div className="settings-error" role="alert">{error}</div> : null;
  return <div className="signup-card">
    <div><h3>Connect with Facebook</h3><p>Log in with the Facebook account that manages your business, pick or create your WhatsApp Business Account, and verify your number. It takes about 5 minutes and you don&apos;t need any technical details.</p></div>
    <button type="button" className="signup-button" onClick={launch} disabled={phase !== 'ready'}>
      <Facebook size={15}/>{phase === 'signing-up' ? 'Finish the steps in the Facebook window…' : phase === 'finishing' ? 'Connecting your number…' : 'Connect WhatsApp with Facebook'}
    </button>
    {notice && <div className="signup-notice" role="status"><CheckCircle2 size={14}/>{notice}</div>}
    {error && <div className="settings-error" role="alert">{error}</div>}
  </div>;
}
