import { useEffect, useState } from 'react';
import { supabase } from '../../lib/supabase';

type InstallmentRow = {
  id: string;
  plan_id: string;
  installment_number: number;
  amount: number | null;
  amount_paid: number | null;
  due_date: string;
  status: string;
};

type PlanRow = {
  id: string;
  deal_id: string;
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

export default function CompanyInstallmentDashboard({ companyId }: Props) {
  const [rows, setRows] = useState<InstallmentRow[]>([]);
  const [dealByPlan, setDealByPlan] = useState<Record<string, string>>({});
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

        const propertyIds = (properties || []).map((item: { id: string }) => item.id);

        if (!propertyIds.length) {
          if (!cancelled) {
            setRows([]);
            setDealByPlan({});
          }
          return;
        }

        const { data: deals, error: dealError } = await supabase
          .from('company_branch_deal_overview')
          .select('id, status')
          .in('property_id', propertyIds);

        if (dealError) throw dealError;

        const eligibleDeals = (deals || []).filter(
          (deal: { id: string; status: string }) =>
            !['cancelled', 'canceled', 'refunded', 'rejected'].includes(
              deal.status.toLowerCase().replace(/[\s-]+/g, '_')
            )
        );

        const dealIds = eligibleDeals.map((deal: { id: string }) => deal.id);

        if (!dealIds.length) {
          if (!cancelled) {
            setRows([]);
            setDealByPlan({});
          }
          return;
        }

        const { data: plans, error: planError } = await supabase
          .from('deal_installment_plans')
          .select('id, deal_id, status')
          .in('deal_id', dealIds);

        if (planError) throw planError;

        const planRows = (plans || []) as PlanRow[];
        const planIds = planRows.map((plan) => plan.id);
        const planMap: Record<string, string> = {};

        planRows.forEach((plan) => {
          planMap[plan.id] = plan.deal_id;
        });

        if (!planIds.length) {
          if (!cancelled) {
            setRows([]);
            setDealByPlan(planMap);
          }
          return;
        }

        const { data: installments, error: installmentError } = await supabase
          .from('deal_installments')
          .select('id, plan_id, installment_number, amount, amount_paid, due_date, status')
          .in('plan_id', planIds)
          .order('due_date', { ascending: true });

        if (installmentError) throw installmentError;

        if (!cancelled) {
          setRows((installments || []) as InstallmentRow[]);
          setDealByPlan(planMap);
        }
      } catch (err) {
        if (!cancelled) {
          setError(err instanceof Error ? err.message : 'Unable to load installment schedules.');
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

  const today = new Date().toISOString().slice(0, 10);

  const totalScheduled = rows.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const totalPaid = rows.reduce((sum, row) => sum + Number(row.amount_paid || 0), 0);
  const outstanding = rows.reduce(
    (sum, row) => sum + Math.max(0, Number(row.amount || 0) - Number(row.amount_paid || 0)),
    0
  );

  const overdue = rows.filter(
    (row) =>
      row.due_date < today &&
      Number(row.amount_paid || 0) < Number(row.amount || 0) &&
      !['paid', 'completed'].includes(row.status.toLowerCase())
  );

  const dueSoon = rows.filter(
    (row) =>
      row.due_date >= today &&
      row.due_date <= new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10) &&
      Number(row.amount_paid || 0) < Number(row.amount || 0)
  );

  const statusLabel = (row: InstallmentRow) => {
    const status = row.status.toLowerCase();
    const remaining = Math.max(0, Number(row.amount || 0) - Number(row.amount_paid || 0));

    if (remaining <= 0 || ['paid', 'completed'].includes(status)) return 'Paid';
    if (row.due_date < today) return 'Overdue';
    if (['pending', 'scheduled', 'unpaid'].includes(status)) return 'Pending';
    return row.status.replace(/_/g, ' ');
  };

  const statusClass = (status: string) => {
    if (status === 'Paid') return 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300';
    if (status === 'Overdue') return 'border-red-500/30 bg-red-500/10 text-red-300';
    return 'border-[#D4AF37]/30 bg-[#D4AF37]/10 text-[#D4AF37]';
  };

  if (loading) {
    return <section className="rounded-2xl border border-white/10 bg-[#0B0D10] p-6 text-sm text-white/60">Loading installment schedules...</section>;
  }

  return (
    <section className="space-y-5 rounded-2xl border border-white/10 bg-[#0B0D10] p-5 text-white sm:p-6">
      <div>
        <h2 className="text-lg font-semibold">Installment dashboard</h2>
        <p className="mt-1 text-sm text-white/50">Track scheduled payments and outstanding balances across company deals.</p>
      </div>

      {error && (
        <div className="rounded-xl border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-300">
          Could not load installment data: {error}
        </div>
      )}

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {[
          ['Scheduled amount', money(totalScheduled)],
          ['Recorded as paid', money(totalPaid)],
          ['Outstanding balance', money(outstanding)],
          ['Overdue installments', String(overdue.length)],
        ].map(([label, value]) => (
          <div key={label} className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
            <p className="text-xs text-white/50">{label}</p>
            <p className="mt-2 break-words text-xl font-semibold text-[#D4AF37]">{value}</p>
          </div>
        ))}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-xs text-white/50">Due within 7 days</p>
          <p className="mt-2 text-2xl font-semibold">{dueSoon.length}</p>
        </div>
        <div className="rounded-xl border border-white/10 bg-white/[0.03] p-4">
          <p className="text-xs text-white/50">Total installment records</p>
          <p className="mt-2 text-2xl font-semibold">{rows.length}</p>
        </div>
      </div>

      <div className="overflow-hidden rounded-xl border border-white/10">
        <div className="border-b border-white/10 px-4 py-3">
          <h3 className="text-sm font-semibold">Installment schedule</h3>
        </div>

        {rows.length === 0 ? (
          <p className="p-5 text-sm text-white/45">No installment schedules are available for your company deals yet.</p>
        ) : (
          <div className="divide-y divide-white/10">
            {rows.map((row) => {
              const amount = Number(row.amount || 0);
              const paid = Number(row.amount_paid || 0);
              const remaining = Math.max(0, amount - paid);
              const status = statusLabel(row);
              const progress = amount > 0 ? Math.min(100, (paid / amount) * 100) : 0;
              const dealId = dealByPlan[row.plan_id];

              return (
                <div key={row.id} className="space-y-3 p-4">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <p className="text-sm font-medium">Installment {row.installment_number}</p>
                      <p className="mt-1 text-xs text-white/45">
                        Due {new Date(`${row.due_date}T00:00:00`).toLocaleDateString('en-NG')}
                      </p>
                      {dealId && (
                        <a href={`/deals/${dealId}`} className="mt-1 inline-block text-xs text-[#D4AF37] hover:underline">
                          View deal
                        </a>
                      )}
                    </div>
                    <span className={`rounded-full border px-2.5 py-1 text-xs ${statusClass(status)}`}>
                      {status}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 gap-3 text-xs sm:grid-cols-3">
                    <div>
                      <p className="text-white/40">Scheduled</p>
                      <p className="mt-1 font-medium">{money(amount)}</p>
                    </div>
                    <div>
                      <p className="text-white/40">Paid</p>
                      <p className="mt-1 font-medium text-emerald-300">{money(paid)}</p>
                    </div>
                    <div>
                      <p className="text-white/40">Remaining</p>
                      <p className="mt-1 font-medium">{money(remaining)}</p>
                    </div>
                  </div>

                  <div className="h-1.5 overflow-hidden rounded-full bg-white/10">
                    <div className="h-full rounded-full bg-[#D4AF37]" style={{ width: `${progress}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <p className="text-xs leading-relaxed text-white/40">
        Paid and outstanding figures use the amounts recorded on each installment schedule.
        Reconcile these figures against confirmed payment records before using them for accounting or settlement.
      </p>
    </section>
  );
}
