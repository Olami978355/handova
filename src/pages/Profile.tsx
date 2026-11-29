import React, { useState, useEffect, useRef } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  User, Shield, Mail, Phone, Camera,
  Loader2, AlertCircle, CheckCircle,
  Lock, Bell, CreditCard, LogOut,
  ChevronRight, ArrowLeft
} from 'lucide-react';
import { motion, AnimatePresence } from 'framer-motion';
import { AgentCardRequest } from '../components/profile/AgentCardRequest';
import { ID_CARD_FEATURE_ENABLED } from '../constants';
import { PayoutSettings } from '../components/profile/PayoutSettings';
import { CompanyInspectionFee } from '../components/profile/CompanyInspectionFee';
import { ChangePasswordSection } from '../components/profile/ChangePasswordSection';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { usePushNotifications } from '../hooks/usePushNotifications';

type Tab = 'profile' | 'security' | 'payments' | 'notifications';

const tabs: { id: Tab; icon: React.ElementType; label: string }[] = [
  { id: 'profile', icon: User, label: 'Profile Info' },
  { id: 'security', icon: Lock, label: 'Security' },
  { id: 'payments', icon: CreditCard, label: 'Payments & Payouts' },
  { id: 'notifications', icon: Bell, label: 'Notifications' },
];

export default function Profile() {
  const { user, profile, signOut, updateProfile } = useAuth();
  const { supported: pushSupported, subscribed: pushSubscribed, loading: pushLoading, permission: pushPermission, requestPermission } = usePushNotifications();
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [uploadLoading, setUploadLoading] = useState(false);
  const [pendingAvatarFile, setPendingAvatarFile] = useState<File | null>(null);
  const [pendingAvatarPreview, setPendingAvatarPreview] = useState<string | null>(null);

  useEffect(() => {
    return () => {
      if (pendingAvatarPreview) URL.revokeObjectURL(pendingAvatarPreview);
    };
  }, [pendingAvatarPreview]);
  const [usernameStatus, setUsernameStatus] = useState<'idle' | 'checking' | 'available' | 'taken' | 'invalid' | 'error'>('idle');
  const usernameCheckId = useRef(0);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<Tab>('profile');
  const [notifyEmail, setNotifyEmail] = useState(profile?.notify_email !== false);
  const [notifyPush, setNotifyPush] = useState(profile?.notify_push !== false);
  const [notificationSaving, setNotificationSaving] = useState(false);
  const [notificationFeedback, setNotificationFeedback] = useState('');
  useEffect(() => {
    setNotifyEmail(profile?.notify_email !== false);
    setNotifyPush(profile?.notify_push !== false);
  }, [profile?.notify_email, profile?.notify_push]);
  const saveNotificationPreferences = async () => {
    setNotificationSaving(true);
    setNotificationFeedback("");
    try {
      if (notifyPush && !pushSubscribed) {
        if (!pushSupported) throw new Error("Browser push notifications are not supported in this browser.");
        if (pushPermission === "denied") throw new Error("Notifications are blocked in your browser settings. Allow them for Handova, then try again.");
        const subscription = await requestPermission();
        if (!subscription.success) throw new Error("Could not enable browser notifications. Check your browser permission and try again.");
      }
      const result = await updateProfile({ notify_email: notifyEmail, notify_push: notifyPush });
      if (!result.success) throw new Error(result.error?.message || "Unable to save preferences");
      setNotificationFeedback("Your notification preferences have been saved.");
    } catch (err) {
      setNotificationFeedback(err instanceof Error ? err.message : "Unable to save preferences.");
    } finally {
      setNotificationSaving(false);
    }
  };

  const [formData, setFormData] = useState({
    fullName: profile?.full_name || '',
    phone: profile?.phone || '',
    phonePublic: profile?.phone_public || false,
    avatarUrl: profile?.avatar_url || '',
    username: profile?.username || '',
    bio: profile?.bio || '',
  });

  const isDirty =
    formData.fullName !== (profile?.full_name || '') ||
    formData.phone !== (profile?.phone || '') ||
    formData.phonePublic !== (profile?.phone_public || false) ||
    (formData.username || '') !== (profile?.username || '') ||
    (formData.bio || '') !== (profile?.bio || '');

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setFormData({ ...formData, [e.target.name]: e.target.value });
    if (error) setError(null);
    if (success) setSuccess(null);
  };

  const checkUsername = async (value: string) => {
    const requestId = ++usernameCheckId.current;
    const cleaned = value.toLowerCase().trim();

    if (!cleaned || cleaned === profile?.username) {
      setUsernameStatus('idle');
      return;
    }

    if (!/^[a-z0-9_]{3,20}$/.test(cleaned)) {
      setUsernameStatus('invalid');
      return;
    }

    setUsernameStatus('checking');

    const { data, error: usernameError } = await supabase
      .from('profiles')
      .select('id')
      .eq('username', cleaned)
      .maybeSingle();

    if (requestId !== usernameCheckId.current) return;

    if (usernameError) {
      setUsernameStatus('error');
      return;
    }

    setUsernameStatus(data ? 'taken' : 'available');
  };

  const handleUsernameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const value = e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '');
    setFormData(prev => ({ ...prev, username: value }));
    checkUsername(value);
  };

  const handleUpdateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!user || loading) return;

    const usernameChanged = formData.username !== (profile?.username || '');
    if (usernameChanged && formData.username.trim() && usernameStatus !== 'available') {
      setError(
        usernameStatus === 'checking'
          ? 'Please wait while we check your username.'
          : usernameStatus === 'taken'
          ? 'That username is already in use.'
          : usernameStatus === 'error'
          ? 'We could not verify that username. Please try again.'
          : 'Please enter a valid, available username.'
      );
      return;
    }

    setLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const result = await updateProfile({
        full_name: formData.fullName,
        phone: formData.phone,
        avatar_url: formData.avatarUrl || profile?.avatar_url || null,
        username: formData.username || null,
        phone_public: formData.phonePublic,
        bio: formData.bio || null,
        email: user.email || '',
      });
      if (!result.success) throw new Error(result.error?.message || 'Failed to update');
      setSuccess('Profile updated successfully');
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update profile');
    } finally {
      setLoading(false);
    }
  };

  const handleAvatarSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !user) return;

    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.type)) {
      setError('Choose a JPG, PNG or WebP image.');
      return;
    }

    if (file.size > 5 * 1024 * 1024) {
      setError('Photo must be 5MB or smaller.');
      return;
    }

    setError(null);
    setSuccess(null);
    setPendingAvatarFile(file);
    setPendingAvatarPreview(URL.createObjectURL(file));
  };

  const cancelAvatarSelect = () => {
    setPendingAvatarFile(null);
    setPendingAvatarPreview(null);
  };

  const confirmAvatarUpload = async () => {
    if (!pendingAvatarFile || !user) return;
    setUploadLoading(true);
    setError(null);
    setSuccess(null);

    try {
      const fileExt = pendingAvatarFile.type === 'image/png'
        ? 'png'
        : pendingAvatarFile.type === 'image/webp'
        ? 'webp'
        : 'jpg';
      const filePath = `${user.id}/avatar.${fileExt}`;

      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, pendingAvatarFile, {
          upsert: true,
          contentType: pendingAvatarFile.type,
        });

      if (uploadError) throw uploadError;

      const { data: { publicUrl } } = supabase.storage
        .from('avatars')
        .getPublicUrl(filePath);

      const bustedUrl = `${publicUrl}?t=${Date.now()}`;
      setFormData(prev => ({ ...prev, avatarUrl: bustedUrl }));

      const result = await updateProfile({
        avatar_url: bustedUrl,
        full_name: profile?.full_name || '',
        phone: profile?.phone || '',
        email: user.email || '',
      });

      if (!result.success) throw new Error(result.error?.message || 'Failed to save');
      setSuccess('Photo updated successfully');
      setPendingAvatarFile(null);
      setPendingAvatarPreview(null);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to upload photo');
    } finally {
      setUploadLoading(false);
    }
  };

  const handleSignOut = async () => {
    await signOut();
    navigate('/');
  };

  return (
    <div
      className="min-h-screen min-w-0 bg-ink"
      style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
    >
      {/* Header */}
      <div className="bg-slate/20 border-b border-white/5 px-5 py-5">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={() => navigate(-1)}
              className="w-9 h-9 bg-white/5 rounded-xl flex items-center justify-center text-paper/50 hover:text-paper hover:bg-white/8 transition-all"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>
            <h1 className="text-[18px] font-bold text-paper">Account Settings</h1>
          </div>
        </div>
      </div>

      <div className="max-w-6xl mx-auto w-full min-w-0 px-4 sm:px-5 lg:px-8 py-5 sm:py-7">
        {/* Profile cover and identity */}
        <section className="mb-6 overflow-hidden rounded-2xl border border-white/[0.08] bg-[#111419]">
          <div className="relative h-28 sm:h-36 bg-gradient-to-r from-[#302713] via-[#1b1b1b] to-[#111419]">
            <div className="absolute inset-0 bg-gradient-to-t from-[#111419]/50 to-transparent" />
            <div className="absolute bottom-4 left-5 text-[10px] font-semibold uppercase tracking-[0.24em] text-gold/70">
              Handova
            </div>
          </div>
          <div className="px-4 pt-5 pb-5 sm:px-6">
                      <section className="rounded-xl border border-white/[0.08] bg-white/[0.025] p-4 sm:p-5">
                        <div className="flex flex-col sm:flex-row sm:items-center gap-4">
                          <div className="relative h-24 w-24 shrink-0 overflow-hidden rounded-full border border-gold/30 bg-gold/10 ring-4 ring-[#111419] flex items-center justify-center text-gold text-2xl font-bold">
                            {(pendingAvatarPreview || formData.avatarUrl || profile?.avatar_url) ? (
                              <img src={pendingAvatarPreview || formData.avatarUrl || profile?.avatar_url || ''} alt="Profile photo preview" className="h-full w-full object-cover" />
                            ) : (
                              (profile?.full_name || formData.fullName || 'U').charAt(0).toUpperCase()
                            )}
                            {uploadLoading && (
                              <div className="absolute inset-0 flex items-center justify-center bg-black/60">
                                <Loader2 className="h-5 w-5 animate-spin text-white" />
                              </div>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="mb-4">
                              <h2 className="text-xl sm:text-2xl font-bold tracking-tight text-paper">
                                {formData.fullName || profile?.full_name || 'Your profile'}
                              </h2>
                              {(formData.username || profile?.username) && (
                                <p className="mt-1 text-sm text-paper/45">
                                  @{formData.username || profile?.username}
                                </p>
                              )}
                              <div className="mt-2 flex flex-wrap items-center gap-2">
                                <span className="rounded-md border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] font-semibold capitalize text-paper/65">
                                  {profile?.role || 'Account'}
                                </span>
                                {profile?.verification_status === 'verified' && (
                                  <span className="inline-flex items-center gap-1 rounded-md border border-gold/25 bg-gold/10 px-2.5 py-1 text-[11px] font-semibold text-gold">
                                    <CheckCircle className="h-3 w-3" /> Verified
                                  </span>
                                )}
                              </div>
                              {(profile?.agent_id || profile?.landlord_id) && (
                                <p className="mt-2 text-[10px] font-mono text-paper/35">
                                  ID: {profile.agent_id || profile.landlord_id}
                                </p>
                              )}
                            </div>
                            <h3 className="text-sm font-semibold text-paper">Profile photo</h3>
                            <p className="mt-1 text-xs leading-relaxed text-paper/40">Use a clear photo so people can recognise your profile. JPG, PNG or WebP, up to 5MB.</p>
                            <label className={`mt-3 inline-flex cursor-pointer items-center gap-2 rounded-lg border border-gold/30 bg-gold/10 px-3.5 py-2.5 text-xs font-semibold text-gold transition-colors hover:bg-gold/15 ${uploadLoading ? 'pointer-events-none opacity-50' : ''}`}>
                              <Camera className="h-4 w-4" />
                              {pendingAvatarFile ? 'Choose a different photo' : 'Choose photo'}
                              <input type="file" accept="image/jpeg,image/png,image/webp" className="sr-only" disabled={uploadLoading} onChange={handleAvatarSelect} />
                            </label>
                          </div>
                        </div>
                        {pendingAvatarPreview && (
                          <div className="mt-4 flex flex-col gap-3 border-t border-white/[0.07] pt-4 sm:flex-row sm:items-center sm:justify-between">
                            <p className="text-xs text-paper/55">New photo selected. Upload it to apply the change.</p>
                            <div className="flex gap-2 sm:shrink-0">
                              <button type="button" onClick={cancelAvatarSelect} disabled={uploadLoading} className="flex-1 rounded-lg border border-white/10 px-4 py-2.5 text-xs font-semibold text-paper/60 transition-colors hover:bg-white/5 disabled:opacity-40 sm:flex-none">
                                Cancel
                              </button>
                              <button type="button" onClick={confirmAvatarUpload} disabled={uploadLoading} className="flex-1 inline-flex items-center justify-center gap-2 rounded-lg bg-gold px-4 py-2.5 text-xs font-bold text-ink transition-colors hover:bg-gold-dark disabled:opacity-50 sm:flex-none">
                                {uploadLoading && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                                {uploadLoading ? 'Uploading�' : 'Upload photo'}
                              </button>
                            </div>
                          </div>
                        )}
                      </section>
          </div>
        </section>

        <nav aria-label="Account settings" className="lg:hidden mb-5 -mx-1">
          <div className="flex gap-2 overflow-x-auto px-1 pb-2">
            {tabs.map(({ id, icon: Icon, label }) => (
              <button
                key={id}
                type="button"
                onClick={() => setActiveTab(id)}
                aria-current={activeTab === id ? 'page' : undefined}
                className={`flex flex-shrink-0 items-center gap-2 rounded-lg border px-3.5 py-2.5 text-[12px] font-semibold transition-colors ${
                  activeTab === id
                    ? 'border-gold/40 bg-gold/10 text-gold'
                    : 'border-white/8 bg-[#111419] text-paper/55'
                }`}
              >
                <Icon className="h-4 w-4" />
                {label}
              </button>
            ))}
          </div>
        </nav>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5 lg:gap-7">

          {/* ── Sidebar ── */}
          <div className="lg:col-span-1 space-y-4 order-2 lg:order-1 min-w-0">

            {/* Profile card */}
            <div className="bg-slate/20 border border-white/6 rounded-2xl p-5">
              {/* Nav tabs */}
              <div className="hidden lg:block space-y-1">
                {tabs.map(({ id, icon: Icon, label }) => (
                  <button
                    key={id}
                    onClick={() => setActiveTab(id)}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-[13px] font-semibold transition-all ${
                      activeTab === id
                        ? 'bg-gold/20 text-gold'
                        : 'text-paper/50 hover:bg-white/5 hover:text-paper'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {label}
                    </div>
                    <ChevronRight className="w-3.5 h-3.5 opacity-40" />
                  </button>
                ))}
              </div>
            </div>

            {/* Verification card */}
            <div className={`rounded-2xl p-5 border ${
              profile?.verification_status === 'verified'
                ? 'bg-gold/10 border-gold/25'
                : profile?.verification_status === 'pending_verification'
                ? 'bg-gold/5 border-gold/15'
                : 'bg-slate/20 border-white/6'
            }`}>
              <div className="flex items-start gap-3">
                <Shield className={`w-5 h-5 flex-shrink-0 mt-0.5 ${
                  profile?.verification_status === 'verified'
                    ? 'text-gold'
                    : profile?.verification_status === 'pending_verification'
                    ? 'text-gold'
                    : 'text-paper/30'
                }`} />
                <div className="flex-1 min-w-0">
                  <p className="text-[13px] font-bold text-paper mb-1">
                    {profile?.verification_status === 'verified'
                      ? 'Account Verified'
                      : profile?.verification_status === 'pending_verification'
                      ? 'Verification Under Review'
                      : 'Get Verified'
                    }
                  </p>
                  <p className="text-[11px] text-paper/40 leading-relaxed">
                    {profile?.verification_status === 'verified'
                      ? (profile?.role === 'landlord' || profile?.role === 'agent' ? 'Your identity is verified. Listings go live immediately.' : 'Your identity is verified. Deals and messages carry more trust with landlords and agents.')
                      : profile?.verification_status === 'pending_verification'
                      ? 'We are reviewing your documents. Usually within 24 hours.'
                      : (profile?.role === 'landlord' || profile?.role === 'agent' ? 'Submit your NIN and one supporting government-issued ID for internal identity review.' : 'Submit your NIN and supporting ID for internal identity review. Your approval helps unlock faster listing publication.')
                    }
                  </p>
                  {profile?.verification_status !== 'verified' &&
                    profile?.verification_status !== 'pending_verification' && (
                    <Link
                      to="/verification"
                      className="inline-flex items-center gap-1 mt-3 text-[12px] font-bold text-gold hover:text-gold-dark transition-colors"
                    >
                      Start Verification <ChevronRight className="w-3 h-3" />
                    </Link>
                  )}
                </div>
              </div>
            </div>
            {/* Agent/Landlord Digital ID Card — NEW */}
            {ID_CARD_FEATURE_ENABLED && <AgentCardRequest />}

          </div>

          {/* ── Main content ── */}
          <div className="lg:col-span-2 order-1 lg:order-2 min-w-0">
            <div className="bg-[#111419] border border-white/[0.07] rounded-xl sm:rounded-2xl p-4 sm:p-5 lg:p-7">
              <AnimatePresence mode="wait">

                {/* Profile tab */}
                {activeTab === 'profile' && (
                  <motion.div
                    key="profile"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2 }}
                  >
                    <h2 className="text-[16px] font-bold text-paper mb-5">Profile Information</h2>

                    {error && (
                      <div className="mb-5 flex items-start gap-3 p-4 bg-danger/10 border border-danger/20 rounded-xl">
                        <AlertCircle className="w-4 h-4 text-danger flex-shrink-0 mt-0.5" />
                        <p className="text-[13px] text-danger">{error}</p>
                      </div>
                    )}

                    {success && (
                      <div className="mb-5 flex items-start gap-3 p-4 bg-gold/15 border border-gold/25 rounded-xl">
                        <CheckCircle className="w-4 h-4 text-gold flex-shrink-0 mt-0.5" />
                        <p className="text-[13px] text-gold">{success}</p>
                      </div>
                    )}

                    <form onSubmit={handleUpdateProfile} className="space-y-5">

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div>
                          <label className="block text-[12px] font-semibold text-paper/40 uppercase tracking-wider mb-2">
                            Full Name
                          </label>
                          <div className="relative">
                            <User className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-paper/25 pointer-events-none" />
                            <input
                              type="text"
                              name="fullName"
                              value={formData.fullName}
                              onChange={handleChange}
                              required
                              className="w-full pl-11 pr-4 py-3.5 bg-white/5 border border-white/10 rounded-xl text-[14px] text-paper placeholder:text-paper/25 focus:outline-none focus:border-gold transition-colors"
                            />
                          </div>
                        </div>
                        <div>
                          <label className="block text-[12px] font-semibold text-paper/40 uppercase tracking-wider mb-2">
                            Phone Number
                          </label>
                          <div className="relative">
                            <Phone className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-paper/25 pointer-events-none" />
                            <input
                              type="tel"
                              name="phone"
                              value={formData.phone}
                              onChange={handleChange}
                              placeholder="+234..."
                              className="w-full pl-11 pr-4 py-3.5 bg-white/5 border border-white/10 rounded-xl text-[14px] text-paper placeholder:text-paper/25 focus:outline-none focus:border-gold transition-colors"
                            />
                          </div>
                          <div className="flex items-center gap-2 mt-3">
                            <button
                              type="button"
                              role="switch"
                              aria-checked={formData.phonePublic}
                              onClick={() => setFormData(prev => ({ ...prev, phonePublic: !prev.phonePublic }))}
                              className={`relative inline-flex h-5 w-9 flex-shrink-0 items-center rounded-full transition-colors ${
                                formData.phonePublic ? 'bg-gold' : 'bg-white/15'
                              }`}
                            >
                              <span
                                className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                                  formData.phonePublic ? 'translate-x-4' : 'translate-x-1'
                                }`}
                              />
                            </button>
                            <span className="text-[11px] text-paper/40">Show my phone number on my public profile</span>
                          </div>
                        </div>
                      </div>

                      <div>
                        <label className="block text-[12px] font-semibold text-paper/40 uppercase tracking-wider mb-2">
                          Username
                        </label>
                        <div className="relative">
                          <span className="absolute left-4 top-1/2 -translate-y-1/2 text-[14px] text-paper/25 pointer-events-none">@</span>
                          <input
                            type="text"
                            name="username"
                            value={formData.username}
                            onChange={handleUsernameChange}
                            placeholder="yourname"
                            className="w-full pl-8 pr-4 py-3.5 bg-white/5 border border-white/10 rounded-xl text-[14px] text-paper placeholder:text-paper/25 focus:outline-none focus:border-gold transition-colors"
                          />
                        </div>
                        {usernameStatus === 'checking' && (
                          <p className="text-[11px] text-paper/30 mt-1.5">Checking availability...</p>
                        )}
                        {usernameStatus === 'available' && (
                          <p className="text-[11px] text-gold mt-1.5">Username available</p>
                        )}
                        {usernameStatus === 'taken' && (
                          <p className="text-[11px] text-danger mt-1.5">Username already taken</p>
                        )}
                        {usernameStatus === 'invalid' && (
                          <p className="text-[11px] text-danger mt-1.5">3–20 characters; lowercase letters, numbers and underscores only.</p>
                        )}
                        {usernameStatus === 'error' && (
                          <p className="text-[11px] text-danger mt-1.5">We couldn't check availability. Please try again.</p>
                        )}
                      </div>
                      {/* Bio */}
                      <div>
                        <label className="block text-[12px] font-semibold text-paper/40 uppercase tracking-wider mb-2">
                          Bio <span className="text-paper/25 normal-case font-normal">(optional)</span>
                        </label>
                        <textarea
                          value={formData.bio}
                          onChange={e => setFormData(prev => ({ ...prev, bio: e.target.value.slice(0, 200) }))}
                          placeholder="Tell people a bit about yourself..."
                          rows={3}
                          className="w-full px-4 py-3.5 bg-white/5 border border-white/10 rounded-xl text-[14px] text-paper placeholder:text-paper/25 focus:outline-none focus:border-gold transition-colors resize-none"
                        />
                        <div className="flex justify-end mt-1">
                          <span className="text-[11px] text-paper/25">{formData.bio.length}/200</span>
                        </div>
                      </div>
                      {/* Email — read only */}
                      <div>
                        <label className="block text-[12px] font-semibold text-paper/40 uppercase tracking-wider mb-2">
                          Email Address
                        </label>
                        <div className="relative">
                          <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-paper/15 pointer-events-none" />
                          <input
                            type="email"
                            value={user?.email || ''}
                            disabled
                            className="w-full pl-11 pr-4 py-3.5 bg-white/3 border border-white/6 rounded-xl text-[14px] text-paper/25 cursor-not-allowed"
                          />
                        </div>
                        <p className="text-[11px] text-paper/20 mt-1.5">Email address cannot be changed</p>
                      </div>

                      {/* Role — read only */}
                      <div>
                        <label className="block text-[12px] font-semibold text-paper/40 uppercase tracking-wider mb-2">
                          Account Role
                        </label>
                        <div className="flex items-center gap-3 px-4 py-3.5 bg-white/3 border border-white/6 rounded-xl">
                          <span className="text-[14px] text-paper/25 capitalize">{profile?.role}</span>
                          <span className="text-[11px] text-paper/15">· Cannot be changed</span>
                        </div>
                      </div>

                      <div className="pt-2">
                        <button
                          type="submit"
                          disabled={loading || !isDirty}
                          className="flex items-center gap-2 bg-gold text-ink px-8 py-3.5 rounded-xl font-bold text-[14px] hover:bg-gold-dark transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          {loading
                            ? <Loader2 className="w-4 h-4 animate-spin" />
                            : <CheckCircle className="w-4 h-4" />
                          }
                          Save Changes
                        </button>
                      </div>
                    </form>
                  </motion.div>
                )}

                {activeTab === 'notifications' && (
                  <motion.div key="notifications" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -8 }} transition={{ duration: 0.2 }}>
                    <h2 className="text-[16px] font-bold text-paper mb-2">Notification Preferences</h2>
                    <p className="text-[12px] text-paper/45 mb-6">Choose how Handova keeps you informed. In-app alerts always remain active; critical transaction alerts are always sent by email and push.</p>
                    <div className="space-y-3">
                      <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-white/8 bg-white/[0.025]">
                        <div><p className="text-[13px] font-semibold text-paper">Email notifications</p><p className="text-[11px] text-paper/40 mt-1">Receive eligible updates and account activity by email.</p></div>
                        <button type="button" role="switch" aria-checked={notifyEmail} onClick={() => setNotifyEmail(value => !value)} className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${notifyEmail ? "bg-gold" : "bg-white/15"}`}><span className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-transform ${notifyEmail ? "translate-x-6" : "translate-x-1"}`} /></button>
                      </div>
                      <div className="flex items-center justify-between gap-4 p-4 rounded-xl border border-white/8 bg-white/[0.025]">
                        <div><p className="text-[13px] font-semibold text-paper">Browser push notifications</p><p className="text-[11px] text-paper/40 mt-1">Receive alerts when Handova is not open. Browser permission may also be required.</p></div>
                        <button type="button" role="switch" aria-checked={notifyPush} onClick={() => setNotifyPush(value => !value)} className={`relative w-11 h-6 rounded-full transition-colors flex-shrink-0 ${notifyPush ? "bg-gold" : "bg-white/15"}`}><span className={`absolute top-1 w-4 h-4 rounded-full bg-white transition-transform ${notifyPush ? "translate-x-6" : "translate-x-1"}`} /></button>
                      </div>
                    </div>
                    {notificationFeedback && <p className="text-[12px] text-gold mt-4">{notificationFeedback}</p>}
                    <div className="mt-6 flex justify-end"><button type="button" onClick={saveNotificationPreferences} disabled={notificationSaving || pushLoading} className="px-5 py-3 rounded-xl bg-gold text-ink text-[13px] font-bold hover:bg-gold-dark transition-colors disabled:opacity-50">{notificationSaving ? 'Saving...' : 'Save Preferences'}</button></div>
                  </motion.div>
                )}

                {activeTab === 'security' && (
                  <motion.div
                    key="security"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2 }}
                  >
                    <ChangePasswordSection />
                  </motion.div>
                )}
                {activeTab === 'payments' && (
                  <motion.div
                    key="payments"
                    initial={{ opacity: 0, y: 8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2 }}
                  >
                    <><PayoutSettings />{profile?.role === 'company' && <CompanyInspectionFee />}</>
                  </motion.div>
                )}

              </AnimatePresence>
            </div>

            {/* Danger zone */}
            <div className="mt-4 bg-slate/20 border border-white/6 rounded-2xl p-5">
              <h3 className="text-[13px] font-bold text-paper/40 uppercase tracking-wider mb-4">Account</h3>
              <div className="space-y-3">
                <button
                  onClick={handleSignOut}
                  className="w-full flex items-center justify-between px-4 py-3 bg-danger/5 border border-danger/10 rounded-xl hover:bg-danger/8 transition-colors group"
                >
                  <div className="flex items-center gap-3">
                    <LogOut className="w-4 h-4 text-danger" />
                    <span className="text-[13px] font-semibold text-danger">Sign Out</span>
                  </div>
                  <ChevronRight className="w-4 h-4 text-danger/30 group-hover:text-danger/60 transition-colors" />
                </button>
                <div className="px-4 py-3 bg-white/2 border border-white/4 rounded-xl">
                  <p className="text-[11px] text-paper/20 leading-relaxed">
                    Account deactivation is not supported. Your transaction history is permanently maintained for legal compliance under Nigerian law.
                  </p>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
