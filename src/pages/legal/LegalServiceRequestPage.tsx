import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  ArrowLeft, ArrowRight, Scale, Loader2, CheckCircle2,
  AlertCircle, FileText, MapPin, CalendarDays
} from 'lucide-react';
import { supabase, requireValidSession } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';

const SERVICES = [
  { value: 'tenancy_agreement_review', label: 'Tenancy agreement review', description: 'Review an existing tenancy or rental agreement.' },
  { value: 'property_title_review', label: 'Property title review', description: 'Review ownership documents and title records.' },
  { value: 'agreement_drafting', label: 'Agreement drafting', description: 'Prepare a property-related legal agreement.' },
  { value: 'property_due_diligence', label: 'Property due diligence', description: 'Conduct legal checks before a property transaction.' },
  { value: 'conveyancing', label: 'Conveyancing', description: 'Legal work relating to the transfer of property.' },
  { value: 'property_legal_advice', label: 'Property legal advice', description: 'Get advice on a property-related legal matter.' },
];

interface LawyerProfile {
  user_id: string;
  specialty: string;
  full_name: string | null;
  username: string | null;
  avatar_url: string | null;
}

export default function LegalServiceRequestPage() {
  const { lawyerId } = useParams<{ lawyerId: string }>();
  const { user } = useAuth();
  const navigate = useNavigate();

  const [lawyer, setLawyer] = useState<LawyerProfile | null>(null);
  const [loadingLawyer, setLoadingLawyer] = useState(true);
  const [serviceType, setServiceType] = useState('');
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [propertyLocation, setPropertyLocation] = useState('');
  const [preferredDate, setPreferredDate] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [conversationWarning, setConversationWarning] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [requestId, setRequestId] = useState('');
  const [conversationId, setConversationId] = useState('');

  useEffect(() => {
    let active = true;

    const loadLawyer = async () => {
      if (!lawyerId) {
        setLoadingLawyer(false);
        return;
      }

      setLoadingLawyer(true);
      const { data: verification, error: verificationError } = await supabase
        .from('lawyer_verifications')
        .select('user_id, specialty')
        .eq('user_id', lawyerId)
        .eq('status', 'approved')
        .maybeSingle();

      if (verificationError || !verification) {
        if (active) {
          setLawyer(null);
          setLoadingLawyer(false);
        }
        return;
      }

      const { data: profile, error: profileError } = await supabase
        .from('public_profiles')
        .select('id, full_name, username, avatar_url')
        .eq('id', lawyerId)
        .maybeSingle();

      if (active) {
        if (profileError || !profile) {
          setLawyer(null);
        } else {
          setLawyer({
            user_id: verification.user_id,
            specialty: verification.specialty,
            full_name: profile.full_name,
            username: profile.username,
            avatar_url: profile.avatar_url,
          });
        }
        setLoadingLawyer(false);
      }
    };

    loadLawyer();
    return () => { active = false; };
  }, [lawyerId]);

  const compatibleServices = SERVICES.filter(service => {
    if (!lawyer) return false;
    if (lawyer.specialty === 'both') return true;
    if (lawyer.specialty === 'tenancy') {
      return [
        'tenancy_agreement_review',
        'agreement_drafting',
        'property_legal_advice',
      ].includes(service.value);
    }
    if (lawyer.specialty === 'property_title') {
      return [
        'property_title_review',
        'agreement_drafting',
        'property_due_diligence',
        'conveyancing',
        'property_legal_advice',
      ].includes(service.value);
    }
    return false;
  });

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    setError('');

    if (!user || !lawyer || !lawyerId) {
      setError('Your session or the selected lawyer could not be verified. Please refresh and try again.');
      return;
    }
    if (!serviceType) {
      setError('Select the legal service you need.');
      return;
    }
    if (title.trim().length < 5 || title.trim().length > 160) {
      setError('The request title must be between 5 and 160 characters.');
      return;
    }
    if (description.trim().length < 20 || description.trim().length > 10000) {
      setError('Please describe the matter in at least 20 characters.');
      return;
    }

    setSubmitting(true);
    try {
      if (!(await requireValidSession())) {
        throw new Error('Your session has expired. Please sign in again.');
      }

      const { data, error: insertError } = await supabase
        .from('legal_service_requests')
        .insert({
          client_id: user.id,
          lawyer_id: lawyerId,
          service_type: serviceType,
          title: title.trim(),
          description: description.trim(),
          property_location: propertyLocation.trim() || null,
          preferred_completion_date: preferredDate || null,
          status: 'awaiting_proposal',
        })
        .select('id')
        .single();

      if (insertError) throw insertError;

      setRequestId(data.id);
      setSubmitted(true);

      const { data: linkedConversationId, error: conversationError } = await supabase.rpc(
        'create_legal_service_conversation',
        { p_request_id: data.id }
      );

      if (conversationError || !linkedConversationId) {
        console.error('Legal request saved, but conversation creation failed:', conversationError);
        setConversationWarning(true);
      } else {
        setConversationId(linkedConversationId);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit your legal request. Please try again.');
    } finally {
      setSubmitting(false);
    }
  };

  const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-900 outline-none transition focus:border-slate-500 focus:ring-2 focus:ring-slate-100 placeholder:text-slate-400';
  const labelClass = 'mb-2 block text-sm font-semibold text-slate-800';

  if (loadingLawyer) {
    return (
      <main className="min-h-[70vh] flex items-center justify-center bg-slate-50">
        <Loader2 className="h-6 w-6 animate-spin text-slate-500" />
      </main>
    );
  }

  if (!lawyer) {
    return (
      <main className="min-h-[70vh] bg-slate-50 px-5 py-16">
        <div className="mx-auto max-w-lg rounded-2xl border border-slate-200 bg-white p-8 text-center">
          <AlertCircle className="mx-auto mb-4 h-9 w-9 text-amber-600" />
          <h1 className="text-xl font-semibold text-slate-900">Lawyer unavailable</h1>
          <p className="mt-2 text-sm leading-6 text-slate-600">
            This lawyer is not currently accepting new legal requests through Handova.
          </p>
          <Link to="/lawyers" className="mt-6 inline-flex items-center gap-2 text-sm font-semibold text-slate-900 hover:underline">
            <ArrowLeft className="h-4 w-4" /> Return to lawyer directory
          </Link>
        </div>
      </main>
    );
  }

  if (submitted) {
    return (
      <main className="min-h-[70vh] bg-slate-50 px-5 py-16">
        <div className="mx-auto max-w-xl rounded-2xl border border-slate-200 bg-white p-8 sm:p-10">
          <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-full bg-emerald-50">
            <CheckCircle2 className="h-6 w-6 text-emerald-700" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">Request submitted</p>
          <h1 className="mt-2 text-2xl font-semibold tracking-tight text-slate-900">Your legal request is with the lawyer.</h1>
          <p className="mt-3 text-sm leading-6 text-slate-600">
            {lawyer.full_name || 'Your selected lawyer'} can review the details and send you a proposal with their scope of work, fee and expected delivery time.
          </p>
          <div className="mt-6 rounded-xl border border-slate-200 bg-slate-50 p-4">
            <p className="text-xs text-slate-500">Request reference</p>
            <p className="mt-1 break-all font-mono text-xs text-slate-800">{requestId}</p>
          </div>
          {conversationWarning && (
            <p className="mt-4 text-sm text-amber-700">
              Your request was saved, but the conversation could not be opened automatically. You can still access your messages.
            </p>
          )}
          <div className="mt-7 flex flex-wrap gap-3">
            <button
              onClick={() => navigate(conversationId ? `/messages?id=${conversationId}` : '/messages')}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-slate-900 px-5 py-3 text-sm font-semibold text-white hover:bg-slate-700"
            >
              {conversationId ? 'Open conversation' : 'Open messages'} <ArrowRight className="h-4 w-4" />
            </button>
            <Link to="/lawyers" className="inline-flex items-center rounded-xl border border-slate-200 px-5 py-3 text-sm font-semibold text-slate-700 hover:bg-slate-50">
              Lawyer directory
            </Link>
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-slate-50 pb-20">
      <div className="mx-auto max-w-3xl px-5 py-8 sm:py-12">
        <Link to="/lawyers" className="mb-7 inline-flex items-center gap-2 text-sm font-medium text-slate-500 hover:text-slate-900">
          <ArrowLeft className="h-4 w-4" /> Back to lawyers
        </Link>

        <header className="mb-8">
          <div className="mb-4 flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white">
            <Scale className="h-5 w-5" />
          </div>
          <p className="text-xs font-semibold uppercase tracking-[0.15em] text-slate-500">Legal services</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-slate-900">Tell the lawyer what you need.</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
            Describe your property-related legal matter. The lawyer will review your request and send a proposal for you to consider before any work begins.
          </p>
        </header>

        <section className="mb-6 flex items-center gap-4 rounded-2xl border border-slate-200 bg-white p-5">
          {lawyer.avatar_url ? (
            <img src={lawyer.avatar_url} alt="" className="h-12 w-12 rounded-full object-cover" />
          ) : (
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-slate-100 text-slate-600">
              <Scale className="h-5 w-5" />
            </div>
          )}
          <div className="min-w-0">
            <p className="text-xs text-slate-500">Your selected lawyer</p>
            <p className="mt-0.5 truncate font-semibold text-slate-900">{lawyer.full_name || 'Lawyer'}</p>
            {lawyer.username && <p className="text-xs text-slate-500">@{lawyer.username}</p>}
          </div>
          <span className="ml-auto shrink-0 rounded-full bg-slate-100 px-3 py-1.5 text-xs font-medium text-slate-600">
            Selected
          </span>
        </section>

        <form onSubmit={handleSubmit} className="space-y-6">
          <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
            <div className="mb-6">
              <h2 className="font-semibold text-slate-900">The legal service</h2>
              <p className="mt-1 text-sm text-slate-500">Choose the service that best describes your needs.</p>
            </div>

            <div className="space-y-3">
              {compatibleServices.map(service => (
                <label
                  key={service.value}
                  className={`flex cursor-pointer gap-3 rounded-xl border p-4 transition ${
                    serviceType === service.value
                      ? 'border-slate-800 bg-slate-50 ring-1 ring-slate-800'
                      : 'border-slate-200 hover:border-slate-400'
                  }`}
                >
                  <input
                    type="radio"
                    name="serviceType"
                    value={service.value}
                    checked={serviceType === service.value}
                    onChange={event => setServiceType(event.target.value)}
                    className="mt-1 accent-slate-900"
                  />
                  <span>
                    <span className="block text-sm font-semibold text-slate-900">{service.label}</span>
                    <span className="mt-1 block text-xs leading-5 text-slate-500">{service.description}</span>
                  </span>
                </label>
              ))}
            </div>

            <div className="mt-6">
              <label htmlFor="request-title" className={labelClass}>Request title</label>
              <input
                id="request-title"
                value={title}
                onChange={event => setTitle(event.target.value)}
                maxLength={160}
                required
                placeholder="e.g. Review of my tenancy agreement"
                className={inputClass}
              />
              <p className="mt-1.5 text-right text-xs text-slate-400">{title.length}/160</p>
            </div>

            <div className="mt-5">
              <label htmlFor="request-description" className={labelClass}>Explain what you need</label>
              <textarea
                id="request-description"
                value={description}
                onChange={event => setDescription(event.target.value)}
                minLength={20}
                maxLength={10000}
                rows={6}
                required
                placeholder="Describe the situation, what you want the lawyer to review or prepare, and any important details..."
                className={`${inputClass} resize-y`}
              />
              <p className="mt-1.5 text-right text-xs text-slate-400">{description.length}/10,000</p>
            </div>
          </section>

          <section className="rounded-2xl border border-slate-200 bg-white p-5 sm:p-7">
            <div className="mb-6">
              <h2 className="font-semibold text-slate-900">Property details</h2>
              <p className="mt-1 text-sm text-slate-500">Optional, but useful if your request concerns a specific property.</p>
            </div>

            <div>
              <label htmlFor="property-location" className={labelClass}>
                <MapPin className="mr-1 inline h-4 w-4" /> Property location
              </label>
              <input
                id="property-location"
                value={propertyLocation}
                onChange={event => setPropertyLocation(event.target.value)}
                maxLength={500}
                placeholder="Area, city and state"
                className={inputClass}
              />
            </div>

            <div className="mt-5">
              <label htmlFor="preferred-date" className={labelClass}>
                <CalendarDays className="mr-1 inline h-4 w-4" /> Preferred completion date
              </label>
              <input
                id="preferred-date"
                type="date"
                value={preferredDate}
                min={new Date().toISOString().slice(0, 10)}
                onChange={event => setPreferredDate(event.target.value)}
                className={inputClass}
              />
              <p className="mt-1.5 text-xs text-slate-500">This is a preference, not a confirmed delivery deadline.</p>
            </div>
          </section>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-700">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" /> {error}
            </div>
          )}

          <div className="rounded-xl border border-slate-200 bg-white p-4 text-sm leading-6 text-slate-600">
            <FileText className="mr-2 inline h-4 w-4 text-slate-500" />
            Sending this request does not commit you to hiring the lawyer. The lawyer must first send a proposal stating the scope, fee and delivery timeline. You decide whether to accept it.
          </div>

          <button
            type="submit"
            disabled={submitting || !serviceType}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-slate-900 px-6 py-4 text-sm font-semibold text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {submitting ? <><Loader2 className="h-4 w-4 animate-spin" /> Submitting request...</> : <>Send legal request <ArrowRight className="h-4 w-4" /></>}
          </button>
        </form>
      </div>
    </main>
  );
}
