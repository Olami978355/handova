import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type Deal = {
  id: string;
  property_id: string;
  status: string;
  amount: number | null;
  total_payable: number | null;
  created_at: string;
};

type Installment = {
  id: string;
  amount: number | null;
  amount_paid: number | null;
  due_date: string;
  status: string;
};

type Props = {
  companyId: string;
};

const money = (value: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(value);

const normalized = (status: string) => status.toLowerCase().replace(/[\s-]+/g, '_');

export default function CompanyAnalytics({ companyId }: Props) {
  const [deals, setDeals] = useState<Deal[]>([]);
  const [installments, setInstallments] = useState<Installment[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      setLoading(true);
      setError('');

      try {
        const { data: properties, error: propertyError } = await supabase
          .from('properties')
          .select('id')
          .eq('company_id', companyId)
          .is('deleted_at', null);

        if (propertyError) throw propertyError;

        const propertyIds = (properties || []).map((property: { id: string }) => property.id);

        if (!propertyIds.length) {
          if (!cancelled) {
            setDeals([]);
            setInstallments([]);
          }
          return;
        }

        const { data: dealRows, error: dealError } = await supabase
          .from('company_branch_deal_overview')
          .select('id, property_id, status, amount, total_payable, created_at')
          .in('property_id', propertyIds)
          .order('created_at', { ascending: false })
          .limit(1000);

        if (dealError) throw dealError;

        const rows = (dealRows || []) as Deal[];
        const dealIds = rows.map((deal) => deal.id);

        if (!dealIds.length) {
          if (!cancelled) {
            setDeals(rows);
            setInstallments([]);
          }
          return;
        }

        const { data: plans, error: planError } = await supabase
          .from('deal_installment_plans')
          .select('id')
          .in('deal_id', dealIds);

        if (planError) throw planError;

        const planIds = (plans || []).map((plan: { id: string }) => plan.id);

        let installmentRows: Installment[] = [];

        if (planIds.length) {
          const { data, error: installmentError } = await supabase
            .from('deal_installments')
            .select('id, plan_id, amount, amount_paid, due_date, status')
            .in('plan_id', planIds);

          if (installmentError) throw installmentError;
          installmentRows = (data || []) as Installment[];
        }

        if (!cancelled) {
          setDeals(rows);
          setInstallments(installmentRows);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load company analytics.');
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    load();

    return () => {
      cancelled = true;
    };
  }, [companyId]);

  const excluded = ['cancelled', 'canceled', 'refunded', 'rejected'];
  const validDeals = deals.filter((deal) => !excluded.includes(normalized(deal.status)));
  const completedDeals = validDeals.filter((deal) =>
    ['completed', 'funds_released', 'closed'].includes(normalized(deal.status))
  );
  const activeDeals = validDeals.filter((deal) =>
    !['completed', 'funds_released', 'closed'].includes(normalized(deal.status))
  );

  const portfolioValue = validDeals.reduce(
    (sum, deal) => sum + Number(deal.total_payable ?? deal.amount ?? 0),
    0
  );

  const outstanding = installments.reduce(
    (sum, item) => sum + Math.max(0, Number(item.amount ?? 0) - Number(item.amount_paid ?? 0)),
    0
  );

  const collected = installments.reduce(
    (sum, item) => sum + Number(item.amount_paid ?? 0),
    0
  );

  const now = new Date();
  const monthly = Array.from({ length: 6 }, (_, index) => {
    const date = new Date(now.getFullYear(), now.getMonth() - (5 - index), 1);
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`;
    const value = validDeals
      .filter((deal) => deal.created_at?.slice(0, 7) === key)
      .reduce((sum, deal) => sum + Number(deal.total_payable ?? deal.amount ?? 0), 0);

    return {
      label: date.toLocaleDateString('en-NG', { month: 'short' }),
      value,
    };
  });

  const maxMonthly = Math.max(...monthly.map((item) => item.value), 1);

  const metrics = [
    { label: 'Portfolio transaction value', value: money(portfolioValue), detail: `${validDeals.length} eligible deals` },
    { label: 'Active deals', value: String(activeDeals.length), detail: 'Currently in progress' },
    { label: 'Completed deals', value: String(completedDeals.length), detail: 'Completed or released' },
    { label: 'Installments collected', value: money(collected), detail: 'Recorded against installment schedules' },
    { label: 'Installments outstanding', value: money(outstanding), detail: 'Scheduled amount less recorded payments' },
  ];

  if (loading) {
    return <section className="rounded-2xl border border-white/10 bg-[#0B0D10] p-6 text-sm text-white/60">Loading business analytics...</section>;
  }

  return (
    <section className="space-y-5 rounded-2xl border border-white/10 bg-[#0B0D10] p-5 text-white sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold">Business analytics</h2>
          <p className="mt-1 text-sm text-white/50">A view of your company's portfolio and transaction activity.</p>
        </div>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="rounded-lg border border-white/15 px-3 py-2 text-xs text-white/70 transition hover:border-[#D4AF37]/60 hover:text-[#D4AF37]"
        >
          Refresh
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
          Analytics could not be fully loaded: {error}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {metrics.map((metric) => (
          <div key={metric.label} className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
            <p className="text-xs text-white/50">{metric.label}</p>
            <p className="mt-2 break-words text-xl font-semibold text-[#D4AF37]">{metric.value}</p>
            <p className="mt-1 text-xs text-white/40">{metric.detail}</p>
          </div>
        ))}
      </div>

      <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
        <div className="mb-5">
          <h3 className="text-sm font-semibold">Monthly transaction activity</h3>
          <p className="mt-1 text-xs text-white/45">Deal value by creation month · last six months</p>
        </div>

        <div className="space-y-3">
          {monthly.map((item) => (
            <div key={item.label} className="grid grid-cols-[38px_1fr_auto] items-center gap-3">
              <span className="text-xs text-white/50">{item.label}</span>
              <div className="h-2 overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full rounded-full bg-[#D4AF37]"
                  style={{ width: `${(item.value / maxMonthly) * 100}%` }}
                />
              </div>
              <span className="min-w-[90px] text-right text-xs text-white/70">{money(item.value)}</span>
            </div>
          ))}
        </div>
      </div>

      <p className="text-xs leading-relaxed text-white/40">
        Figures are based on deals and installment schedules visible to this company account.
        Portfolio transaction value is not company revenue. Installment collection figures reflect
        amounts recorded on installment schedules and are not a substitute for a reconciled payment ledger.
      </p>
    </section>
  );
}
