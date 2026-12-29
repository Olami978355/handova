import React, { useCallback, useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  Scale, Loader2, RefreshCw, FileText, Upload, Download,
  MessageSquare, CheckCircle2, AlertCircle, Clock3,
  ShieldCheck, ArrowLeft, Send, LockKeyhole, Star
} from 'lucide-react';
import { supabase, requireValidSession } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';

interface Engagement {
  id: string;
  request_id: string;
  client_id: string;
  lawyer_id: string;
  agreed_scope: string;
  agreed_fee_ngn: number;
  delivery_days: number;
  status: string;
  completion_submitted_at: string | null;
  completed_at: string | null;
  dispute_reason: string | null;
  dispute_raised_by: string | null;
  dispute_raised_at: string | null;
  created_at: string;
}

interface LegalRequest {
  id: string;
  title: string;
  service_type: string;
  status: string;
  description: string;
}

interface LegalReview {
  rating: number;
  review_text: string | null;
  created_at: string;
}

interface LegalDocument {
  id: string;
  request_id: string;
  uploaded_by: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  file_size: number;
  document_type: 'client_document' | 'lawyer_deliverable';
  created_at: string;
}

const BUCKET = 'legal-service-documents';
const MAX_FILE_SIZE = 25 * 1024 * 1024;
const ALLOWED_TYPES = new Set([
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/msword',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
]);

const formatDate = (value: string | null) => {
  if (!value) return 'Not available';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? 'Not available'
    : date.toLocaleString('en-NG', {
        day: 'numeric',
        month: 'short',
        year: 'numeric',
        hour: '2-digit',
        minute: '2-digit',
      });
};

const formatSize = (bytes: number) => {
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
};

const formatNaira = (amount: number) =>
  new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    maximumFractionDigits: 0,
  }).format(Number(amount) || 0);

const statusLabel = (status: string) => status.replaceAll('_', ' ');

export default function LegalEngagementWorkspacePage() {
  const { engagementId } = useParams();
  const { user } = useAuth();

  const [engagement, setEngagement] = useState<Engagement | null>(null);
  const [request, setRequest] = useState<LegalRequest | null>(null);
  const [documents, setDocuments] = useState<LegalDocument[]>([]);
  const [loading, setLoading] = useState(true);
  const [uploading, setUploading] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [existingReview, setExistingReview] = useState<LegalReview | null>(null);
  const [reviewRating, setReviewRating] = useState(5);
  const [reviewText, setReviewText] = useState('');
  const [reviewSubmitting, setReviewSubmitting] = useState(false);
  const [disputeReason, setDisputeReason] = useState('');
  const [showDisputeForm, setShowDisputeForm] = useState(false);

  const loadWorkspace = useCallback(async () => {
    if (!user || !engagementId) {
      setLoading(false);
      return;
    }

    setLoading(true);
    setError('');

    try {
      const { data: engagementRow, error: engagementError } = await supabase
        .from('legal_engagements')
        .select('*')
        .eq('id', engagementId)
        .maybeSingle();

      if (engagementError) throw engagementError;
      if (!engagementRow) throw new Error('Engagement not found or access denied.');

      const loadedEngagement = engagementRow as Engagement;
      if (![loadedEngagement.client_id, loadedEngagement.lawyer_id].includes(user.id)) {
        throw new Error('You are not a participant in this engagement.');
      }

      const [
        { data: requestRow, error: requestError },
        { data: documentRows, error: documentError },
      ] = await Promise.all([
        supabase
          .from('legal_service_requests')
          .select('id, title, service_type, status, description')
          .eq('id', loadedEngagement.request_id)
          .maybeSingle(),
        supabase
          .from('legal_service_documents')
          .select('*')
          .eq('request_id', loadedEngagement.request_id)
          .order('created_at', { ascending: false }),
      ]);

      if (requestError) throw requestError;
      if (documentError) throw documentError;
      if (!requestRow) throw new Error('The legal request linked to this engagement could not be found.');

      let ownReview: LegalReview | null = null;
      if (loadedEngagement.status === 'completed' && loadedEngagement.client_id === user.id) {
        const { data: reviewRows, error: reviewError } = await supabase.rpc(
          'get_my_legal_engagement_review',
          { p_engagement_id: loadedEngagement.id }
        );
        if (reviewError) throw reviewError;
        const reviewRow = Array.isArray(reviewRows) ? reviewRows[0] : reviewRows;
        ownReview = (reviewRow as LegalReview | null) || null;
      }

      setEngagement(loadedEngagement);
      setRequest(requestRow as LegalRequest);
      setDocuments((documentRows || []) as LegalDocument[]);
      setExistingReview(ownReview);
      if (ownReview) {
        setReviewRating(ownReview.rating);
        setReviewText(ownReview.review_text || '');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not load this engagement.');
    } finally {
      setLoading(false);
    }
  }, [user, engagementId]);

  useEffect(() => {
    loadWorkspace();
  }, [loadWorkspace]);

  const isLawyer = Boolean(user && engagement && user.id === engagement.lawyer_id);
  const isClient = Boolean(user && engagement && user.id === engagement.client_id);

  const canUpload = Boolean(
    engagement &&
    (
      (isClient && ['active', 'completion_submitted'].includes(engagement.status)) ||
      (isLawyer && ['active', 'completion_submitted'].includes(engagement.status))
    )
  );

  const uploadDocument = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file || !engagement || !user) return;

    setError('');
    setNotice('');

    if (!ALLOWED_TYPES.has(file.type)) {
      setError('Unsupported file type. Upload a PDF, JPG, PNG, WebP, DOC, or DOCX file.');
      return;
    }

    if (file.size <= 0 || file.size > MAX_FILE_SIZE) {
      setError('The file must be smaller than 25 MB.');
      return;
    }

    const documentType = isLawyer ? 'lawyer_deliverable' : 'client_document';
    const safeName = file.name
      .normalize('NFKD')
      .replace(/[^a-zA-Z0-9._-]/g, '_')
      .slice(-120) || 'document';

    const storagePath = `${engagement.request_id}/${user.id}/${crypto.randomUUID()}-${safeName}`;

    setUploading(true);

    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }

      const { error: storageError } = await supabase.storage
        .from(BUCKET)
        .upload(storagePath, file, {
          contentType: file.type,
          upsert: false,
        });

      if (storageError) throw storageError;

      const { error: metadataError } = await supabase
        .from('legal_service_documents')
        .insert({
          request_id: engagement.request_id,
          uploaded_by: user.id,
          storage_path: storagePath,
          file_name: file.name,
          mime_type: file.type,
          file_size: file.size,
          document_type: documentType,
        });

      if (metadataError) {
        await supabase.storage.from(BUCKET).remove([storagePath]);
        throw metadataError;
      }

      setNotice(
        documentType === 'lawyer_deliverable'
          ? 'Deliverable uploaded successfully.'
          : 'Document uploaded successfully.'
      );
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The document could not be uploaded.');
    } finally {
      setUploading(false);
    }
  };

  const downloadDocument = async (document: LegalDocument) => {
    setError('');

    try {
      const { data, error: signedUrlError } = await supabase.storage
        .from(BUCKET)
        .createSignedUrl(document.storage_path, 60);

      if (signedUrlError) throw signedUrlError;
      if (!data?.signedUrl) throw new Error('Could not create a secure download link.');

      window.open(data.signedUrl, '_blank', 'noopener,noreferrer');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not open this document.');
    }
  };

  const submitCompletion = async () => {
    if (!engagement || !user) return;

    if (!documents.some(document =>
      document.document_type === 'lawyer_deliverable' &&
      document.uploaded_by === user.id
    )) {
      setError('Upload at least one deliverable before submitting the work.');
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
        'submit_legal_engagement_completion',
        { p_engagement_id: engagement.id }
      );

      if (rpcError) throw rpcError;

      setNotice('Your work has been submitted to the client for review.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit the engagement.');
    } finally {
      setProcessing(false);
    }
  };

  const confirmCompletion = async () => {
    if (!engagement) return;

    const confirmed = window.confirm(
      'Confirm that you have reviewed the lawyer’s deliverables and the agreed work is complete? This will mark the engagement as completed.'
    );

    if (!confirmed) return;

    setProcessing(true);
    setError('');
    setNotice('');

    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }

      const { error: rpcError } = await supabase.rpc(
        'confirm_legal_engagement_completion',
        { p_engagement_id: engagement.id }
      );

      if (rpcError) throw rpcError;

      setNotice('Engagement completed. The completion is now recorded on Handova.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not confirm completion.');
    } finally {
      setProcessing(false);
    }
  };

  const submitReview = async () => {
    if (!engagement || !isClient || engagement.status !== 'completed' || existingReview) return;

    const trimmedText = reviewText.trim();
    if (trimmedText.length > 0 && trimmedText.length < 20) {
      setError('Written feedback must be at least 20 characters, or leave it blank.');
      return;
    }
    if (trimmedText.length > 2000) {
      setError('Written feedback cannot exceed 2,000 characters.');
      return;
    }

    setReviewSubmitting(true);
    setError('');
    setNotice('');
    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }
      const { error: reviewError } = await supabase.rpc(
        'submit_legal_engagement_review',
        {
          p_engagement_id: engagement.id,
          p_rating: reviewRating,
          p_review_text: trimmedText || null,
        }
      );
      if (reviewError) throw reviewError;
      setNotice('Thank you. Your review has been submitted.');
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not submit your review.');
    } finally {
      setReviewSubmitting(false);
    }
  };

  const raiseDispute = async () => {
    if (!engagement || (!isClient && !isLawyer)) return;
    if (!['active', 'completion_submitted'].includes(engagement.status)) return;

    const reason = disputeReason.trim();
    if (reason.length < 10 || reason.length > 2000) {
      setError('Please provide a dispute reason between 10 and 2,000 characters.');
      return;
    }

    if (!window.confirm('Report this engagement as disputed? The engagement will move into the platform dispute-review process.')) {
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
        'raise_legal_engagement_dispute',
        {
          p_engagement_id: engagement.id,
          p_reason: reason,
        }
      );

      if (rpcError) throw rpcError;

      setNotice('The engagement has been reported as disputed.');
      setDisputeReason('');
      setShowDisputeForm(false);
      await loadWorkspace();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'The dispute could not be submitted.');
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

  if (!engagement || !request) {
    return (
      <main className="min-h-[70vh] bg-slate-50 px-5 py-16">
        <div className="max-w-xl mx-auto rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <AlertCircle className="w-9 h-9 text-slate-400 mx-auto mb-4" />
          <h1 className="text-xl font-bold">Engagement unavailable</h1>
          <p className="text-sm text-slate-500 mt-2">{error || 'This engagement could not be loaded.'}</p>
          <Link to="/legal/requests" className="inline-flex mt-5 items-center gap-2 text-sm font-semibold">
            <ArrowLeft className="w-4 h-4" /> Back to legal matters
          </Link>
        </div>
      </main>
    );
  }

  const clientDocuments = documents.filter(document => document.document_type === 'client_document');
  const lawyerDeliverables = documents.filter(document => document.document_type === 'lawyer_deliverable');

  return (
    <main className="min-h-screen bg-slate-50 text-slate-900 pb-16">
      <div className="max-w-5xl mx-auto px-4 sm:px-6 lg:px-8 pt-8">
        <Link
          to={isLawyer ? '/lawyer/requests' : '/legal/requests'}
          className="inline-flex items-center gap-2 text-sm font-semibold text-slate-600 hover:text-slate-900 mb-6"
        >
          <ArrowLeft className="w-4 h-4" /> Back to {isLawyer ? 'legal requests' : 'my legal matters'}
        </Link>

        <header className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-4 mb-7">
          <div>
            <div className="flex items-center gap-2 text-sm text-slate-500 mb-2">
              <Scale className="w-4 h-4" /> Shared legal workspace
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight">{request.title}</h1>
            <p className="text-sm text-slate-500 mt-2">
              {isLawyer ? 'You are the appointed lawyer for this engagement.' : 'Your lawyer’s work and documents are managed here.'}
            </p>
          </div>
          <span className="inline-flex items-center gap-2 self-start rounded-full bg-white border border-slate-200 px-3 py-2 text-xs font-semibold capitalize text-slate-700">
            <span className={`w-2 h-2 rounded-full ${engagement.status === 'completed' ? 'bg-emerald-500' : engagement.status === 'disputed' ? 'bg-red-500' : 'bg-amber-500'}`} />
            {statusLabel(engagement.status)}
          </span>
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

        <div className="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_300px] gap-5 items-start">
          <div className="space-y-5 min-w-0">
            <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
              <div className="flex items-center justify-between gap-3">
                <h2 className="text-lg font-bold">Agreed terms</h2>
                <ShieldCheck className="w-5 h-5 text-slate-500" />
              </div>
              <div className="grid grid-cols-2 gap-3 mt-5">
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
                  <p className="text-xs text-slate-500">Professional fee</p>
                  <p className="text-lg font-bold mt-1">{formatNaira(engagement.agreed_fee_ngn)}</p>
                </div>
                <div className="rounded-xl border border-slate-100 bg-slate-50 p-4">
                  <p className="text-xs text-slate-500">Agreed timeline</p>
                  <p className="text-lg font-bold mt-1">{engagement.delivery_days} days</p>
                </div>
              </div>
              <div className="mt-5">
                <p className="text-xs font-semibold uppercase tracking-wider text-slate-500 mb-2">Agreed scope of work</p>
                <p className="text-sm leading-7 text-slate-700 whitespace-pre-wrap">{engagement.agreed_scope}</p>
              </div>
              <p className="text-xs text-slate-400 mt-5">
                Engagement created {formatDate(engagement.created_at)}. The agreed scope and fee are recorded and cannot be changed from this workspace.
              </p>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <h2 className="text-lg font-bold">Documents and deliverables</h2>
                  <p className="text-xs text-slate-500 mt-1">Files are private and visible only to the two engagement participants.</p>
                </div>
                <LockKeyhole className="w-5 h-5 text-slate-500 shrink-0" />
              </div>

              {canUpload && (
                <label className={`mt-5 inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-4 py-3 text-sm font-semibold text-white cursor-pointer hover:bg-slate-700 ${uploading ? 'opacity-50 pointer-events-none' : ''}`}>
                  {uploading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Upload className="w-4 h-4" />}
                  {uploading ? 'Uploading...' : isLawyer ? 'Upload deliverable' : 'Upload supporting document'}
                  <input
                    type="file"
                    accept=".pdf,.jpg,.jpeg,.png,.webp,.doc,.docx"
                    className="hidden"
                    disabled={uploading}
                    onChange={uploadDocument}
                  />
                </label>
              )}

              <div className="mt-6 space-y-5">
                <div>
                  <h3 className="text-sm font-semibold mb-3">Lawyer deliverables ({lawyerDeliverables.length})</h3>
                  {lawyerDeliverables.length === 0 ? (
                    <p className="text-sm text-slate-500 rounded-xl bg-slate-50 p-4">No deliverables uploaded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {lawyerDeliverables.map(document => (
                        <div key={document.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <FileText className="w-5 h-5 text-slate-500 shrink-0" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">{document.file_name}</p>
                              <p className="text-xs text-slate-400">{formatSize(Number(document.file_size))} · {formatDate(document.created_at)}</p>
                            </div>
                          </div>
                          <button onClick={() => downloadDocument(document)} className="p-2 rounded-lg hover:bg-slate-100" title="Secure download">
                            <Download className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="border-t border-slate-100 pt-5">
                  <h3 className="text-sm font-semibold mb-3">Client documents ({clientDocuments.length})</h3>
                  {clientDocuments.length === 0 ? (
                    <p className="text-sm text-slate-500 rounded-xl bg-slate-50 p-4">No supporting documents uploaded yet.</p>
                  ) : (
                    <div className="space-y-2">
                      {clientDocuments.map(document => (
                        <div key={document.id} className="flex items-center justify-between gap-3 rounded-xl border border-slate-200 p-3">
                          <div className="flex items-center gap-3 min-w-0">
                            <FileText className="w-5 h-5 text-slate-500 shrink-0" />
                            <div className="min-w-0">
                              <p className="text-sm font-medium truncate">{document.file_name}</p>
                              <p className="text-xs text-slate-400">{formatSize(Number(document.file_size))} · {formatDate(document.created_at)}</p>
                            </div>
                          </div>
                          <button onClick={() => downloadDocument(document)} className="p-2 rounded-lg hover:bg-slate-100" title="Secure download">
                            <Download className="w-4 h-4" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
              <h2 className="text-lg font-bold">Completion</h2>

              {engagement.status === 'active' && isLawyer && (
                <div className="mt-4 rounded-xl bg-slate-50 border border-slate-100 p-4">
                  <p className="text-sm text-slate-700 leading-6">
                    Upload your final work under Lawyer deliverables. Once the deliverables are ready, submit the work for the client’s review.
                  </p>
                  <button
                    onClick={submitCompletion}
                    disabled={processing || lawyerDeliverables.length === 0}
                    className="inline-flex items-center gap-2 mt-4 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                  >
                    {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
                    Submit work for client review
                  </button>
                  {lawyerDeliverables.length === 0 && (
                    <p className="text-xs text-slate-500 mt-2">At least one deliverable must be uploaded first.</p>
                  )}
                </div>
              )}

              {engagement.status === 'completion_submitted' && (
                <div className="mt-4 rounded-xl border border-amber-200 bg-amber-50 p-4">
                  <p className="text-sm font-semibold text-amber-900">
                    {isClient ? 'Your lawyer has submitted the work' : 'Work submitted for client review'}
                  </p>
                  <p className="text-sm text-amber-800 mt-2 leading-6">
                    {isClient
                      ? 'Review the deliverables above. If the agreed work is complete, confirm completion below.'
                      : 'The client has been asked to review the deliverables and confirm completion.'}
                  </p>
                  <p className="text-xs text-amber-700 mt-2">Submitted {formatDate(engagement.completion_submitted_at)}</p>
                  {isClient && (
                    <button
                      onClick={confirmCompletion}
                      disabled={processing || lawyerDeliverables.length === 0}
                      className="inline-flex items-center gap-2 mt-4 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
                    >
                      {processing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CheckCircle2 className="w-4 h-4" />}
                      Confirm work completed
                    </button>
                  )}
                </div>
              )}

              {engagement.status === 'completed' && (
                <div className="mt-4 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
                  <p className="text-sm font-semibold text-emerald-800">Completion confirmed</p>
                  <p className="text-sm text-emerald-700 mt-2">The client confirmed completion on {formatDate(engagement.completed_at)}.</p>
                  {isClient && (
                    <div className="mt-5 border-t border-emerald-200 pt-5">
                      {existingReview ? (
                        <div>
                          <p className="text-sm font-semibold text-emerald-900">Your review</p>
                          <div className="flex items-center gap-1 mt-2" aria-label={`${existingReview.rating} out of 5 stars`}>
                            {Array.from({ length: 5 }, (_, index) => (
                              <Star key={index} className={`w-4 h-4 ${index < existingReview.rating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} />
                            ))}
                            <span className="ml-2 text-xs text-emerald-800">Submitted {formatDate(existingReview.created_at)}</span>
                          </div>
                          {existingReview.review_text && (
                            <p className="text-sm text-emerald-900 mt-3 whitespace-pre-wrap">{existingReview.review_text}</p>
                          )}
                        </div>
                      ) : (
                        <div>
                          <h3 className="text-sm font-semibold text-emerald-900">Review your lawyer</h3>
                          <p className="text-xs text-emerald-800 mt-1">Your rating helps future clients assess completed legal engagements.</p>
                          <div className="flex items-center gap-2 mt-3" role="group" aria-label="Choose a rating from 1 to 5">
                            {Array.from({ length: 5 }, (_, index) => {
                              const value = index + 1;
                              return (
                                <button key={value} type="button" onClick={() => setReviewRating(value)}
                                  aria-label={`${value} star${value === 1 ? '' : 's'}`}
                                  aria-pressed={reviewRating === value}
                                  className="p-1 rounded-md focus:outline-none focus:ring-2 focus:ring-amber-400">
                                  <Star className={`w-7 h-7 ${value <= reviewRating ? 'fill-amber-400 text-amber-400' : 'text-slate-300'}`} />
                                </button>
                              );
                            })}
                            <span className="text-xs text-emerald-900 ml-1">{reviewRating}/5</span>
                          </div>
                          <textarea value={reviewText} onChange={event => setReviewText(event.target.value)}
                            maxLength={2000} rows={4}
                            placeholder="Share your experience (optional). If you write feedback, use at least 20 characters."
                            className="w-full mt-3 rounded-xl border border-emerald-200 bg-white p-3 text-sm text-slate-800 outline-none focus:border-emerald-500 focus:ring-2 focus:ring-emerald-100" />
                          <div className="flex items-center justify-between gap-3 mt-2">
                            <span className="text-xs text-emerald-800">{reviewText.length}/2,000</span>
                            <button type="button" onClick={submitReview}
                              disabled={reviewSubmitting || (reviewText.trim().length > 0 && reviewText.trim().length < 20)}
                              className="rounded-xl bg-slate-900 px-4 py-2.5 text-sm font-semibold text-white hover:bg-slate-700 disabled:opacity-50">
                              {reviewSubmitting ? 'Submitting…' : 'Submit review'}
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {['active', 'completion_submitted'].includes(engagement.status) && (isClient || isLawyer) && (
                <div className="mt-6 rounded-xl border border-red-200 bg-white p-4">
                  <div className="flex items-start gap-3">
                    <AlertCircle className="w-5 h-5 text-red-600 mt-0.5" />
                    <div className="flex-1 min-w-0">
                      <h3 className="font-semibold text-slate-900">Report an engagement dispute</h3>
                      <p className="text-sm text-slate-600 mt-1 leading-6">
                        If there is a disagreement about the agreed scope, communication, documents, or delivery, either participant can report it for Handova platform review.
                      </p>
                      {!showDisputeForm ? (
                        <button
                          type="button"
                          onClick={() => setShowDisputeForm(true)}
                          className="mt-4 rounded-xl border border-red-200 px-4 py-2.5 text-sm font-semibold text-red-700 hover:bg-red-50"
                        >
                          Report a dispute
                        </button>
                      ) : (
                        <div className="mt-4">
                          <label className="block text-sm font-medium text-slate-700 mb-2">
                            Describe the dispute
                          </label>
                          <textarea
                            value={disputeReason}
                            onChange={event => setDisputeReason(event.target.value)}
                            maxLength={2000}
                            minLength={10}
                            rows={5}
                            required
                            placeholder="Explain the issue and what needs to be reviewed (10–2,000 characters)."
                            className="w-full rounded-xl border border-slate-200 p-3 text-sm outline-none focus:border-red-400 focus:ring-2 focus:ring-red-100"
                          />
                          <div className="flex items-center justify-between gap-3 mt-2">
                            <span className="text-xs text-slate-500">{disputeReason.length}/2,000</span>
                            <div className="flex gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  setShowDisputeForm(false);
                                  setDisputeReason('');
                                }}
                                disabled={processing}
                                className="rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                              >
                                Go back
                              </button>
                              <button
                                type="button"
                                onClick={raiseDispute}
                                disabled={processing || disputeReason.trim().length < 10}
                                className="rounded-xl bg-red-600 px-4 py-2.5 text-sm font-semibold text-white hover:bg-red-700 disabled:opacity-50"
                              >
                                {processing ? 'Submitting…' : 'Submit dispute'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              )}

              {['cancelled', 'disputed'].includes(engagement.status) && (
                <div className="mt-4 rounded-xl border border-slate-200 bg-slate-50 p-4">
                  <p className="text-sm font-semibold capitalize">{statusLabel(engagement.status)}</p>
                  <p className="text-sm text-slate-600 mt-2">This engagement is no longer in the active completion workflow.</p>
                  {engagement.status === 'disputed' && (
                    <div className="mt-3 border-t border-slate-200 pt-3">
                      <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">Reported dispute</p>
                      {engagement.dispute_reason && (
                        <p className="text-sm text-slate-700 mt-2 whitespace-pre-wrap">{engagement.dispute_reason}</p>
                      )}
                      <p className="text-xs text-slate-500 mt-2">
                        Raised by {engagement.dispute_raised_by === engagement.client_id ? 'the client' : engagement.dispute_raised_by === engagement.lawyer_id ? 'the lawyer' : 'a participant'}
                        {engagement.dispute_raised_at ? ` · ${formatDate(engagement.dispute_raised_at)}` : ''}
                      </p>
                      <p className="text-xs text-slate-500 mt-2">
                        The dispute is recorded for platform review. This status does not determine the legal merits of either party’s position.
                      </p>
                    </div>
                  )}
                </div>
              )}
            </section>
          </div>

          <aside className="space-y-4">
            <section className="rounded-2xl border border-slate-200 bg-white p-5">
              <h2 className="font-semibold text-sm">Engagement overview</h2>
              <div className="mt-4 space-y-4 text-sm">
                <div>
                  <p className="text-xs text-slate-400 mb-1">Current stage</p>
                  <p className="font-semibold capitalize">{statusLabel(engagement.status)}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-400 mb-1">Request</p>
                  <p className="font-medium">{request.title}</p>
                </div>
                <div>
                  <p className="text-xs text-slate-400 mb-1">Created</p>
                  <p className="font-medium">{formatDate(engagement.created_at)}</p>
                </div>
              </div>
              <Link
                to="/messages"
                className="inline-flex items-center justify-center gap-2 w-full mt-5 rounded-xl border border-slate-200 px-4 py-3 text-sm font-semibold hover:bg-slate-50"
              >
                <MessageSquare className="w-4 h-4" /> Open messages
              </Link>
            </section>

            <section className="rounded-2xl border border-slate-200 bg-white p-5">
              <div className="flex items-center gap-2">
                <Clock3 className="w-4 h-4 text-slate-500" />
                <h2 className="font-semibold text-sm">Important</h2>
              </div>
              <p className="text-xs text-slate-600 leading-6 mt-3">
                Handova records the agreed scope, fee, documents, and completion status. This workspace does not collect or hold the lawyer’s professional fee.
              </p>
            </section>

            <button
              onClick={loadWorkspace}
              className="inline-flex items-center justify-center gap-2 w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm font-semibold hover:bg-slate-50"
            >
              <RefreshCw className="w-4 h-4" /> Refresh workspace
            </button>
          </aside>
        </div>
      </div>
    </main>
  );
}
