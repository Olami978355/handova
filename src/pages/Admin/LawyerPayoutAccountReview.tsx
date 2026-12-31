import React, { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Loader2, RefreshCw, ShieldCheck, XCircle } from 'lucide-react';
import { supabase, requireValidSession } from '../../lib/supabase';

const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };

interface PayoutAccount {
  id: string;
  lawyer_id: string;
  account_name: string;
  account_number: string;
  bank_code: string;
  bank_name: string | null;
  verification_status: string;
  review_note: string | null;
  created_at: string;
  lawyer: { full_name?: string; email?: string } | null;
}

export default function LawyerPayoutAccountReview() {
  const [accounts, setAccounts] = useState<PayoutAccount[]>([]);
  const [loading, setLoading] = useState(true);
  const [working, setWorking] = useState<string | null>(null);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      if (!(await requireValidSession())) throw new Error('Please sign in again.');
      const { data, error: invokeError } = await supabase.functions.invoke(
        'review-lawyer-payout-account',
        { body: { action: 'list' } },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (data?.error) throw new Error(data.error);
      setAccounts(data?.accounts || []);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load payout accounts.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const review = async (account: PayoutAccount, decision: 'approve' | 'reject') => {
    const promptText = decision === 'reject'
      ? window.prompt('Reason for rejecting this payout account:')
      : window.prompt('Optional review note (leave blank if none):') ?? '';
    if (promptText === null) return;
    if (decision === 'reject' && !promptText.trim()) {
      window.alert('A rejection reason is required.');
      return;
    }

    setWorking(account.lawyer_id);
    setError('');
    try {
      if (!(await requireValidSession())) throw new Error('Please sign in again.');
      const { data, error: invokeError } = await supabase.functions.invoke(
        'review-lawyer-payout-account',
        {
          body: {
            lawyer_id: account.lawyer_id,
            decision,
            review_note: promptText.trim(),
          },
        },
      );
      if (invokeError) throw new Error(invokeError.message);
      if (data?.error) throw new Error(data.error);
      await load();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Review action failed.');
    } finally {
      setWorking(null);
    }
  };

  return (
    <section className="space-y-4" style={font}>
      <div className="flex items-center justify-between gap-3">
        <div>
          <h3 className="text-[15px] font-bold text-paper">Lawyer payout accounts</h3>
          <p className="text-[11px] text-paper/40 mt-1">
            Bank details require administrator approval before a Paystack subaccount is created.
          </p>
        </div>
        <button onClick={() => void load()} disabled={loading}
          className="p-2 rounded-lg bg-white/5 text-paper/60 hover:text-paper disabled:opacity-40"
          aria-label="Refresh payout accounts">
          <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
        </button>
      </div>

      {error && (
        <div className="p-3 rounded-xl border border-danger/20 bg-danger/10 text-danger text-[12px]">
          {error}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-8"><Loader2 className="w-5 h-5 animate-spin text-gold" /></div>
      ) : accounts.length === 0 ? (
        <div className="p-6 rounded-xl border border-white/6 bg-slate/20 text-center">
          <ShieldCheck className="w-7 h-7 text-paper/20 mx-auto mb-2" />
          <p className="text-[12px] text-paper/45">No payout accounts awaiting review.</p>
        </div>
      ) : accounts.map((account) => (
        <article key={account.id} className="p-4 rounded-xl border border-white/8 bg-slate/20 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[13px] font-bold text-paper">
                {account.lawyer?.full_name || 'Lawyer'}
              </p>
              <p className="text-[11px] text-paper/40">{account.lawyer?.email || account.lawyer_id}</p>
            </div>
            <span className={`text-[10px] uppercase tracking-wide rounded-full px-2 py-1 ${
              account.verification_status === 'processing'
                ? 'bg-amber-500/10 text-amber-400'
                : 'bg-gold/10 text-gold'
            }`}>
              {account.verification_status === 'processing'
                ? 'Needs manual reconciliation'
                : account.verification_status.replace('_', ' ')}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="rounded-lg bg-white/3 p-3">
              <p className="text-[9px] uppercase tracking-wider text-paper/35 mb-1">Account name</p>
              <p className="text-[12px] text-paper">{account.account_name}</p>
            </div>
            <div className="rounded-lg bg-white/3 p-3">
              <p className="text-[9px] uppercase tracking-wider text-paper/35 mb-1">Account number</p>
              <p className="text-[12px] font-mono text-paper">{account.account_number}</p>
            </div>
            <div className="rounded-lg bg-white/3 p-3 sm:col-span-2">
              <p className="text-[9px] uppercase tracking-wider text-paper/35 mb-1">Bank</p>
              <p className="text-[12px] text-paper">{account.bank_name || account.bank_code}</p>
            </div>
          </div>

          {account.review_note && (
            <p className="text-[11px] text-paper/45">Previous note: {account.review_note}</p>
          )}

          {account.verification_status === 'processing' ? (
            <div className="rounded-lg border border-amber-500/20 bg-amber-500/5 p-3">
              <p className="text-[11px] font-bold text-amber-400">
                Manual reconciliation required
              </p>
              <p className="text-[11px] text-paper/55 mt-1">
                An earlier approval may have created a Paystack subaccount without saving its reference. Check Paystack and reconcile the existing subaccount before changing this account. Do not approve again.
              </p>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2">
              <button onClick={() => void review(account, 'reject')}
                disabled={working === account.lawyer_id}
                className="flex-1 min-w-[110px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg border border-danger/20 bg-danger/10 text-danger text-[11px] font-bold disabled:opacity-40">
                {working === account.lawyer_id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <XCircle className="w-3.5 h-3.5" />}
                Reject
              </button>
              <button onClick={() => void review(account, 'approve')}
                disabled={working === account.lawyer_id}
                className="flex-1 min-w-[140px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-lg bg-gold text-paper text-[11px] font-bold disabled:opacity-40">
                {working === account.lawyer_id ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <CheckCircle2 className="w-3.5 h-3.5" />}
                Approve bank & create subaccount
              </button>
            </div>
          )}
        </article>
      ))}
    </section>
  );
}
