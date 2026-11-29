import React, { useState, useEffect } from 'react';
import {
  Shield, Upload, CheckCircle2, AlertCircle,
  Loader2, ArrowLeft, FileText
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { useNavigate } from 'react-router-dom';

export default function VerificationPage() {
  const { user, profile } = useAuth();
  const navigate = useNavigate();
  const [step, setStep] = useState(1);
  const [loading, setLoading] = useState(false);
  const [uploading, setUploading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);
  const [verificationRequest, setVerificationRequest] = useState<Record<string, unknown> | null>(null);

  const [formData, setFormData] = useState({
    nin: '',
    ninDocUrl: '',
  });

  useEffect(() => {
    if (user) fetchVerificationStatus();
  }, [user]);

  const fetchVerificationStatus = async () => {
    try {
      const { data, error } = await supabase
        .from('verification_requests')
        .select('*')
        .eq('user_id', user?.id)
        .eq('request_type', 'identity')
        .order('submitted_at', { ascending: false })
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      setVerificationRequest(data);
    } catch (err) {
      console.error('Error fetching verification status:', err);
    }
  };

  const handleFileUpload = async (
    e: React.ChangeEvent<HTMLInputElement>,
    field: string
  ) => {
    const file = e.target.files?.[0];
    if (!file || !user) return;
    if (file.size > 10 * 1024 * 1024) {
      setError('File size must be less than 10MB');
      return;
    }
    setUploading(field);
    setError(null);
    try {
      const fileExt = file.name.split('.').pop();
      if (field !== 'ninDocUrl') throw new Error('Unsupported identity document type');
      const fileName = `identity-nin-${crypto.randomUUID()}.${fileExt}`;
      const filePath = `${user.id}/${fileName}`;

      const { error: uploadError } = await supabase.storage
        .from('verification-docs')
        .upload(filePath, file, { upsert: false });
      if (uploadError) throw uploadError;

      // Store the private Storage object path. Admin review creates a short-lived URL.
      setFormData((prev) => ({ ...prev, [field]: filePath }));

    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to upload document';
      setError(msg);
    } finally {
      setUploading(null);
    }
  };

  const handleSubmit = async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const { error: submissionError } = await supabase.rpc(
        'submit_identity_verification',
        {
          p_nin: formData.nin,
          p_nin_doc_path: formData.ninDocUrl,
        }
      );
      if (submissionError) throw submissionError;

      try {
        await supabase.functions.invoke('send-email', {
          body: {
            to: user.email,
            subject: 'Verification Request Received — Handova',
            template: 'verification_status',
            data: {
              name: profile?.full_name || 'User',
              status: 'Pending Review',
              link: `${window.location.origin}/verification`,
            },
          },
        });
      } catch (emailErr) {
        console.error('Failed to send verification email:', emailErr);
      }

      setSuccess(true);
    } catch (err: unknown) {
      if (formData.ninDocUrl) {
        try {
          const { error: cleanupError } = await supabase.functions.invoke(
            'cleanup-verification-uploads',
            { body: { paths: [formData.ninDocUrl] } }
          );
          if (cleanupError) {
            console.error('Identity upload cleanup failed:', cleanupError);
          }
        } catch (cleanupErr) {
          console.error('Identity upload cleanup request failed:', cleanupErr);
        }
      }

      const msg = err instanceof Error ? err.message : 'Failed to submit verification';
      setError(msg);
    } finally {
      setLoading(false);
    }
  };

  const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };

  // ── Already verified ──
  if (profile?.verification_status === 'verified') {
    return (
      <div className="min-h-screen bg-ink flex items-center justify-center p-5" style={font}>
        <div className="max-w-md w-full bg-ink border border-white/8 rounded-2xl p-10 text-center">
          <div className="w-16 h-16 bg-gold rounded-2xl flex items-center justify-center mx-auto mb-6">
            <Shield className="w-8 h-8 text-paper" />
          </div>
          <h2 className="text-[24px] font-black text-paper mb-3">Identity verified</h2>
          <p className="text-[13px] text-paper/45 mb-8 leading-relaxed">
            Your identity review is complete. This is an internal account verification status, not a public endorsement.
          </p>
          <button
            onClick={() => navigate('/dashboard')}
            className="w-full bg-gold text-black py-3.5 rounded-xl font-bold text-[14px] hover:bg-[#e0b030] transition-colors"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    );
  }

  // ── Submitted successfully ──
  if (success) {
    return (
      <div className="min-h-screen bg-ink flex items-center justify-center p-5" style={font}>
        <div className="max-w-md w-full bg-ink border border-white/8 rounded-2xl p-10 text-center">
          <div className="w-16 h-16 bg-gold/10 border border-gold/20 rounded-2xl flex items-center justify-center mx-auto mb-6">
            <Loader2 className="w-8 h-8 text-gold animate-spin" />
          </div>
          <h2 className="text-[24px] font-black text-paper mb-3">Under Review</h2>
          <p className="text-[13px] text-paper/45 mb-8 leading-relaxed">
            Your verification documents are being reviewed. We'll notify you within 24 hours.
          </p>
          <button
            onClick={() => navigate('/dashboard')}
            className="w-full bg-gold text-black py-3.5 rounded-xl font-bold text-[14px] hover:bg-[#e0b030] transition-colors"
          >
            Go to Dashboard
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-ink py-8 px-5" style={font}>
      <div className="max-w-xl mx-auto">

        {/* Back */}
        <button
          onClick={() => navigate(-1)}
          className="flex items-center gap-2 text-[13px] font-semibold text-paper/40 hover:text-paper transition-colors mb-6"
        >
          <ArrowLeft className="w-4 h-4" /> Back
        </button>

        {/* Header */}
        <div className="flex items-center gap-4 mb-6">
          <div className="w-12 h-12 bg-gold/15 rounded-xl flex items-center justify-center">
            <Shield className="w-6 h-6 text-gold" />
          </div>
          <div>
            <h1 className="text-[22px] font-black text-paper tracking-tight">Identity Verification</h1>
            <p className="text-[12px] text-paper/35">Complete verification to unlock all features</p>
          </div>
        </div>

        {/* Pending banner */}
        {verificationRequest?.status === 'pending' && (
          <div className="mb-5 flex items-center gap-3 p-4 bg-gold/8 border border-gold/20 rounded-xl">
            <Loader2 className="w-4 h-4 text-gold animate-spin flex-shrink-0" />
            <div>
              <p className="text-[12px] font-bold text-gold">Verification Pending</p>
              <p className="text-[11px] text-paper/35">We're reviewing your documents.</p>
            </div>
          </div>
        )}

        {/* Rejected banner */}
        {verificationRequest?.status === 'rejected' && (
          <div className="mb-5 p-4 bg-danger/8 border border-danger/20 rounded-xl">
            <div className="flex items-center gap-2 mb-2">
              <AlertCircle className="w-4 h-4 text-danger flex-shrink-0" />
              <p className="text-[12px] font-bold text-danger">Verification Rejected</p>
            </div>
            <p className="text-[11px] text-paper/40 mb-3">
              Reason: {(verificationRequest.rejection_reason as string) || 'Documents were unclear or invalid.'}
            </p>
            <button
              onClick={() => setVerificationRequest(null)}
              className="text-[11px] font-bold text-gold hover:text-gold-dark transition-colors"
            >
              Resubmit Documents →
            </button>
          </div>
        )}

        {/* Error */}
        {error && (
          <div className="mb-5 flex items-center gap-2 p-4 bg-danger/8 border border-danger/20 rounded-xl">
            <AlertCircle className="w-4 h-4 text-danger flex-shrink-0" />
            <p className="text-[12px] text-danger">{error}</p>
          </div>
        )}

        {(!verificationRequest || verificationRequest.status === 'rejected') && (
          <div className="space-y-4">

            {/* Step indicators */}
            <div className="flex items-center gap-2 mb-6">
              {[1, 2].map((s) => (
                <React.Fragment key={s}>
                  <div className={`w-8 h-8 rounded-xl flex items-center justify-center text-[12px] font-black transition-all ${
                    step === s
                      ? 'bg-gold text-black'
                      : step > s
                      ? 'bg-gold text-paper'
                      : 'bg-white/5 text-paper/30'
                  }`}>
                    {step > s ? <CheckCircle2 className="w-4 h-4" /> : s}
                  </div>
                  {s < 2 && (
                    <div className={`flex-1 h-px ${step > s ? 'bg-gold' : 'bg-white/8'}`} />
                  )}
                </React.Fragment>
              ))}
            </div>

            <AnimatePresence mode="wait">

              {/* ── Step 1: NIN ── */}
              {step === 1 && (
                <motion.div
                  key="step1"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="bg-ink border border-white/6 rounded-2xl p-6 space-y-5"
                >
                  <div>
                    <h3 className="text-[16px] font-bold text-paper mb-1">Enter your NIN</h3>
                    <p className="text-[12px] text-paper/35">Your 11-digit National Identification Number</p>
                  </div>

                  <div className="relative">
                    <FileText className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-paper/25" />
                    <input
                      type="text"
                      maxLength={11}
                      value={formData.nin}
                      onChange={(e) =>
                        setFormData({ ...formData, nin: e.target.value.replace(/\D/g, '') })
                      }
                      placeholder="11-digit NIN"
                      className="w-full pl-11 pr-4 py-3 bg-white/5 border border-white/8 rounded-xl text-[13px] text-paper placeholder-white/25 outline-none focus:border-gold/60 transition-colors"
                    />
                  </div>

                  <div className="flex items-center gap-2 p-3 bg-gold/5 border border-gold/10 rounded-xl">
                    <Shield className="w-3.5 h-3.5 text-gold flex-shrink-0" />
                    <p className="text-[11px] text-paper/40">
                      Your NIN is stored in your private verification record and is only available to authorised reviewers.
                    </p>
                  </div>

                  <button
                    disabled={formData.nin.length !== 11}
                    onClick={() => setStep(2)}
                    className="w-full bg-gold text-black py-3.5 rounded-xl font-bold text-[14px] hover:bg-[#e0b030] transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    Next — Upload ID
                  </button>
                </motion.div>
              )}

              {/* ── Step 2: Government ID ── */}
              {step === 2 && (
                <motion.div
                  key="step2"
                  initial={{ opacity: 0, x: 20 }}
                  animate={{ opacity: 1, x: 0 }}
                  exit={{ opacity: 0, x: -20 }}
                  className="bg-ink border border-white/6 rounded-2xl p-6 space-y-5"
                >
                  <div>
                    <h3 className="text-[16px] font-bold text-paper mb-1">Upload Government ID</h3>
                    <p className="text-[12px] text-paper/35">
                      NIN slip, Voter's card, International Passport, or Driver's Licence
                    </p>
                  </div>

                  <input
                    type="file"
                    id="nin-upload"
                    className="hidden"
                    accept="image/*,.pdf"
                    onChange={(e) => handleFileUpload(e, 'ninDocUrl')}
                  />
                  <label
                    htmlFor="nin-upload"
                    className={`flex flex-col items-center justify-center w-full aspect-video border-2 border-dashed rounded-xl cursor-pointer transition-all ${
                      formData.ninDocUrl
                        ? 'border-gold bg-gold/8'
                        : 'border-white/10 hover:border-gold/50 hover:bg-white/4'
                    }`}
                  >
                    {uploading === 'ninDocUrl' ? (
                      <div className="flex flex-col items-center gap-2">
                        <div className="w-6 h-6 border-2 border-gold border-t-transparent rounded-full animate-spin" />
                        <span className="text-[12px] text-paper/40">Uploading...</span>
                      </div>
                    ) : formData.ninDocUrl ? (
                      <div className="flex flex-col items-center gap-2">
                        <CheckCircle2 className="w-10 h-10 text-gold" />
                        <span className="text-[13px] font-bold text-gold">ID Uploaded</span>
                        <span className="text-[11px] text-paper/30">Click to replace</span>
                      </div>
                    ) : (
                      <div className="flex flex-col items-center gap-2">
                        <Upload className="w-10 h-10 text-paper/15" />
                        <span className="text-[13px] font-semibold text-paper/40">Click to upload ID</span>
                        <span className="text-[11px] text-paper/20">JPG, PNG, PDF · Max 10MB</span>
                      </div>
                    )}
                  </label>

                  <div className="flex gap-3">
                    <button
                      onClick={() => setStep(1)}
                      className="flex-1 py-3.5 rounded-xl font-bold text-[14px] text-paper/40 hover:bg-white/5 transition-colors"
                    >
                      Back
                    </button>
                    <button
                      disabled={!formData.ninDocUrl}
                      onClick={handleSubmit}
                      className="flex-[2] bg-gold text-paper py-3.5 rounded-xl font-bold text-[14px] hover:bg-gold-dark transition-colors disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                    >
                      {loading && <Loader2 className="w-4 h-4 animate-spin" />}
                      Submit Identity Verification
                    </button>
                  </div>
                </motion.div>
              )}



            </AnimatePresence>
          </div>
        )}
      </div>
    </div>
  );
}
