import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, RefreshCw, Search, ShieldCheck } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { formatNaira } from '../../utils/format';

type PaymentRow = {
  id: string;
  installment_id: string;
  amount: number;
  currency: string;
  provider_reference: string;
  created_at: string;
  installmentNumber?: number;
  dueDate?: string;
  dealId?: string;
  dealStatus?: string;
  error?: string;
};

export default function PaymentReconciliation() {
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [reconciling, setReconciling] = useState<string | null>(null);
  const [message, setMessage] = useState('');

  const loadPayments = useCallback(async () => {
    setRefreshing(true);
    setMessage('');

    try {
      const { data: paymentRows, error: paymentError } = await supabase
        .from('deal_installment_payments')
        .select('id, installment_id, amount, currency, provider_reference, created_at')
        .eq('status', 'pending')
        .eq('provider', 'paystack')
        .order('created_at', { ascending: false });

      if (paymentError) throw paymentError;

      const rows: PaymentRow[] = (paymentRows || []).map((payment: any) => ({
        ...payment,
        amount: Number(payment.amount),
      }));

      if (!rows.length) {
        setPayments([]);
        return;
      }

      const installmentIds = [...new Set(rows.map(row => row.installment_id))];

      const { data: installments, error: installmentError } = await supabase
        .from('deal_installments')
        .select('id, plan_id, installment_number, due_date')
        .in('id', installmentIds);

      if (installmentError) throw installmentError;

      const installmentMap = new Map((installments || []).map((item: any) => [item.id, item]));
      const planIds = [...new Set((installments || []).map((item: any) => item.plan_id))];

      const { data: plans, error: planError } = await supabase
        .from('deal_installment_plans')
        .select('id, deal_id')
        .in('id', planIds);

      if (planError) throw planError;

      const planMap = new Map((plans || []).map((plan: any) => [plan.id, plan]));
      const dealIds = [...new Set((plans || []).map((plan: any) => plan.deal_id))];

      const { data: deals, error: dealError } = await supabase
        .from('deals')
        .select('id, status')
        .in('id', dealIds);

      if (dealError) throw dealError;

      const dealMap = new Map((deals || []).map((deal: any) => [deal.id, deal]));

      setPayments(rows.map(row => {
        const installment: any = installmentMap.get(row.installment_id);
        const plan: any = installment ? planMap.get(installment.plan_id) : null;
        const deal: any = plan ? dealMap.get(plan.deal_id) : null;

        return {
          ...row,
          installmentNumber: installment?.installment_number,
          dueDate: installment?.due_date,
          dealId: plan?.deal_id,
          dealStatus: deal?.status,
          error: !installment || !plan || !deal ? 'Related deal records could not be loaded.' : undefined,
        };
      }));
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    loadPayments();
  }, [loadPayments]);

  const reconcile = async (paymentId: string) => {
    if (reconciling) return;

    setReconciling(paymentId);
    setMessage('');

    try {
      const { data, error } = await supabase.functions.invoke('reconcile-deal-payment', {
        body: { installment_payment_id: paymentId },
      });

      if (error) throw error;

      if (!data?.success) {
        throw new Error(data?.error || data?.message || 'Reconciliation was not confirmed.');
      }

      setMessage(data.already_processed
        ? 'This payment was already reconciled successfully.'
        : 'Paystack payment verified and reconciliation completed.');

      await loadPayments();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setReconciling(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h2 className="text-xl font-black text-paper">Payment Reconciliation</h2>
          <p className="text-sm text-paper/45 mt-1">
            Verify pending installment payments against Paystack records.
          </p>
        </div>

        <button
          onClick={loadPayments}
          disabled={refreshing}
          className="flex items-center gap-2 rounded-xl border border-white/10 px-4 py-2.5 text-sm font-semibold text-paper/70 hover:bg-white/5 disabled:opacity-50"
        >
          <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
          Refresh
        </button>
      </div>

      <div className="rounded-2xl border border-gold/15 bg-gold/5 p-4 flex gap-3">
        <ShieldCheck className="w-5 h-5 text-gold flex-shrink-0 mt-0.5" />
        <p className="text-xs leading-relaxed text-paper/60">
          Reconciliation checks the transaction directly with Paystack and passes verified
          payment data through the existing payment webhook. Do not manually mark payments
          as successful or ask customers to pay again while a payment is being investigated.
        </p>
      </div>

      {message && (
        <div className="rounded-xl border border-white/10 bg-white/5 p-3 flex gap-2 text-sm text-paper/75">
          <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-gold" />
          <span>{message}</span>
        </div>
      )}

      {loading ? (
        <div className="py-16 text-center text-paper/40 text-sm">Loading pending payments...</div>
      ) : payments.length === 0 ? (
        <div className="rounded-2xl border border-white/8 bg-slate/10 p-10 text-center">
          <CheckCircle2 className="w-9 h-9 text-gold mx-auto mb-3" />
          <h3 className="font-bold text-paper">No pending Paystack installment payments</h3>
          <p className="text-xs text-paper/40 mt-2">There are currently no pending installment reservations to reconcile.</p>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center gap-2 text-xs text-paper/40">
            <Search className="w-3.5 h-3.5" />
            {payments.length} pending payment{payments.length === 1 ? '' : 's'}
          </div>

          {payments.map(payment => (
            <div key={payment.id} className="rounded-2xl border border-white/8 bg-slate/10 p-4 space-y-4">
              <div className="flex flex-wrap justify-between gap-3">
                <div>
                  <p className="text-sm font-bold text-paper">
                    {payment.installmentNumber
                      ? `Installment ${payment.installmentNumber}`
                      : 'Installment payment'}
                  </p>
                  <p className="text-[11px] text-paper/35 mt-1">
                    Deal: {payment.dealId || 'Unavailable'}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-lg font-black text-gold">{formatNaira(payment.amount)}</p>
                  <span className="text-[10px] uppercase tracking-wider text-amber-400">Pending</span>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <p className="text-paper/35 mb-1">Paystack reference</p>
                  <p className="text-paper/75 break-all font-mono">{payment.provider_reference}</p>
                </div>
                <div>
                  <p className="text-paper/35 mb-1">Created</p>
                  <p className="text-paper/75">
                    {new Date(payment.created_at).toLocaleString()}
                  </p>
                </div>
                <div>
                  <p className="text-paper/35 mb-1">Due date</p>
                  <p className="text-paper/75">
                    {payment.dueDate ? new Date(payment.dueDate).toLocaleDateString() : 'Unavailable'}
                  </p>
                </div>
                <div>
                  <p className="text-paper/35 mb-1">Deal status</p>
                  <p className="text-paper/75">{payment.dealStatus || 'Unavailable'}</p>
                </div>
              </div>

              {payment.error && (
                <p className="text-xs text-danger">{payment.error}</p>
              )}

              <button
                onClick={() => reconcile(payment.id)}
                disabled={!!reconciling || !!payment.error}
                className="w-full sm:w-auto rounded-xl bg-gold px-5 py-3 text-xs font-bold text-ink hover:bg-gold/90 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                {reconciling === payment.id ? 'Verifying with Paystack...' : 'Verify and reconcile payment'}
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
