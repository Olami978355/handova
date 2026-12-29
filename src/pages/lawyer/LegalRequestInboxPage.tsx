import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Scale, Loader2, RefreshCw, FileText, MessageSquare,
  Clock3, MapPin, CalendarDays, Send, AlertCircle,
  CheckCircle2, ChevronRight, Inbox
} from 'lucide-react';
import { supabase, requireValidSession } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';

interface LegalRequest {
  id: string;
  client_id: string;
  lawyer_id: string;
  service_type: string;
  title: string;
  description: string;
  property_location: string | null;
  preferred_completion_date: string | null;
  status: string;
  created_at: string;
}

interface LegalOffer {
  id: string;
  request_id: string;
  lawyer_id: string;
  scope_of_work: string;
  fee_ngn: number;
  delivery_days: number;
  additional_terms: string | null;
  status: string;
  created_at: string;
}

interface ClientProfile {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
}

interface LegalEngagement {
  id: string;
  request_id: string;
  status: string;
}

const SERVICE_LABELS: Record<string, string> = {
  tenancy_agreement_review: 'Tenancy agreement review',
  property_title_review: 'Property title review',
  agreement_drafting: 'Agreement drafting',
  property_due_diligence: 'Property due diligence',
  conveyancing: 'Conveyancing',
  property_legal_advice: 'Property legal advice',
};

const formatNaira = (amount: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(amount);

const formatDate = (value: string) =>
  new Date(value).toLocaleDateString('en-NG', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

export default function LegalRequestInboxPage() {
  const { user } = useAuth();

  const [requests, setRequests] = useState<LegalRequest[]>([]);
  const [offers, setOffers] = useState<LegalOffer[]>([]);
  const [engagements, setEngagements] = useState<LegalEngagement[]>([]);
  const [clients, setClients] = useState<Record<string, ClientProfile>>({});
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [approved, setApproved] = useState<boolean | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [scope, setScope] = useState('');
  const [fee, setFee] = useState('');
  const [deliveryDays, setDeliveryDays] = useState('7');
  const [terms, setTerms] = useState('');

  const loadWorkspace = useCallback(async () => {
    if (!user) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');

    const { data: verification, error: verificationError } = await supabase
      .from('lawyer_verifications')
      .select('user_id')
      .eq('user_id', user.id)
      .eq('status', 'approved')
      .maybeSingle();

    // Approval controls new proposals, not access to existing work.
    setApproved(!verificationError && Boolean(verification));

    const { data: requestRows, error: requestError } = await supabase
      .from('legal_service_requests')
      .select('*')
      .eq('lawyer_id', user.id)
      .order('created_at', { ascending: false });

    if (requestError) {
      setError(requestError.message);
      setLoading(false);
      return;
    }

    const loadedRequests = (requestRows || []) as LegalRequest[];
    setRequests(loadedRequests);

    const requestIds = loadedRequests.map(request => request.id);
    const clientIds = [...new Set(loadedRequests.map(request => request.client_id))];

    if (requestIds.length) {
      const { data: offerRows, error: offerError } = await supabase
        .from('legal_service_offers')
        .select('*')
        .in('request_id', requestIds);

      if (offerError) {
        setError(offerError.message);
        setLoading(false);
        return;
      }

      setOffers((offerRows || []) as LegalOffer[]);

      const { data: engagementRows, error: engagementError } = await supabase
        .from('legal_engagements')
        .select('id, request_id, status')
        .in('request_id', requestIds);

      if (engagementError) {
        setError(engagementError.message);
        setLoading(false);
        return;
      }

      setEngagements((engagementRows || []) as LegalEngagement[]);
    } else {
      setOffers([]);
      setEngagements([]);
    }

    if (clientIds.length) {
      const { data: profileRows } = await supabase
        .from('public_profiles')
        .select('id, full_name, avatar_url')
        .in('id', clientIds);

      const profileMap: Record<string, ClientProfile> = {};
      (profileRows || []).forEach(profile => {
        profileMap[profile.id] = profile as ClientProfile;
      });
      setClients(profileMap);
    } else {
      setClients({});
    }

    setSelectedId(current =>
      current && loadedRequests.some(request => request.id === current)
        ? current
        : loadedRequests[0]?.id || ''
    );
    setLoading(false);
  }, [user]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const selectedRequest = useMemo(
    () => requests.find(request => request.id === selectedId) || null,
    [requests, selectedId]
  );

  const selectedOffer = useMemo(
    () => offers.find(offer => offer.request_id === selectedId) || null,
    [offers, selectedId]
  );

  const awaitingRequests = requests.filter(request => request.status === 'awaiting_proposal').length;

  const resetProposal = () => {
    setScope('');
    setFee('');
    setDeliveryDays('7');
    setTerms('');
    setNotice('');
    setError('');
  };

  const submitProposal = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');
    setNotice('');

    if (!user || !selectedRequest) return;

    if (!approved) {
      setError('Your lawyer verification is not currently approved. You can view existing records, but cannot submit new proposals.');
      return;
    }

    const numericFee = Number(fee);
    const numericDays = Number(deliveryDays);

    if (scope.trim().length < 20 || scope.trim().length > 10000) {
      setError('Scope of work must be between 20 and 10,000 characters.');
      return;
    }
    if (!Number.isFinite(numericFee) || numericFee <= 0) {
      setError('Enter a valid professional fee greater than zero.');
      return;
    }
    if (!Number.isInteger(numericDays) || numericDays < 1 || numericDays > 365) {
      setError('Delivery timeline must be between 1 and 365 days.');
      return;
    }

    setSubmitting(true);

    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }

      const { error: insertError } = await supabase
        .from('legal_service_offers')
        .insert({
          request_id: selectedRequest.id,
          lawyer_id: user.id,
          scope_of_work: scope.trim(),
          fee_ngn: numericFee,
          delivery_days: numericDays,
          additional_terms: terms.trim() || null,
          status: 'pending',
        });

      if (insertError) throw insertError;

      setScope('');
      setFee('');
      setDeliveryDays('7');
      setTerms('');
      await loadWorkspace();
      setNotice('Your proposal has been sent to the client.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit your proposal.');
    } finally {
      setSubmitting(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-[65vh] flex items-center justify-center bg-slate-50">
        <Loader2 className="w-7 h-7 animate-spin text-slate-500" />
      </div>
    );
  }

  if (approved === false) {
    return (
      <main className="min-h-[70vh] bg-slate-50 px-5 py-20">
        <div className="max-w-lg mx-auto bg-white border border-slate-200 rounded-2xl p-8 text-center">
          <Scale className="w-9 h-9 text-slate-500 mx-auto mb-4" />
          <h1 className="text-xl font-bold text-slate-900">Lawyer access unavailable</h1>
          <p className="text-sm text-slate-600 mt-3 leading-6">
            This workspace is available to lawyers whose Handova verification is approved.
            Existing legal records remain subject to their participant access permissions.
          </p>
          <Link to="/lawyer/verification" className="inline-flex mt-6 px-5 py-3 rounded-xl bg-slate-900 text-white text-sm font-semibold">
            View verification status
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-7">
          <div>
            <div className="flex items-center gap-2 text-sm text-slate-500 mb-2">
              <Scale className="w-4 h-4" /> Lawyer workspace
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">Legal requests</h1>
            <p className="text-sm text-slate-600 mt-2">
              Review requests assigned to you and send a clear professional proposal.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5">
              <p className="text-xs text-slate-500">Awaiting your proposal</p>
              <p className="text-xl font-bold tabular-nums">{awaitingRequests}</p>
            </div>
            <button
              onClick={loadWorkspace}
              className="p-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-100"
              title="Refresh requests"
            >
              <RefreshCw className="w-4 h-4" />
            </button>
          </div>
        </div>

        {error && (
          <div className="mb-5 flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
            <AlertCircle className="w-4 h-4 mt-0.5 shrink-0" /> {error}
          </div>
        )}
        {notice && (
          <div className="mb-5 flex items-start gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-700">
            <CheckCircle2 className="w-4 h-4 mt-0.5 shrink-0" /> {notice}
          </div>
        )}

        {requests.length === 0 ? (
          <div className="rounded-2xl border border-slate-200 bg-white px-6 py-16 text-center">
            <Inbox className="w-10 h-10 text-slate-300 mx-auto mb-4" />
            <h2 className="text-lg font-semibold">No legal requests yet</h2>
            <p className="text-sm text-slate-500 mt-2 max-w-md mx-auto">
              Requests addressed specifically to you will appear here. You can continue to manage your public directory profile.
            </p>
            <Link to="/lawyers" className="inline-flex mt-5 text-sm font-semibold text-slate-800 hover:underline">
              View lawyer directory <ChevronRight className="w-4 h-4 ml-1" />
            </Link>
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-5 items-start">
            <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100">
                <h2 className="font-semibold text-sm">Your requests</h2>
                <p className="text-xs text-slate-500 mt-1">{requests.length} assigned request{requests.length === 1 ? '' : 's'}</p>
              </div>
              <div className="divide-y divide-slate-100">
                {requests.map(request => {
                  const offer = offers.find(item => item.request_id === request.id);
                  const active = selectedId === request.id;
                  return (
                    <button
                      key={request.id}
                      onClick={() => { setSelectedId(request.id); resetProposal(); }}
                      className={`w-full text-left p-4 transition-colors ${active ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="font-semibold text-sm leading-5">{request.title}</p>
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        {clients[request.client_id]?.full_name || 'Handova client'}
                      </p>
                      <div className="flex items-center justify-between gap-2 mt-3">
                        <span className="text-[11px] text-slate-500">{formatDate(request.created_at)}</span>
                        <span className={`text-[10px] font-semibold rounded-full px-2.5 py-1 ${
                          offer ? 'bg-blue-50 text-blue-700' :
                          request.status === 'awaiting_proposal' ? 'bg-amber-50 text-amber-700' :
                          'bg-slate-100 text-slate-600'
                        }`}>
                          {offer ? 'Proposal sent' : request.status.replaceAll('_', ' ')}
                        </span>
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {selectedRequest && (
              <div className="space-y-5 min-w-0">
                <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
                  <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                    <div>
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                        {SERVICE_LABELS[selectedRequest.service_type] || 'Legal service'}
                      </p>
                      <h2 className="text-xl font-bold mt-2">{selectedRequest.title}</h2>
                    </div>
                    <Link to="/messages" className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-sm font-semibold hover:bg-slate-50">
                      <MessageSquare className="w-4 h-4" /> Message client
                    </Link>
                  </div>

                  <div className="flex flex-wrap gap-x-5 gap-y-2 mt-4 text-xs text-slate-500">
                    <span className="inline-flex items-center gap-1.5">
                      <Clock3 className="w-3.5 h-3.5" /> Submitted {formatDate(selectedRequest.created_at)}
                    </span>
                    {selectedRequest.property_location && (
                      <span className="inline-flex items-center gap-1.5">
                        <MapPin className="w-3.5 h-3.5" /> {selectedRequest.property_location}
                      </span>
                    )}
                    {selectedRequest.preferred_completion_date && (
                      <span className="inline-flex items-center gap-1.5">
                        <CalendarDays className="w-3.5 h-3.5" /> Preferred by {formatDate(selectedRequest.preferred_completion_date)}
                      </span>
                    )}
                  </div>

                  <div className="mt-6 pt-5 border-t border-slate-100">
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Client's brief</p>
                    <p className="text-sm text-slate-700 leading-7 whitespace-pre-wrap">{selectedRequest.description}</p>
                  </div>

                  <div className="mt-5 pt-5 border-t border-slate-100 flex items-center gap-3">
                    {clients[selectedRequest.client_id]?.avatar_url ? (
                      <img src={clients[selectedRequest.client_id].avatar_url!} alt="" className="w-9 h-9 rounded-full object-cover" />
                    ) : (
                      <div className="w-9 h-9 rounded-full bg-slate-100 flex items-center justify-center text-sm font-bold text-slate-600">
                        {(clients[selectedRequest.client_id]?.full_name || 'C').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <p className="text-sm font-semibold">{clients[selectedRequest.client_id]?.full_name || 'Handova client'}</p>
                      <p className="text-xs text-slate-500">Requesting legal assistance</p>
                    </div>
                  </div>
                </section>

                {engagements.find(item => item.request_id === selectedRequest.id) && (
                  <Link
                    to={`/legal/engagement/${engagements.find(item => item.request_id === selectedRequest.id)!.id}`}
                    className="inline-flex items-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-700"
                  >
                    Open engagement workspace
                  </Link>
                )}

                {selectedOffer ? (
                  <section className="rounded-2xl border border-blue-200 bg-blue-50/60 p-5 sm:p-7">
                    <div className="flex items-center gap-2 text-blue-800">
                      <CheckCircle2 className="w-5 h-5" />
                      <h3 className="font-semibold">Proposal submitted</h3>
                    </div>
                    <p className="text-xs text-slate-600 mt-1">Your proposal is recorded. The client can review and respond to it.</p>
                    <div className="grid grid-cols-2 gap-3 mt-5">
                      <div className="bg-white rounded-xl p-4 border border-blue-100">
                        <p className="text-xs text-slate-500">Your professional fee</p>
                        <p className="text-lg font-bold mt-1">{formatNaira(Number(selectedOffer.fee_ngn))}</p>
                      </div>
                      <div className="bg-white rounded-xl p-4 border border-blue-100">
                        <p className="text-xs text-slate-500">Delivery timeline</p>
                        <p className="text-lg font-bold mt-1">{selectedOffer.delivery_days} days</p>
                      </div>
                    </div>
                    <div className="mt-5">
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Agreed scope proposed</p>
                      <p className="text-sm text-slate-700 leading-6 whitespace-pre-wrap">{selectedOffer.scope_of_work}</p>
                    </div>
                    {selectedOffer.additional_terms && (
                      <div className="mt-4">
                        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Additional terms</p>
                        <p className="text-sm text-slate-700 leading-6 whitespace-pre-wrap">{selectedOffer.additional_terms}</p>
                      </div>
                    )}
                    <p className="text-xs text-slate-500 mt-5">Proposal status: <span className="font-semibold capitalize">{selectedOffer.status}</span></p>
                  </section>
                ) : selectedRequest.status === 'awaiting_proposal' ? (
                  <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
                    <div className="flex items-center gap-2">
                      <FileText className="w-5 h-5 text-slate-600" />
                      <h3 className="text-lg font-bold">Prepare your proposal</h3>
                    </div>
                    <p className="text-sm text-slate-500 mt-1 mb-6">
                      Set out exactly what you will deliver, your professional fee, and your expected timeline.
                    </p>

                    {!approved && (
                      <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 mb-5 text-sm text-amber-800">
                        Your lawyer approval is not currently active. You can still access existing requests and engagements, but new proposals are disabled.
                      </div>
                    )}

                    <form onSubmit={submitProposal} className="space-y-5">
                      <div>
                        <label className="block text-sm font-semibold mb-2">Scope of work</label>
                        <textarea
                          value={scope}
                          onChange={event => setScope(event.target.value)}
                          minLength={20}
                          maxLength={10000}
                          required
                          rows={5}
                          placeholder="Describe the work you will undertake, the documents or checks included, and the deliverables the client should expect."
                          className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:border-slate-500 focus:ring-2 focus:ring-slate-100"
                        />
                        <p className="text-xs text-slate-400 mt-1">{scope.length}/10,000 characters</p>
                      </div>

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-sm font-semibold mb-2">Professional fee (₦)</label>
                          <input
                            type="number"
                            min="1"
                            step="0.01"
                            required
                            value={fee}
                            onChange={event => setFee(event.target.value)}
                            placeholder="e.g. 50000"
                            className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm outline-none focus:border-slate-500"
                          />
                          <p className="text-xs text-slate-400 mt-1">Your fee for the scope above.</p>
                        </div>
                        <div>
                          <label className="block text-sm font-semibold mb-2">Delivery timeline</label>
                          <div className="relative">
                            <input
                              type="number"
                              min="1"
                              max="365"
                              step="1"
                              required
                              value={deliveryDays}
                              onChange={event => setDeliveryDays(event.target.value)}
                              className="w-full rounded-xl border border-slate-200 px-4 py-3 pr-16 text-sm outline-none focus:border-slate-500"
                            />
                            <span className="absolute right-4 top-3 text-sm text-slate-400">days</span>
                          </div>
                        </div>
                      </div>

                      <div>
                        <label className="block text-sm font-semibold mb-2">Additional terms <span className="font-normal text-slate-400">(optional)</span></label>
                        <textarea
                          value={terms}
                          onChange={event => setTerms(event.target.value)}
                          maxLength={5000}
                          rows={3}
                          placeholder="Any assumptions, exclusions, client responsibilities, or other conditions."
                          className="w-full rounded-xl border border-slate-200 px-4 py-3 text-sm outline-none focus:border-slate-500"
                        />
                      </div>

                      <div className="rounded-xl bg-slate-50 border border-slate-100 p-4 text-xs text-slate-600 leading-5">
                        Your proposal is a professional offer to the client. Review the scope, fee, and timeline carefully before sending. The client must accept it before an engagement is created.
                      </div>

                      <button
                        type="submit"
                        disabled={!approved || submitting}
                        className="inline-flex items-center justify-center gap-2 w-full sm:w-auto px-6 py-3 rounded-xl bg-slate-900 text-white text-sm font-semibold hover:bg-slate-700 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                        {submitting ? 'Sending proposal...' : 'Send proposal to client'}
                      </button>
                    </form>
                  </section>
                ) : (
                  <section className="rounded-2xl border border-slate-200 bg-white p-6">
                    <p className="text-sm font-semibold capitalize">{selectedRequest.status.replaceAll('_', ' ')}</p>
                    <p className="text-sm text-slate-500 mt-2">
                      This request is no longer awaiting a proposal. Its current lifecycle status is shown above.
                    </p>
                  </section>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  );
}
