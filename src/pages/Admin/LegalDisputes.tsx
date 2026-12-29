import React, { useCallback, useEffect, useState } from 'react';
import { AlertCircle, RefreshCw, Scale, FileText, CheckCircle2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';

type LegalDispute = {
  id: string;
  request_id: string;
  status: string;
  agreed_scope: string;
  agreed_fee_ngn: number;
  delivery_days: number;
  dispute_reason: string;
  dispute_raised_at: string;
  request_title: string;
  request_description: string;
  service_type: string;
  property_location: string | null;
  client_name: string | null;
  lawyer_name: string | null;
  documents: {
    file_name: string;
    mime_type: string;
    file_size: number;
    document_type: string;
    uploaded_at: string;
  }[];
  review: {
    outcome: string;
    resolution_note: string;
    reviewed_at: string;
  } | null;
};

const outcomes = [
  { value: 'platform_guidance', label: 'Platform guidance provided' },
  { value: 'external_resolution_recommended', label: 'External resolution recommended' },
  { value: 'no_platform_action', label: 'No further platform action' },
  { value: 'insufficient_information', label: 'Insufficient information' },
];

const panel = 'bg-slate/20 border border-white/8 rounded-2xl p-5';
const field = 'w-full bg-black/25 border border-white/10 rounded-xl px-3 py-3 text-[13px] text-paper outline-none focus:border-gold/60';

export default function LegalDisputes() {
  const [items, setItems] = useState<LegalDispute[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState('');
  const [outcome, setOutcome] = useState('platform_guidance');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    const { data, error: rpcError } = await supabase.rpc('admin_list_legal_disputes');
    if (rpcError) setError(rpcError.message);
    else {
      const rows = (Array.isArray(data) ? data : []) as LegalDispute[];
      setItems(rows);
      setSelected(current => rows.some(row => row.id === current) ? current : rows[0]?.id || '');
    }
    setLoading(false);
  }, []);

  useEffect(() => { void load(); }, [load]);

  const active = items.find(item => item.id === selected);

  const submitReview = async () => {
    if (!active || note.trim().length < 20 || note.trim().length > 2000) {
      window.alert('Enter an explanation between 20 and 2000 characters.');
      return;
    }
    if (!window.confirm('Record this administrative review and notify both participants? The engagement will remain disputed.')) return;

    setSaving(true);
    const { error: saveError } = await supabase.rpc('admin_resolve_legal_dispute', {
      p_engagement_id: active.id,
      p_outcome: outcome,
      p_resolution_note: note.trim(),
    });
    setSaving(false);

    if (saveError) {
      window.alert(saveError.message);
      return;
    }
    setNote('');
    await load();
    window.alert('Administrative review recorded. Both participants were notified.');
  };

  if (loading) return <div className="py-16 text-center text-paper/40">Loading legal disputes…</div>;

  return (
    <div className="space-y-5 pb-20">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-xl font-black text-paper flex items-center gap-2"><Scale className="w-5 h-5 text-gold" /> Legal Disputes</h2>
          <p className="text-xs text-paper/40 mt-1">Administrative review only — not legal adjudication.</p>
        </div>
        <button onClick={() => void load()} className="px-4 py-2 rounded-xl border border-white/10 text-paper/60 text-xs flex items-center gap-2">
          <RefreshCw className="w-3.5 h-3.5" /> Refresh
        </button>
      </div>

      <div className="rounded-xl border border-gold/20 bg-gold/5 p-4 text-xs text-paper/60 leading-relaxed">
        This queue is separate from financial disputes. Do not determine legal fault, release funds, issue refunds, or access private client/lawyer documents here. Recording a review does not change the engagement status.
      </div>

      {error && <div className="rounded-xl border border-danger/30 bg-danger/5 p-4 text-sm text-danger flex gap-2"><AlertCircle className="w-4 h-4 shrink-0" />{error}</div>}

      {!items.length ? (
        <div className={`${panel} text-center py-12`}>
          <CheckCircle2 className="w-8 h-8 text-gold mx-auto mb-3" />
          <p className="text-sm font-bold text-paper">No disputed legal engagements</p>
          <p className="text-xs text-paper/35 mt-1">New disputes raised by clients or lawyers will appear here.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-[minmax(260px,0.8fr)_minmax(0,1.7fr)] gap-4">
          <div className="space-y-2">
            <p className="text-[10px] uppercase tracking-widest font-bold text-paper/30 px-1">{items.length} disputed engagement(s)</p>
            {items.map(item => (
              <button key={item.id} onClick={() => setSelected(item.id)}
                className={`w-full text-left rounded-xl border p-4 transition-colors ${selected === item.id ? 'border-gold/50 bg-gold/8' : 'border-white/8 bg-slate/15 hover:border-white/20'}`}>
                <p className="text-sm font-bold text-paper">{item.request_title}</p>
                <p className="text-[11px] text-paper/40 mt-1">{item.client_name || 'Client'} · {item.lawyer_name || 'Lawyer'}</p>
                <p className="text-[10px] text-paper/25 mt-2">{new Date(item.dispute_raised_at).toLocaleString('en-NG')}</p>
                {item.review && <span className="inline-block mt-2 text-[9px] uppercase tracking-wider text-gold">Review recorded</span>}
              </button>
            ))}
          </div>

          {active && <div className="space-y-4">
            <section className={panel}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-[10px] uppercase tracking-widest text-gold font-bold">Dispute context</p>
                  <h3 className="text-lg font-bold text-paper mt-1">{active.request_title}</h3>
                </div>
                <span className="text-[10px] text-danger border border-danger/20 rounded-full px-2 py-1">Disputed</span>
              </div>
              <p className="text-xs text-paper/55 leading-relaxed mt-3 whitespace-pre-wrap">{active.request_description}</p>
              <div className="grid sm:grid-cols-2 gap-3 mt-4 text-xs">
                <div><p className="text-paper/30">Client</p><p className="text-paper mt-1">{active.client_name || 'Unknown'}</p></div>
                <div><p className="text-paper/30">Lawyer</p><p className="text-paper mt-1">{active.lawyer_name || 'Unknown'}</p></div>
                <div><p className="text-paper/30">Service</p><p className="text-paper mt-1">{active.service_type.replaceAll('_', ' ')}</p></div>
                <div><p className="text-paper/30">Location</p><p className="text-paper mt-1">{active.property_location || 'Not provided'}</p></div>
              </div>
            </section>

            <section className={panel}>
              <p className="text-[10px] uppercase tracking-widest text-paper/30 font-bold mb-2">Agreed scope</p>
              <p className="text-xs text-paper/65 leading-relaxed whitespace-pre-wrap">{active.agreed_scope}</p>
              <div className="text-[11px] text-paper/35 mt-3">Agreed professional fee: ₦{Number(active.agreed_fee_ngn).toLocaleString('en-NG')} · {active.delivery_days} delivery day(s)</div>
            </section>

            <section className={`${panel} border-danger/20`}>
              <p className="text-[10px] uppercase tracking-widest text-danger font-bold mb-2">Reported dispute reason</p>
              <p className="text-sm text-paper/75 leading-relaxed whitespace-pre-wrap">{active.dispute_reason}</p>
              <p className="text-[10px] text-paper/30 mt-3">Raised {new Date(active.dispute_raised_at).toLocaleString('en-NG')}</p>
            </section>

            <section className={panel}>
              <p className="text-[10px] uppercase tracking-widest text-paper/30 font-bold mb-3">Attached document metadata</p>
              {active.documents?.length ? active.documents.map((doc, index) => (
                <div key={`${doc.file_name}-${index}`} className="flex items-center gap-3 py-2 border-b border-white/5 last:border-0">
                  <FileText className="w-4 h-4 text-gold shrink-0" />
                  <div className="min-w-0">
                    <p className="text-xs text-paper truncate">{doc.file_name}</p>
                    <p className="text-[10px] text-paper/30">{doc.document_type.replaceAll('_', ' ')} · {(doc.file_size / 1024).toFixed(0)} KB · {doc.mime_type}</p>
                  </div>
                </div>
              )) : <p className="text-xs text-paper/30">No documents attached.</p>}
              <p className="text-[10px] text-paper/25 mt-3">File contents and storage links are intentionally not exposed in this admin review.</p>
            </section>

            {active.review ? (
              <section className={`${panel} border-gold/25`}>
                <p className="text-xs font-bold text-gold">Administrative review already recorded</p>
                <p className="text-xs text-paper/65 mt-2">{active.review.outcome.replaceAll('_', ' ')}</p>
                <p className="text-sm text-paper/75 mt-2 whitespace-pre-wrap">{active.review.resolution_note}</p>
                <p className="text-[10px] text-paper/30 mt-3">{new Date(active.review.reviewed_at).toLocaleString('en-NG')}</p>
              </section>
            ) : (
              <section className={panel}>
                <p className="text-sm font-bold text-paper mb-1">Record administrative review</p>
                <p className="text-[11px] text-paper/35 mb-4">This is a platform-handling outcome, not a finding on professional conduct or legal liability.</p>
                <label className="block text-[11px] text-paper/45 mb-2">Outcome</label>
                <select className={field} value={outcome} onChange={e => setOutcome(e.target.value)}>
                  {outcomes.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
                </select>
                <label className="block text-[11px] text-paper/45 mt-4 mb-2">Explanation to both participants (20–2000 characters)</label>
                <textarea className={`${field} min-h-32 resize-y`} value={note} onChange={e => setNote(e.target.value)} maxLength={2000}
                  placeholder="Explain the platform's administrative position and any appropriate next steps. Avoid deciding legal fault." />
                <div className="flex items-center justify-between gap-3 mt-2">
                  <span className="text-[10px] text-paper/25">{note.trim().length}/2000</span>
                  <button disabled={saving || note.trim().length < 20} onClick={() => void submitReview()}
                    className="px-5 py-3 rounded-xl bg-gold text-ink text-xs font-extrabold disabled:opacity-40">
                    {saving ? 'Recording…' : 'Record review & notify parties'}
                  </button>
                </div>
              </section>
            )}
          </div>}
        </div>
      )}
    </div>
  );
}
