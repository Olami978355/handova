import React, { useCallback, useEffect, useState } from 'react';
import { Check, Crown, Loader2, RefreshCw, ShieldCheck, Sparkles } from 'lucide-react';
import { Link } from 'react-router-dom';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';

type PlanCode = 'pro' | 'pro_max';
type BillingInterval = 'monthly' | 'yearly';
type BillingMethod = 'manual' | 'automatic';

interface Subscription {
  id: string;
  plan_code: PlanCode;
  billing_interval: BillingInterval;
  amount: number;
  status: string;
  current_period_start: string | null;
  current_period_end: string | null;
}

const plans = [
  {
    code: 'pro' as const,
    name: 'Pro',
    description: 'Better tools to manage your property business.',
    monthly: 9500,
    yearly: 95000,
    features: [
      'Portfolio management',
      'Customer relationship management',
      'Business analytics',
      'Installment payment dashboards',
    ],
  },
  {
    code: 'pro_max' as const,
    name: 'Pro Max',
    description: 'Advanced tools for growing property operations.',
    monthly: 24500,
    yearly: 245000,
    features: [
      'Everything in Pro',
      'Multiple branch management',
      'Staff access and permissions',
      'Advanced CRM and reporting',
      'Business workflow automation',
    ],
    recommended: true,
  },
];

const formatNaira = (amount: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(amount);

const formatDate = (value: string | null) => {
  if (!value) return '—';
  return new Date(value).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
};

export default function SubscriptionPage() {
  const { user } = useAuth();
  const [interval, setInterval] = useState<BillingInterval>('monthly');
  const [billingMethod, setBillingMethod] = useState<BillingMethod>('manual');
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyPlan, setBusyPlan] = useState<PlanCode | null>(null);
  const [error, setError] = useState('');

  const loadSubscription = useCallback(async () => {
    if (!user) {
      setSubscription(null);
      setLoading(false);
      return;
    }

    setLoading(true);
    const { data, error: queryError } = await supabase
      .from('company_subscriptions')
      .select('id, plan_code, billing_interval, amount, status, current_period_start, current_period_end')
      .eq('company_user_id', user.id)
      .eq('status', 'active')
      .order('current_period_end', { ascending: false })
      .limit(1)
      .maybeSingle();

    if (queryError) {
      console.error('Could not load subscription:', queryError);
      setError('Your subscription details could not be loaded. Please refresh and try again.');
    } else {
      setSubscription(data as Subscription | null);
      setError('');
    }

    setLoading(false);
  }, [user]);

  useEffect(() => {
    void loadSubscription();

    const handlePageShow = () => {
      setBusyPlan(null);
      void loadSubscription();
    };

    window.addEventListener('pageshow', handlePageShow);
    return () => window.removeEventListener('pageshow', handlePageShow);
  }, [loadSubscription]);

  const startCheckout = async (planCode: PlanCode) => {
    if (!user || busyPlan) return;

    setBusyPlan(planCode);
    setError('');

    try {
      const { data, error: invokeError } = await supabase.functions.invoke(
        'initialize-company-subscription-payment',
        {
          body: {
            plan_code: planCode,
            billing_interval: interval,
            billing_method: billingMethod,
          },
        },
      );

      if (invokeError) {
        let message = invokeError.message;
        try {
          const response = await (invokeError as any).context?.json?.();
          if (response?.error) message = response.error;
        } catch {
          // Keep the original function error.
        }
        throw new Error(message);
      }

      if (!data?.authorization_url) {
        throw new Error(data?.error || 'Checkout could not be started. Please try again.');
      }

      window.location.assign(data.authorization_url);
    } catch (checkoutError) {
      console.error('Subscription checkout failed:', checkoutError);
      setError(
        checkoutError instanceof Error
          ? checkoutError.message
          : 'Could not start checkout. Please try again.',
      );
      setBusyPlan(null);
    }
  };

  const activePlan = subscription?.plan_code;

  return (
    <div className="min-h-screen bg-ink text-paper pt-24 pb-16">
      <div className="max-w-6xl mx-auto px-5 lg:px-8">
        <div className="mb-9">
          <Link
            to="/dashboard"
            className="text-[12px] text-paper/40 hover:text-gold transition-colors"
          >
            ← Back to dashboard
          </Link>

          <div className="mt-6 flex items-start gap-3">
            <div className="w-11 h-11 rounded-2xl bg-gold/10 border border-gold/20 flex items-center justify-center">
              <Crown className="w-5 h-5 text-gold" />
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-[0.2em] text-gold font-bold mb-1">
                Handova plans
              </p>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">
                Choose the tools to grow your business.
              </h1>
              <p className="text-sm text-paper/45 mt-2 max-w-2xl">
                Start with the essentials or unlock advanced tools for managing
                a larger property operation.
              </p>
            </div>
          </div>
        </div>

        {subscription && (
          <section className="mb-8 rounded-2xl border border-gold/25 bg-[#14181e] p-5 sm:p-6">
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <ShieldCheck className="w-4 h-4 text-gold" />
                  <span className="text-[11px] uppercase tracking-wider text-gold font-bold">
                    Active subscription
                  </span>
                </div>
                <h2 className="text-xl font-bold">
                  {subscription.plan_code === 'pro_max' ? 'Pro Max' : 'Pro'}
                </h2>
                <p className="text-xs text-paper/45 mt-1">
                  {subscription.billing_interval === 'yearly' ? 'Annual' : 'Monthly'} billing
                  {' · '}
                  {formatNaira(Number(subscription.amount))}
                </p>
              </div>
              <div className="sm:text-right">
                <p className="text-[10px] uppercase tracking-wider text-paper/35">
                  Current period ends
                </p>
                <p className="text-sm font-semibold mt-1">
                  {formatDate(subscription.current_period_end)}
                </p>
              </div>
            </div>
            <p className="text-xs text-paper/40 mt-4">
              You can renew your current plan. Plan changes are not currently available
              while a subscription is active.
            </p>
          </section>
        )}

        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 mb-6">
          <div>
            <h2 className="text-lg font-bold">Plans and pricing</h2>
            <p className="text-xs text-paper/40 mt-1">
              All prices are in Nigerian naira.
            </p>
          </div>

          <div className="inline-flex self-start rounded-xl border border-white/10 bg-[#14181e] p-1">
            <button
              type="button"
              onClick={() => setInterval('monthly')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
                interval === 'monthly'
                  ? 'bg-gold text-ink'
                  : 'text-paper/50 hover:text-paper'
              }`}
            >
              Monthly
            </button>
            <button
              type="button"
              onClick={() => setInterval('yearly')}
              className={`px-4 py-2 rounded-lg text-xs font-semibold transition-colors ${
                interval === 'yearly'
                  ? 'bg-gold text-ink'
                  : 'text-paper/50 hover:text-paper'
              }`}
            >
              Yearly
              <span className="ml-1.5 text-[9px] opacity-75">2 months free</span>
            </button>
          </div>
        </div>

        <section className="mb-6 rounded-2xl border border-white/[0.08] bg-[#14181e] p-5">
          <h2 className="text-sm font-bold text-paper mb-1">How would you like to renew?</h2>
          <p className="text-xs text-paper/45 mb-4">
            Manual renewal is selected by default. Automatic renewal requires an eligible Paystack authorisation.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setBillingMethod('manual')}
              className={`rounded-xl border p-4 text-left ${
                billingMethod === 'manual' ? 'border-gold/50 bg-gold/10' : 'border-white/10'
              }`}
            >
              <span className="block text-sm font-bold text-paper">Manual renewal</span>
              <span className="block text-xs text-paper/45 mt-1">Pay each time your plan is due.</span>
              <span className="block text-[10px] text-gold mt-3">DEFAULT</span>
            </button>
            <button
              type="button"
              onClick={() => setBillingMethod('automatic')}
              className={`rounded-xl border p-4 text-left ${
                billingMethod === 'automatic' ? 'border-gold/50 bg-gold/10' : 'border-white/10'
              }`}
            >
              <span className="block text-sm font-bold text-paper">Automatic renewal</span>
              <span className="block text-xs text-paper/45 mt-1">Opt in to recurring Paystack payments.</span>
              <span className="block text-[10px] text-paper/40 mt-3">OPTIONAL</span>
            </button>
          </div>
        </section>

        {error && (
          <div className="mb-5 rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger">
            {error}
          </div>
        )}

        {loading ? (
          <div className="flex items-center justify-center py-20 text-paper/40 gap-3">
            <Loader2 className="w-5 h-5 animate-spin" />
            <span className="text-sm">Loading subscription details...</span>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            {plans.map((plan) => {
              const price = interval === 'monthly' ? plan.monthly : plan.yearly;
              const isCurrent = activePlan === plan.code;
              const hasOtherActivePlan = Boolean(subscription && !isCurrent);
              const isBusy = busyPlan === plan.code;

              return (
                <section
                  key={plan.code}
                  className={`relative flex flex-col rounded-2xl border p-6 sm:p-7 ${
                    plan.recommended
                      ? 'border-gold/40 bg-[#171a1e]'
                      : 'border-white/[0.08] bg-[#14181e]'
                  }`}
                >
                  {plan.recommended && (
                    <span className="absolute top-5 right-5 text-[9px] uppercase tracking-wider font-bold text-gold bg-gold/10 border border-gold/20 rounded-full px-2.5 py-1">
                      Advanced
                    </span>
                  )}

                  <div className="flex items-center gap-2 mb-3">
                    {plan.code === 'pro_max' ? (
                      <Sparkles className="w-4 h-4 text-gold" />
                    ) : (
                      <Crown className="w-4 h-4 text-gold" />
                    )}
                    <h3 className="text-xl font-bold">{plan.name}</h3>
                  </div>

                  <p className="text-xs text-paper/45 min-h-8">{plan.description}</p>

                  <div className="mt-5 mb-6">
                    <div className="flex items-baseline gap-1.5">
                      <span className="text-3xl font-black tracking-tight">
                        {formatNaira(price)}
                      </span>
                      <span className="text-xs text-paper/35">
                        / {interval === 'monthly' ? 'month' : 'year'}
                      </span>
                    </div>
                    {interval === 'yearly' && (
                      <p className="text-[11px] text-gold mt-2">
                        Two months free compared with monthly billing.
                      </p>
                    )}
                  </div>

                  <div className="border-t border-white/[0.08] pt-5 flex-1">
                    <p className="text-[10px] uppercase tracking-wider font-bold text-paper/35 mb-4">
                      Included features
                    </p>
                    <ul className="space-y-3">
                      {plan.features.map((feature) => (
                        <li key={feature} className="flex items-start gap-2.5 text-xs text-paper/70">
                          <Check className="w-3.5 h-3.5 text-gold mt-0.5 shrink-0" />
                          {feature}
                        </li>
                      ))}
                    </ul>
                  </div>

                  <button
                    type="button"
                    disabled={Boolean(busyPlan) || hasOtherActivePlan || loading}
                    onClick={() => void startCheckout(plan.code)}
                    className={`mt-7 w-full flex items-center justify-center gap-2 rounded-xl py-3.5 text-sm font-bold transition-colors disabled:opacity-50 disabled:cursor-not-allowed ${
                      plan.recommended
                        ? 'bg-gold text-ink hover:bg-gold-dark'
                        : 'bg-white/8 text-paper border border-white/10 hover:border-gold/30'
                    }`}
                  >
                    {isBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin" />
                        Starting checkout...
                      </>
                    ) : isCurrent ? (
                      <>
                        <RefreshCw className="w-4 h-4" />
                        Renew current plan
                      </>
                    ) : hasOtherActivePlan ? (
                      'Active plan on this account'
                    ) : (
                      `Get ${plan.name}`
                    )}
                  </button>
                </section>
              );
            })}
          </div>
        )}

        <p className="text-[11px] text-paper/30 text-center mt-8 max-w-2xl mx-auto leading-relaxed">
          Handova's core property listing, inspection, agreement, payment and receipt
          features remain available without a paid subscription. Paid plans add business
          management capabilities.
        </p>
      </div>
    </div>
  );
}
