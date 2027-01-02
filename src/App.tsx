import React from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { ConversationsProvider } from './context/ConversationsContext';
import { NotificationsProvider } from './context/NotificationsContext';
import { ErrorBoundary } from './components/ErrorBoundary';
import { HelmetProvider } from 'react-helmet-async';
import Layout from './components/Layout';
import Login from './pages/Login';
import SignupPage from './pages/auth/SignupPage';
import ConfirmEmail from './pages/auth/ConfirmEmail';
import ForgotPasswordPage from './pages/auth/ForgotPasswordPage';
import ResetPasswordPage from './pages/auth/ResetPasswordPage';
import OnboardingWizard from './pages/onboarding/OnboardingWizard';
import VerificationPage from './pages/verification/VerificationPage';
import LawyerVerificationPage from './pages/lawyer/LawyerVerificationPage';
import LawyerBookingsPage from './pages/lawyer/LawyerBookingsPage';
import Listings from './pages/Listings';
import PropertyDetail from './pages/PropertyDetail';
import HowItWorks from './pages/HowItWorks';
import Dashboard from './pages/Dashboard';
import CompanyDashboard from './pages/CompanyDashboard';
import BusinessTools from './pages/BusinessTools';
import TeamWorkspace from './pages/TeamWorkspace';
import CompanyVerification from './pages/CompanyVerification';
import Profile from './pages/Profile';
import MessagesPage from './pages/MessagesPage';
import { ListingPage } from './pages/ListingPage';
import EditListing from './pages/EditListing';
import NotificationsPage from './pages/NotificationsPage';
import PublicProfile from './pages/PublicProfile';
import { ListingSuccess } from './pages/ListingSuccess';
import MapSearch from './pages/MapSearch';
import Admin from './pages/Admin';
import DealDetail from './pages/DealDetail';
import LegalPage from './pages/LegalPage';
import FAQPage from './pages/FAQPage';
import AboutPage from './pages/AboutPage';
import ContactPage from './pages/ContactPage';
import LegalGuidePage from './pages/LegalGuidePage';
import AgentDirectory from './pages/AgentDirectory';
import LawyerDirectory from './pages/LawyerDirectory';
import LegalServiceRequestPage from './pages/legal/LegalServiceRequestPage';
import MyLegalRequestsPage from './pages/legal/MyLegalRequestsPage';
import LegalEngagementWorkspacePage from './pages/legal/LegalEngagementWorkspacePage';
import LegalRequestInboxPage from './pages/lawyer/LegalRequestInboxPage';
import SavedProperties from './pages/SavedProperties';
import SubscriptionPage from './pages/SubscriptionPage';
import MyDelegates from './pages/MyDelegates';

const SuspendedScreen = () => (
  <div
    className="min-h-screen bg-ink flex flex-col items-center justify-center p-5 text-center"
    style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
  >
    <div className="w-16 h-16 bg-danger/10 border border-danger/20 rounded-2xl flex items-center justify-center mb-6">
      <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="#E5484D" strokeWidth="2">
        <circle cx="12" cy="12" r="10" />
        <line x1="4.93" y1="4.93" x2="19.07" y2="19.07" />
      </svg>
    </div>
    <h1 className="text-[24px] font-black text-paper mb-3">Account Suspended</h1>
    <p className="text-[14px] text-paper/45 mb-8 max-w-sm leading-relaxed">
      Your account has been suspended for violating our terms of service.
      If you believe this is an error, please contact our support team.
    </p>
    
    <a
      className="bg-gold text-paper px-8 py-3 rounded-xl font-bold text-[14px] hover:bg-gold-dark transition-colors"
    >
      Contact Support
    </a>
  </div>
);

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user, profile, loading, sessionExpired } = useAuth();
  const location = useLocation();

  if (loading) return (
    <div
      className="h-screen flex items-center justify-center bg-ink"
      style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
    >
      <div className="w-6 h-6 border-2 border-gold border-t-transparent rounded-full animate-spin" />
    </div>
  );

  if (!user) return (
    <Navigate
      to="/login"
      state={{
        from: location,
        message: sessionExpired ? 'Your session has expired. Please sign in again.' : undefined,
      }}
      replace
    />
  );

  // ✅ Block suspended accounts from everything except contact page
  if (profile?.account_status === 'suspended') {
    return <SuspendedScreen />;
  }

  if (profile !== null && (!profile?.role || !profile?.full_name)) {
    if (location.pathname !== '/onboarding') {
      return <Navigate to="/onboarding" replace />;
    }
  } else if (profile?.role && location.pathname === '/onboarding') {
    return <Navigate to="/dashboard" replace />;
  }

  return <>{children}</>;
};

function AppInner() {
  return (
    <NotificationsProvider>
    <ConversationsProvider>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Layout />}>
            <Route index element={<Listings />} />
            <Route path="login" element={<Login />} />
            <Route path="signup" element={<SignupPage />} />
            <Route path="auth/confirm" element={<ConfirmEmail />} />
            <Route path="forgot-password" element={<ForgotPasswordPage />} />
            <Route path="reset-password" element={<ResetPasswordPage />} />
            <Route path="listings" element={<Listings />} />
            <Route path="how-it-works" element={<HowItWorks />} />
            <Route path="map" element={<MapSearch />} />
            <Route path="property/:id" element={<PropertyDetail />} />
            <Route path="u/:username" element={<PublicProfile />} />
            <Route path="directory" element={<AgentDirectory />} />
            <Route path="lawyers" element={<LawyerDirectory />} />
            <Route path="legal/request/:lawyerId" element={<ProtectedRoute><LegalServiceRequestPage /></ProtectedRoute>} />
            <Route path="legal/requests" element={<ProtectedRoute><MyLegalRequestsPage /></ProtectedRoute>} />
            <Route path="legal/engagement/:engagementId" element={<ProtectedRoute><LegalEngagementWorkspacePage /></ProtectedRoute>} />
            <Route path="saved" element={<ProtectedRoute><SavedProperties /></ProtectedRoute>} />
            <Route path="legal" element={<LegalPage />} />
            <Route path="faq" element={<FAQPage />} />
            <Route path="about" element={<AboutPage />} />
            <Route path="contact" element={<ContactPage />} />
            <Route path="legal-guide" element={<LegalGuidePage />} />

            {/* Protected Routes */}
            <Route path="onboarding" element={<ProtectedRoute><OnboardingWizard /></ProtectedRoute>} />
            <Route path="verification" element={<ProtectedRoute><VerificationPage /></ProtectedRoute>} />
            <Route path="lawyer/verification" element={<ProtectedRoute><LawyerVerificationPage /></ProtectedRoute>} />
            <Route path="lawyer/requests" element={<ProtectedRoute><LegalRequestInboxPage /></ProtectedRoute>} />
            <Route path="lawyer/bookings" element={<ProtectedRoute><LawyerBookingsPage /></ProtectedRoute>} />
            <Route path="subscription" element={<ProtectedRoute><SubscriptionPage /></ProtectedRoute>} />
            <Route path="dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
            <Route path="landlord/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
            <Route path="agent/dashboard" element={<ProtectedRoute><Dashboard /></ProtectedRoute>} />
            <Route path="company/dashboard" element={<ProtectedRoute><CompanyDashboard /></ProtectedRoute>} />
            <Route path="business" element={<ProtectedRoute><BusinessTools /></ProtectedRoute>} />
            <Route path="team" element={<ProtectedRoute><TeamWorkspace /></ProtectedRoute>} />
            <Route path="company/verification" element={<ProtectedRoute><CompanyVerification /></ProtectedRoute>} />
            <Route path="messages" element={<ProtectedRoute><MessagesPage /></ProtectedRoute>} />
            <Route path="profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
            <Route path="add-property" element={<ProtectedRoute><ListingPage /></ProtectedRoute>} />
            <Route path="edit-property/:id" element={<ProtectedRoute><EditListing /></ProtectedRoute>} />
            <Route path="notifications" element={<ProtectedRoute><NotificationsPage /></ProtectedRoute>} />
            <Route path="my-delegates" element={<ProtectedRoute><MyDelegates /></ProtectedRoute>} />
            <Route path="listing-success" element={<ProtectedRoute><ListingSuccess /></ProtectedRoute>} />
            <Route path="admin" element={<ProtectedRoute><Admin /></ProtectedRoute>} />
            <Route path="deals/:id" element={<ProtectedRoute><DealDetail /></ProtectedRoute>} />
          </Route>
        </Routes>
      </BrowserRouter>
    </ConversationsProvider>
    </NotificationsProvider>
  );
}

export default function App() {
  return (
    <HelmetProvider>
      <ErrorBoundary>
        <AuthProvider>
          <AppInner />
        </AuthProvider>
      </ErrorBoundary>
    </HelmetProvider>
  );
}