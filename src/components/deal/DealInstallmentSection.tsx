import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { CalendarDays, CheckCircle2, Clock, Plus, Loader2, Wallet } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { formatNaira } from '../../utils/format';
import { useToast } from '../../hooks/useToast';
import { InstallmentPayButton } from '../payment/InstallmentPayButton';

interface Installment {
  id: string;
  installment_number: number;
  amount: number;
  amount_paid: number;
  due_date: string;
  status: string;
  paid_at: string | null;
}

interface InstallmentPlan {
  id: string;
  deal_id: string;
  version: number;
  created_by: string;
  buyer_user_id: string;
  seller_user_id: string;
  total_amount: number;
  status: string;
  notes: string | null;
  installments: Installment[];
}

interface DealInstallmentSectionProps {
  dealId: string;
  totalAmount: number;
  userId: string;
  canParticipate: boolean;
  dealStatus: string;
  onFullPaymentAvailabilityChange: (available: boolean) => void;
}

interface ScheduleRow {
  amount: string;
  due_date: string;
}

export function DealInstallmentSection({
  dealId,
  totalAmount,
  userId,
  canParticipate,
  dealStatus,
  onFullPaymentAvailabilityChange,
}: DealInstallmentSectionProps) {
  const [plan, setPlan] = useState<InstallmentPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [rows, setRows] = useState<ScheduleRow[]>([
    { amount: String(totalAmount || ''), due_date: '' },
  ]);
  const [notes, setNotes] = useState('');
  const { showToast } = useToast();

  const loadPlan = useCallback(async () => {
    if (!dealId) return;

    setLoading(true);
    onFullPaymentAvailabilityChange(false);
    try {
      const { data, error } = await supabase
        .from('deal_installment_plans')
        .select(`
          id,
          deal_id,
          version,
          created_by,
          buyer_user_id,
          seller_user_id,
          total_amount,
          status,
          notes,
          installments:deal_installments (
            id,
            installment_number,
            amount,
            amount_paid,
            due_date,
            status,
            paid_at
          )
        `)
        .eq('deal_id', dealId)
        .in('status', ['pending', 'active'])
        .order('version', { ascending: false })
        .limit(1)
        .maybeSingle();

      if (error) throw error;

      if (data) {
        onFullPaymentAvailabilityChange(false);
        const result = data as unknown as InstallmentPlan;
        result.installments = [...(result.installments || [])].sort(
          (a, b) => a.installment_number - b.installment_number,
        );
        setPlan(result);
      } else {
        setPlan(null);
        onFullPaymentAvailabilityChange(true);
      }
    } catch (error) {
      onFullPaymentAvailabilityChange(false);
      console.error('Installment plan load failed:', error);
      showToast('Unable to load the installment schedule.', true);
    } finally {
      setLoading(false);
    }
  }, [dealId, showToast, onFullPaymentAvailabilityChange]);

  useEffect(() => {
    void loadPlan();
  }, [loadPlan]);

  const scheduleTotal = useMemo(
    () => rows.reduce((sum, row) => sum + (Number(row.amount) || 0), 0),
    [rows],
  );

  const paidTotal = useMemo(
    () => (plan?.installments || []).reduce(
      (sum, item) => sum + Number(item.amount_paid || 0),
      0,
    ),
    [plan],
  );

  const outstandingTotal = Math.max(0, Number(plan?.total_amount || 0) - paidTotal);

  const updateRow = (index: number, field: keyof ScheduleRow, value: string) => {
    setRows((current) =>
      current.map((row, i) => i === index ? { ...row, [field]: value } : row),
    );
  };

  const createPlan = async () => {
    if (!canParticipate || saving) return;

    if (!rows.length || rows.some(
      (row) => !row.amount || Number(row.amount) <= 0 || !row.due_date,
    )) {
      showToast('Enter a valid amount and due date for every installment.', true);
      return;
    }

    if (Math.round(scheduleTotal * 100) !== Math.round(totalAmount * 100)) {
      showToast(
        `The schedule must total ${formatNaira(totalAmount)}.`,
        true,
      );
      return;
    }

    const dates = rows.map((row) => row.due_date);
    if (dates.some((date, index) => index > 0 && date < dates[index - 1])) {
      showToast('Installment due dates must be in chronological order.', true);
      return;
    }

    setSaving(true);
    try {
      const installments = rows.map((row, index) => ({
        installment_number: index + 1,
        amount: Number(row.amount),
        due_date: row.due_date,
      }));

      const { data, error } = await supabase.rpc(
        'handova_create_deal_installment_plan',
        {
          p_deal_id: dealId,
          p_installments: installments,
          p_notes: notes.trim() || null,
        },
      );

      if (error) throw error;
      if (!data) throw new Error('The installment proposal was not created.');

      showToast('Installment schedule proposed. It now needs the other party’s acceptance.');
      await loadPlan();
    } catch (error) {
      console.error('Installment proposal failed:', error);
      showToast(
        error instanceof Error ? error.message : 'Unable to propose installment schedule.',
        true,
      );
    } finally {
      setSaving(false);
    }
  };

  const acceptPlan = async () => {
    if (!plan || saving) return;

    setSaving(true);
    try {
      const { error } = await supabase.rpc(
        'handova_accept_deal_installment_plan',
        { p_plan_id: plan.id },
      );

      if (error) throw error;

      showToast('Installment schedule accepted.');
      await loadPlan();
    } catch (error) {
      console.error('Installment acceptance failed:', error);
      showToast(
        error instanceof Error ? error.message : 'Unable to accept this schedule.',
        true,
      );
    } finally {
      setSaving(false);
    }
  };

  if (dealStatus !== 'pending_payment' || !canParticipate) return null;

  return (
    <section className="p-5 sm:p-6 bg-white/[0.035] border border-white/10 rounded-2xl">
      <div className="flex items-start gap-3 mb-5">
        <div className="w-9 h-9 rounded-xl bg-gold/15 flex items-center justify-center">
          <CalendarDays className="w-4 h-4 text-gold" />
        </div>
        <div>
          <h3 className="text-[14px] font-bold text-paper">Installment Payment Schedule</h3>
          <p className="text-[12px] text-paper/45 mt-1">
            Agree on a payment schedule before the tenant starts paying.
          </p>
        </div>
      </div>

      {loading ? (
        <div className="flex items-center gap-2 text-[12px] text-paper/45">
          <Loader2 className="w-4 h-4 animate-spin" />
          Loading installment schedule...
        </div>
      ) : !plan ? (
        <div>
          <p className="text-[12px] text-paper/55 mb-4">
            No installment schedule has been proposed. Either deal party can propose
            a schedule totalling {formatNaira(totalAmount)}.
          </p>

          <div className="space-y-3">
            {rows.map((row, index) => (
              <div key={index} className="grid grid-cols-1 sm:grid-cols-[1fr_1fr_auto] gap-2">
                <label className="block">
                  <span className="block text-[10px] text-paper/40 mb-1">
                    Installment {index + 1} amount (₦)
                  </span>
                  <input
                    type="number"
                    min="0.01"
                    step="0.01"
                    value={row.amount}
                    onChange={(event) => updateRow(index, 'amount', event.target.value)}
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-[12px] text-paper outline-none focus:border-gold/40"
                    placeholder="Amount"
                  />
                </label>

                <label className="block">
                  <span className="block text-[10px] text-paper/40 mb-1">Due date</span>
                  <input
                    type="date"
                    value={row.due_date}
                    onChange={(event) => updateRow(index, 'due_date', event.target.value)}
                    className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-[12px] text-paper outline-none focus:border-gold/40"
                  />
                </label>

                {rows.length > 1 && (
                  <button
                    type="button"
                    onClick={() => setRows((current) => current.filter((_, i) => i !== index))}
                    className="self-end px-3 py-2.5 text-[11px] text-danger hover:bg-danger/10 rounded-lg"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between gap-3 mt-4 p-3 rounded-xl bg-black/20">
            <span className="text-[11px] text-paper/45">Schedule total</span>
            <span className={`text-[13px] font-bold tabular-nums ${
              Math.round(scheduleTotal * 100) === Math.round(totalAmount * 100)
                ? 'text-gold'
                : 'text-danger'
            }`}>
              {formatNaira(scheduleTotal)}
            </span>
          </div>

          <label className="block mt-3">
            <span className="block text-[10px] text-paper/40 mb-1">Additional terms (optional)</span>
            <textarea
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
              rows={2}
              maxLength={1000}
              placeholder="Add any agreed installment terms..."
              className="w-full bg-white/5 border border-white/10 rounded-lg px-3 py-2.5 text-[12px] text-paper outline-none focus:border-gold/40 resize-y"
            />
          </label>

          <div className="flex flex-wrap gap-2 mt-4">
            <button
              type="button"
              onClick={() => setRows((current) => [
                ...current,
                { amount: '', due_date: '' },
              ])}
              className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg border border-white/10 text-[11px] font-semibold text-paper/65 hover:bg-white/5"
            >
              <Plus className="w-3.5 h-3.5" />
              Add installment
            </button>

            <button
              type="button"
              onClick={createPlan}
              disabled={saving || Math.round(scheduleTotal * 100) !== Math.round(totalAmount * 100)}
              className="flex-1 min-w-[150px] flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-gold text-ink text-[12px] font-bold disabled:opacity-40"
            >
              {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : null}
              Propose schedule
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
            <div>
              <p className="text-[10px] text-paper/40 uppercase tracking-wider">Schedule total</p>
              <p className="text-[17px] font-black text-paper tabular-nums">
                {formatNaira(Number(plan.total_amount))}
              </p>
            </div>
            <span className={`px-3 py-1.5 rounded-full text-[10px] font-bold uppercase tracking-wide ${
              plan.status === 'active'
                ? 'bg-gold/15 text-gold'
                : 'bg-white/10 text-paper/60'
            }`}>
              {plan.status === 'active' ? 'Accepted' : 'Awaiting acceptance'}
            </span>
          </div>

          {plan.notes && (
            <p className="text-[12px] text-paper/55 mb-4 p-3 rounded-lg bg-black/20">
              {plan.notes}
            </p>
          )}

          {plan.status === 'pending' && (
            <div className="mb-4 p-3 rounded-xl border border-gold/20 bg-gold/5">
              {plan.created_by === userId ? (
                <p className="text-[12px] text-paper/60">
                  Your proposed schedule is waiting for the other deal party to accept it.
                </p>
              ) : (
                <>
                  <p className="text-[12px] text-paper/65 mb-3">
                    The other party has proposed this schedule. Review the amounts and due dates before accepting.
                  </p>
                  <button
                    type="button"
                    onClick={acceptPlan}
                    disabled={saving}
                    className="w-full flex items-center justify-center gap-2 rounded-lg bg-gold text-ink font-bold text-[12px] py-3 disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                    Accept installment schedule
                  </button>
                </>
              )}
            </div>
          )}

          <div className="space-y-2">
            {plan.installments.map((item) => {
              const amount = Number(item.amount);
              const paid = Number(item.amount_paid || 0);
              const remaining = Math.max(0, amount - paid);
              const canPay = plan.status === 'active'
                && ['pending', 'partially_paid', 'overdue'].includes(item.status)
                && remaining > 0;

              return (
                <div key={item.id} className="p-3 rounded-xl bg-black/20 border border-white/5">
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <p className="text-[12px] font-bold text-paper">
                        Installment {item.installment_number}
                      </p>
                      <p className="text-[10px] text-paper/40 mt-1 flex items-center gap-1">
                        <Clock className="w-3 h-3" />
                        Due {new Date(`${item.due_date}T00:00:00`).toLocaleDateString('en-NG', {
                          day: 'numeric',
                          month: 'short',
                          year: 'numeric',
                        })}
                      </p>
                    </div>
                    <span className={`text-[10px] font-bold uppercase ${
                      item.status === 'paid' ? 'text-gold'
                        : item.status === 'overdue' ? 'text-danger'
                        : 'text-paper/45'
                    }`}>
                      {item.status.replace('_', ' ')}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-3 mt-3">
                    <div>
                      <p className="text-[10px] text-paper/35">Installment amount</p>
                      <p className="text-[13px] font-bold text-paper tabular-nums">
                        {formatNaira(amount)}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="text-[10px] text-paper/35">Outstanding</p>
                      <p className="text-[13px] font-bold text-gold tabular-nums">
                        {formatNaira(remaining)}
                      </p>
                    </div>
                  </div>

                  {canPay && (
                    <InstallmentPayButton
                      installmentId={item.id}
                      amount={remaining}
                      className="w-full mt-3"
                    />
                  )}

                  {item.status === 'overdue' && remaining > 0 && (
                    <p className="mt-2 text-[10px] text-danger">
                      This overdue installment is unpaid and can still be paid.
                    </p>
                  )}

                  {item.status === 'partially_paid' && remaining > 0 && (
                    <p className="mt-2 text-[10px] text-paper/40">
                      You can pay the remaining balance in one payment or make another partial payment.
                    </p>
                  )}
                </div>
              );
            })}
          </div>

          <div className="grid grid-cols-2 gap-3 mt-4">
            <div className="p-3 rounded-xl bg-black/20">
              <p className="text-[10px] text-paper/40">Paid</p>
              <p className="text-[13px] font-bold text-gold tabular-nums">{formatNaira(paidTotal)}</p>
            </div>
            <div className="p-3 rounded-xl bg-black/20">
              <p className="text-[10px] text-paper/40">Remaining</p>
              <p className="text-[13px] font-bold text-paper tabular-nums">{formatNaira(outstandingTotal)}</p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
