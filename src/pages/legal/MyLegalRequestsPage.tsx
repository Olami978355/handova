import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Scale, Loader2, RefreshCw, FileText, MessageSquare,
  Clock3, MapPin, CalendarDays, CheckCircle2, AlertCircle,
  ChevronRight, Inbox, Handshake, XCircle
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

interface LegalEngagement {
  id: string;
  request_id: string;
  offer_id: string;
  client_id: string;
  lawyer_id: string;
  agreed_scope: string;
  agreed_fee_ngn: number;
  delivery_days: number;
  status: string;
  completion_submitted_at: string | null;
  completed_at: string | null;
  created_at: string;
}

interface LawyerProfile {
  id: string;
  full_name: string | null;
  avatar_url: string | null;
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
  }).format(Number(amount) || 0);

const formatDate = (value: string | null) => {
  if (!value) return 'Not specified';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Not specified'
    : date.toLocaleDateString('en-NG', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      });
};

const statusLabel = (status: string) =>
  status.replaceAll('_', ' ');

const statusTone = (status: string) => {
  if (['completed', 'accepted'].includes(status)) return 'bg-emerald-50 text-emerald-700';
  if (['proposal_received', 'pending', 'completion_submitted'].includes(status)) return 'bg-amber-50 text-amber-700';
  if (['disputed'].includes(status)) return 'bg-red-50 text-red-700';
  return 'bg-slate-100 text-slate-600';
};

export default function MyLegalRequestsPage() {
  const { user } = useAuth();

  const [requests, setRequests] = useState<LegalRequest[]>([]);
  const [offers, setOffers] = useState<LegalOffer[]>([]);
  const [engagements, setEngagements] = useState<LegalEngagement[]>([]);
  const [lawyers, setLawyers] = useState<Record<string, LawyerProfile>>({});
  const [selectedId, setSelectedId] = useState('');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [processing, setProcessing] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [showDecline, setShowDecline] = useState(false);
  const [cancellationReason, setCancellationReason] = useState('');
  const [showCancellation, setShowCancellation] = useState(false);

  const loadWorkspace = useCallback(async (quiet = false) => {
    if (!user) {
      setLoading(false);
      return;
    }

    if (quiet) setRefreshing(true);
    else setLoading(true);

    setError('');

    try {
      const { data: requestRows, error: requestError } = await supabase
        .from('legal_service_requests')
        .select('*')
        .eq('client_id', user.id)
        .order('created_at', { ascending: false });

      if (requestError) throw requestError;

      const loadedRequests = (requestRows || []) as LegalRequest[];
      setRequests(loadedRequests);

      const requestIds = loadedRequests.map(request => request.id);
      const lawyerIds = [...new Set(loadedRequests.map(request => request.lawyer_id))];

      if (requestIds.length) {
        const [
          { data: offerRows, error: offerError },
          { data: engagementRows, error: engagementError },
        ] = await Promise.all([
          supabase
            .from('legal_service_offers')
            .select('*')
            .in('request_id', requestIds),
          supabase
            .from('legal_engagements')
            .select('*')
            .in('request_id', requestIds)
            .order('created_at', { ascending: false }),
        ]);

        if (offerError) throw offerError;
        if (engagementError) throw engagementError;

        setOffers((offerRows || []) as LegalOffer[]);
        setEngagements((engagementRows || []) as LegalEngagement[]);
      } else {
        setOffers([]);
        setEngagements([]);
      }

      if (lawyerIds.length) {
        const { data: profileRows } = await supabase
          .from('public_profiles')
          .select('id, full_name, avatar_url')
          .in('id', lawyerIds);

        const profileMap: Record<string, LawyerProfile> = {};
        (profileRows || []).forEach(profile => {
          profileMap[profile.id] = profile as LawyerProfile;
        });
        setLawyers(profileMap);
      } else {
        setLawyers({});
      }

      setSelectedId(current =>
        current && loadedRequests.some(request => request.id === current)
          ? current
          : loadedRequests[0]?.id || ''
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load your legal matters.');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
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

  const selectedEngagement = useMemo(
    () => engagements.find(engagement => engagement.request_id === selectedId) || null,
    [engagements, selectedId]
  );

  const pendingCount = requests.filter(request =>
    ['awaiting_proposal', 'proposal_received'].includes(request.status)
  ).length;

  const runLifecycleAction = async (
    action: 'accept' | 'decline',
  ) => {
    if (!selectedOffer || !user) return;

    setError('');
    setNotice('');
    setProcessing(true);

    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }

      if (action === 'accept') {
        const { error: rpcError } = await supabase.rpc(
          'accept_legal_service_offer',
          { p_offer_id: selectedOffer.id }
        );
        if (rpcError) throw rpcError;

        const { data: payment, error: paymentError } = await supabase.functions.invoke(
          'initialize-legal-service-payment',
          { body: { offer_id: selectedOffer.id } }
        );

        if (paymentError) throw paymentError;
        if (!payment?.authorization_url) {
          throw new Error(payment?.error || 'Could not initialize payment.');
        }

        window.location.assign(payment.authorization_url);
        return;
      } else {
        const reason = declineReason.trim() || null;
        const { error: rpcError } = await supabase.rpc(
          'decline_legal_service_offer',
          {
            p_offer_id: selectedOffer.id,
            p_reason: reason,
          }
        );
        if (rpcError) throw rpcError;

        setNotice('Proposal declined. You can submit a new request if you wish to approach another lawyer.');
        setShowDecline(false);
        setDeclineReason('');
      }

      await loadWorkspace(true);
    } catch (err) {
      await loadWorkspace(true);
      setError(err instanceof Error ? err.message : 'The action could not be completed.');
    } finally {
      setProcessing(false);
    }
  };

  const payNow = async (offerId: string) => {
    setError('');
    setProcessing(true);
    try {
      if (!(await requireValidSession())) throw new Error('Sign in again.');
      const { data, error: payError } = await supabase.functions.invoke(
        'initialize-legal-service-payment', { body: { offer_id: offerId } });
      if (payError) {
        const reply = await (payError as any).context?.json?.().catch(() => null);
        throw new Error(reply?.error ?? payError.message);
      }
      if (data?.already_paid) return await loadWorkspace(true);
      if (!data?.authorization_url) throw new Error('Could not start payment.');
      window.location.assign(data.authorization_url);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start payment.');
    } finally {
      setProcessing(false);
    }
  };

  const cancelRequest = async () => {
    if (!selectedRequest || !user) return;

    const reason = cancellationReason.trim();
    if (reason.length < 10 || reason.length > 1000) {
      setError('Please provide a cancellation reason between 10 and 1,000 characters.');
      return;
    }

    if (!window.confirm('Cancel this legal service request? Any pending lawyer proposal will be withdrawn. This cannot be undone.')) {
      return;
    }

    setProcessing(true);
    setError('');
    setNotice('');

    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }

      const { error: rpcError } = await supabase.rpc(
        'cancel_legal_service_request',
        {
          p_request_id: selectedRequest.id,
          p_reason: reason,
        }
      );

      if (rpcError) throw rpcError;

      setNotice('Your legal service request has been cancelled.');
      setCancellationReason('');
      setShowCancellation(false);
      await loadWorkspace(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The request could not be cancelled.');
    } finally {
      setProcessing(false);
    }
  };

  if (loading) {
    return (
      <main className="min-h-[65vh] flex items-center justify-center bg-slate-50">
        <Loader2 className="w-7 h-7 animate-spin text-slate-500" />
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        <header className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4 mb-7">
          <div>
            <div className="flex items-center gap-2 text-sm text-slate-500 mb-2">
              <Scale className="w-4 h-4" /> Legal services
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">My legal matters</h1>
            <p className="text-sm text-slate-600 mt-2">
              Track your requests, review lawyer proposals, and manage active engagements.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <div className="rounded-xl border border-slate-200 bg-white px-4 py-2.5">
              <p className="text-xs text-slate-500">Open matters</p>
              <p className="text-xl font-bold tabular-nums">{pendingCount}</p>
            </div>
            <button
              onClick={() => loadWorkspace(true)}
              disabled={refreshing}
              className="p-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-100 disabled:opacity-50"
              title="Refresh legal matters"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </header>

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
          <section className="rounded-2xl border border-slate-200 bg-white px-6 py-16 text-center">
            <Inbox className="w-10 h-10 text-slate-300 mx-auto mb-4" />
            <h2 className="text-lg font-semibold">No legal requests yet</h2>
            <p className="text-sm text-slate-500 mt-2 max-w-md mx-auto">
              When you contact a lawyer through Handova, your request and their proposal will appear here.
            </p>
            <Link
              to="/lawyers"
              className="inline-flex mt-5 items-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-700"
            >
              Find a lawyer <ChevronRight className="w-4 h-4" />
            </Link>
          </section>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-[360px_minmax(0,1fr)] gap-5 items-start">
            <section className="rounded-2xl border border-slate-200 bg-white overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-100">
                <h2 className="font-semibold text-sm">Your requests</h2>
                <p className="text-xs text-slate-500 mt-1">
                  {requests.length} legal matter{requests.length === 1 ? '' : 's'}
                </p>
              </div>
              <div className="divide-y divide-slate-100">
                {requests.map(request => {
                  const offer = offers.find(item => item.request_id === request.id);
                  const engagement = engagements.find(item => item.request_id === request.id);
                  const active = selectedId === request.id;
                  const currentStatus = engagement?.status || offer?.status || request.status;

                  return (
                    <button
                      key={request.id}
                      onClick={() => {
                        setSelectedId(request.id);
                        setShowDecline(false);
                        setDeclineReason('');
                        setNotice('');
                        setError('');
                      }}
                      className={`w-full text-left p-4 transition-colors ${active ? 'bg-slate-100' : 'hover:bg-slate-50'}`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <p className="font-semibold text-sm leading-5">{request.title}</p>
                        <ChevronRight className="w-4 h-4 text-slate-400 shrink-0 mt-0.5" />
                      </div>
                      <p className="text-xs text-slate-500 mt-1">
                        {lawyers[request.lawyer_id]?.full_name || 'Selected lawyer'}
                      </p>
                      <div className="flex items-center justify-between gap-2 mt-3">
                        <span className="text-[11px] text-slate-500">{formatDate(request.created_at)}</span>
                        <span className={`text-[10px] font-semibold rounded-full px-2.5 py-1 capitalize ${statusTone(currentStatus)}`}>
                          {statusLabel(currentStatus)}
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
                    <Link
                      to="/messages"
                      className="inline-flex items-center justify-center gap-2 px-3 py-2 rounded-lg border border-slate-200 text-sm font-semibold hover:bg-slate-50"
                    >
                      <MessageSquare className="w-4 h-4" /> Message lawyer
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
                    <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Your brief</p>
                    <p className="text-sm text-slate-700 leading-7 whitespace-pre-wrap">{selectedRequest.description}</p>
                  </div>

                  <div className="mt-5 pt-5 border-t border-slate-100 flex items-center gap-3">
                    {lawyers[selectedRequest.lawyer_id]?.avatar_url ? (
                      <img
                        src={lawyers[selectedRequest.lawyer_id].avatar_url!}
                        alt=""
                        className="w-10 h-10 rounded-full object-cover"
                      />
                    ) : (
                      <div className="w-10 h-10 rounded-full bg-slate-100 flex items-center justify-center text-sm font-bold text-slate-600">
                        {(lawyers[selectedRequest.lawyer_id]?.full_name || 'L').charAt(0).toUpperCase()}
                      </div>
                    )}
                    <div>
                      <p className="text-sm font-semibold">
                        {lawyers[selectedRequest.lawyer_id]?.full_name || 'Selected lawyer'}
                      </p>
                      <p className="text-xs text-slate-500">Your selected legal professional</p>
                    </div>
                  </div>
                </section>

                {['awaiting_proposal', 'proposal_received'].includes(selectedRequest.status) && !selectedEngagement && (
                  <section className="rounded-2xl border border-red-200 bg-white p-5 sm:p-6">
                    <div className="flex items-start gap-3">
                      <AlertCircle className="w-5 h-5 text-red-600 mt-0.5" />
                      <div className="min-w-0 flex-1">
                        <h3 className="font-semibold text-slate-900">Cancel this request</h3>
                        <p className="text-sm text-slate-600 mt-1 leading-6">
                          You can withdraw this request before a legal engagement is created. Any pending proposal will also be withdrawn.
                        </p>
                        {!showCancellation ? (
                          <button
                            type="button"
                            onClick={() => setShowCancellation(true)}
                            className="mt-4 rounded-xl border border-red-200 px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50"
                          >
                            Cancel request
                          </button>
                        ) : (
                          <div className="mt-4">
                            <label className="block text-sm font-medium text-slate-700 mb-2">
                              Why are you cancelling?
                            </label>
                            <textarea
                              value={cancellationReason}
                              onChange={event => setCancellationReason(event.target.value)}
                              maxLength={1000}
                              minLength={10}
                              rows={4}
                              required
                              placeholder="Explain why you want to cancel this request (10–1,000 characters)."
                              className="w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100"
                            />
                            <div className="flex items-center justify-between gap-3 mt-2">
                              <span className="text-xs text-slate-500">{cancellationReason.length}/1,000</span>
                              <div className="flex gap-2">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setShowCancellation(false);
                                    setCancellationReason('');
                                  }}
                                  disabled={processing}
                                  className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                                >
                                  Keep request
                                </button>
                                <button
                                  type="button"
                                  onClick={cancelRequest}
                                  disabled={processing || cancellationReason.trim().length < 10}
                                  className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                                >
                                  {processing ? 'Cancelling…' : 'Confirm cancellation'}
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    </div>
                  </section>
                )}

                {selectedOffer && !selectedEngagement && (
                  <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <FileText className="w-5 h-5 text-slate-600" />
                        <h3 className="text-lg font-bold">Lawyer's proposal</h3>
                      </div>
                      <span className={`text-xs font-semibold rounded-full px-3 py-1 capitalize ${statusTone(selectedOffer.status)}`}>
                        {statusLabel(selectedOffer.status)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3 mt-5">
                      <div className="bg-slate-50 rounded-xl p-4 border border-slate-100">
                        <p className="text-xs text-slate-500">Professional fee</p>
                        <p className="text-lg font-bold mt-1">{formatNaira(selectedOffer.fee_ngn)}</p>
                      </div>
                      <div className="bg-slate-50 rounded-xl p-4 border border-slate-100">
                        <p className="text-xs text-slate-500">Delivery timeline</p>
                        <p className="text-lg font-bold mt-1">{selectedOffer.delivery_days} days</p>
                      </div>
                    </div>

                    <div className="mt-5">
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Scope of work</p>
                      <p className="text-sm text-slate-700 leading-7 whitespace-pre-wrap">{selectedOffer.scope_of_work}</p>
                    </div>

                    {selectedOffer.additional_terms && (
                      <div className="mt-4">
                        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Additional terms</p>
                        <p className="text-sm text-slate-700 leading-7 whitespace-pre-wrap">{selectedOffer.additional_terms}</p>
                      </div>
                    )}

                    {selectedOffer.status === 'pending' && selectedRequest.status === 'proposal_received' && (
                      <div className="mt-6 pt-5 border-t border-slate-100">
                        <p className="text-sm text-slate-600 leading-6">
                          Accepting takes you to payment.
                        </p>

                        {!showDecline ? (
                          <div className="flex flex-col sm:flex-row gap-3 mt-5">
                            <button
                              onClick={() => runLifecycleAction('accept')}
                              disabled={processing}
                              className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                            >
                              {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                              Accept proposal
                            </button>
                            <button
                              onClick={() => setShowDecline(true)}
                              disabled={processing}
                              className="inline-flex items-center justify-center gap-2 rounded-xl border border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                            >
                              <XCircle className="w-4 h-4" /> Decline
                            </button>
                          </div>
                        ) : (
                          <div className="mt-5 rounded-xl border border-slate-200 bg-slate-50 p-4">
                            <label className="block text-sm font-semibold mb-2">
                              Reason for declining <span className="font-normal text-slate-400">(optional)</span>
                            </label>
                            <textarea
                              value={declineReason}
                              onChange={event => setDeclineReason(event.target.value)}
                              maxLength={1000}
                              rows={3}
                              placeholder="You may briefly explain why you are declining."
                              className="w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm outline-none focus:border-slate-500"
                            />
                            <div className="flex flex-wrap gap-3 mt-3">
                              <button
                                onClick={() => runLifecycleAction('decline')}
                                disabled={processing}
                                className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white disabled:opacity-50"
                              >
                                {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <XCircle className="w-4 h-4" />}
                                Confirm decline
                              </button>
                              <button
                                onClick={() => setShowDecline(false)}
                                disabled={processing}
                                className="rounded-xl border border-slate-200 bg-white px-5 py-3 text-sm font-semibold text-slate-700"
                              >
                                Go back
                              </button>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </section>
                )}

                {selectedEngagement && (
                  <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
                    <div className="flex items-center gap-2">
                      <Handshake className="w-5 h-5 text-slate-600" />
                      <h3 className="text-lg font-bold">Legal engagement</h3>
                    </div>
                    {selectedEngagement.status === 'awaiting_payment' && (
                      <button
                        type="button"
                        onClick={() => payNow(selectedEngagement.offer_id)}
                        disabled={processing}
                        className="mt-4 w-full rounded-xl bg-[#D4AF37] px-5 py-3.5 text-sm font-bold text-[#0B0D10] disabled:opacity-50"
                      >
                        {processing ? 'Opening Paystack...' : 'Pay now'}
                      </button>
                    )}
                    <Link
                      to={`/legal/engagement/${selectedEngagement.id}`}
                      className="inline-flex items-center gap-2 mt-4 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white hover:bg-slate-700"
                    >
                      Open engagement workspace <ChevronRight className="w-4 h-4" />
                    </Link>

                    <div className="mt-4 flex items-center justify-between gap-3">
                      <p className="text-sm text-slate-500">Engagement status</p>
                      <span className={`text-xs font-semibold rounded-full px-3 py-1 capitalize ${statusTone(selectedEngagement.status)}`}>
                        {statusLabel(selectedEngagement.status)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 gap-3 mt-4">
                      <div className="bg-slate-50 rounded-xl p-4 border border-slate-100">
                        <p className="text-xs text-slate-500">Agreed professional fee</p>
                        <p className="text-lg font-bold mt-1">{formatNaira(selectedEngagement.agreed_fee_ngn)}</p>
                      </div>
                      <div className="bg-slate-50 rounded-xl p-4 border border-slate-100">
                        <p className="text-xs text-slate-500">Agreed timeline</p>
                        <p className="text-lg font-bold mt-1">{selectedEngagement.delivery_days} days</p>
                      </div>
                    </div>

                    <div className="mt-5">
                      <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Agreed scope</p>
                      <p className="text-sm text-slate-700 leading-7 whitespace-pre-wrap">{selectedEngagement.agreed_scope}</p>
                    </div>

                    {selectedEngagement.status === 'completion_submitted' && (
                      <div className="mt-6 rounded-xl border border-amber-200 bg-amber-50 p-4">
                        <p className="text-sm font-semibold text-amber-900">Work submitted for your review</p>
                        <p className="text-sm text-amber-800 mt-1 leading-6">
                          Your lawyer has marked the work as submitted. Review the deliverables with the lawyer before confirming completion.
                        </p>
                        <p className="text-xs text-amber-700 mt-2">
                          Submitted {formatDate(selectedEngagement.completion_submitted_at)}
                        </p>
                        <p className="text-xs text-amber-700 mt-3">
                          Open the engagement workspace to review the submitted documents and confirm completion when the agreed work is finished.
                        </p>
                      </div>
                    )}

                    {selectedEngagement.status === 'completed' && (
                      <div className="mt-6 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                        <p className="text-sm font-semibold text-emerald-800">Engagement completed</p>
                        <p className="text-sm text-emerald-700 mt-1">
                          Completed {formatDate(selectedEngagement.completed_at)}.
                        </p>
                      </div>
                    )}

                    {['active', 'completion_submitted'].includes(selectedEngagement.status) && (
                      <Link
                        to="/messages"
                        className="inline-flex items-center gap-2 mt-5 rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold hover:bg-slate-50"
                      >
                        <MessageSquare className="w-4 h-4" /> Continue with lawyer
                      </Link>
                    )}
                  </section>
                )}

                {!selectedOffer && !selectedEngagement && (
                  <section className="rounded-2xl border border-slate-200 bg-white p-6">
                    <div className="flex items-center gap-2">
                      <Clock3 className="w-5 h-5 text-slate-500" />
                      <p className="text-sm font-semibold capitalize">{statusLabel(selectedRequest.status)}</p>
                    </div>
                    <p className="text-sm text-slate-500 mt-2 leading-6">
                      Your request has been sent to the selected lawyer. Their proposal will appear here when submitted.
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
