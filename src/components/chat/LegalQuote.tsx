import React, { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';

const naira = (n: number) => '₦' + Number(n).toLocaleString('en-NG');
const field = 'w-full rounded-lg border border-white/10 bg-white/5 px-3 py-2.5 text-base sm:text-sm text-paper outline-none focus:border-gold/50';

export function QuoteCard({ offerId }: { offerId: string }) {
  const { user } = useAuth();
  const [offer, setOffer] = useState<any>(null);
  const [job, setJob] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    const [o, e] = await Promise.all([
      supabase.from('legal_service_offers').select('lawyer_id, scope_of_work, fee_ngn, delivery_days, status, created_at').eq('id', offerId).maybeSingle(),
      supabase.from('legal_engagements').select('id, status').eq('offer_id', offerId).maybeSingle(),
    ]);
    setOffer(o.data);
    setJob(e.data);
  }, [offerId]);
  useEffect(() => { void load(); }, [load]);

  if (!offer) return null;
  const mine = offer.lawyer_id === user?.id;
  const expired = offer.status === 'pending' && Date.now() - Date.parse(offer.created_at) > 7 * 86400000;
  const unpaid = (offer.status === 'pending' && !expired) || job?.status === 'awaiting_payment';

  const pay = async () => {
    setBusy(true);
    setError('');
    try {
      if (offer.status === 'pending') {
        const { error: e } = await supabase.rpc('accept_legal_service_offer', { p_offer_id: offerId });
        if (e) throw new Error(e.message);
      }
      const { data, error: e } = await supabase.functions.invoke('initialize-legal-service-payment', { body: { offer_id: offerId } });
      if (e) throw new Error((await (e as any).context?.json?.().catch(() => null))?.error ?? e.message);
      if (data?.authorization_url) return window.location.assign(data.authorization_url);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment failed');
      await load();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="w-72 rounded-2xl border border-gold/25 bg-[#14181e] p-4 text-paper">
      <p className="text-2xl font-extrabold tabular-nums">{naira(offer.fee_ngn)}</p>
      <p className="mt-1 text-xs text-paper/40">{offer.delivery_days} days</p>
      <p className="mt-3 whitespace-pre-wrap text-sm text-paper/70">{offer.scope_of_work}</p>
      {error && <p className="mt-2 text-xs text-danger">{error}</p>}
      {unpaid && !mine && (
        <>
          <button onClick={pay} disabled={busy} className="mt-3 w-full rounded-xl bg-gold py-3 text-sm font-bold text-ink disabled:opacity-50">
            {busy ? 'Opening Paystack...' : 'Pay'}
          </button>
          <p className="mt-2 text-[11px] text-paper/35">Fees added. Paid to the lawyer.</p>
        </>
      )}
      {unpaid && mine && <p className="mt-3 text-xs text-gold">Awaiting payment</p>}
      {expired && <p className="mt-3 text-xs text-paper/35">Expired</p>}
      {['declined', 'withdrawn'].includes(offer.status) && <p className="mt-3 text-xs capitalize text-paper/35">{offer.status}</p>}
      {job && job.status !== 'awaiting_payment' && (
        <Link to={'/legal/engagement/' + job.id} className="mt-3 block rounded-xl border border-white/10 py-3 text-center text-sm font-bold">Open case</Link>
      )}
    </div>
  );
}

export function QuoteButton({ conversationId }: { conversationId: string }) {
  const { user } = useAuth();
  const [client, setClient] = useState('');
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    supabase.from('conversations').select('participant_ids, legal_lawyer_id').eq('id', conversationId).maybeSingle()
      .then(({ data }) => {
        if (data && data.legal_lawyer_id === user?.id) setClient(data.participant_ids.find((id: string) => id !== user?.id) ?? '');
      });
  }, [conversationId, user?.id]);

  if (!client) return null;

  const send = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const v = new FormData(event.currentTarget);
    setBusy(true);
    setError('');
    const { error: e } = await supabase.rpc('handova_send_legal_quote', {
      p_conversation: conversationId, p_title: v.get('title'), p_scope: v.get('scope'),
      p_fee: Number(v.get('fee')), p_days: Number(v.get('days')),
    });
    setBusy(false);
    if (e) return setError(e.message);
    setOpen(false);
    await supabase.functions.invoke('send-notification', {
      body: { user_ids: [client], title: 'New Message', body: 'You have a quote', link: '/messages?id=' + conversationId, type: 'new_message' },
    });
  };

  if (!open) return <button onClick={() => setOpen(true)} className="mb-2 rounded-xl border border-gold/25 px-3 py-2 text-xs font-bold text-gold">Send quote</button>;
  return (
    <form onSubmit={send} className="mb-2 space-y-2 rounded-xl border border-white/10 p-3">
      <input name="title" required minLength={5} maxLength={160} placeholder="Job title" className={field} />
      <textarea name="scope" required minLength={20} maxLength={10000} rows={2} placeholder="What's included" className={field} />
      <div className="flex gap-2">
        <input name="fee" type="number" required min={1000} step={1} placeholder="Fee (₦)" className={field} />
        <input name="days" type="number" required min={1} max={365} placeholder="Days" className={field} />
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
      <div className="flex gap-2">
        <button type="button" onClick={() => setOpen(false)} className="flex-1 py-2.5 text-xs text-paper/40">Cancel</button>
        <button disabled={busy} className="flex-1 rounded-lg bg-gold py-2.5 text-xs font-bold text-ink disabled:opacity-50">Send</button>
      </div>
    </form>
  );
}
