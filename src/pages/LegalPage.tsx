import React, { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import { Shield, FileText, RefreshCw, Lock } from 'lucide-react';

const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };

const sections = [
  {
    id: 'terms',
    icon: FileText,
    title: 'Terms of Service',
    lastUpdated: 'January 1, 2025',
    content: [
      {
        heading: '1. Acceptance of Terms',
        body: `By accessing or using Handova ("the Platform"), you agree to be bound by these Terms of Service. If you do not agree to these terms, please do not use our services. These terms apply to all users including tenants, landlords, agents, and visitors.`
      },
      {
        heading: '2. Description of Service',
        body: `Handova is an online real estate marketplace that connects tenants with landlords and agents. We provide property discovery, communication, identity review, agreement and supported payment-processing tools. Handova does not act as an escrow agent or hold property transaction funds pending move-in. We are not a real estate agency and do not own any of the listed properties.`
      },
      {
        heading: '3. User Accounts',
        body: `You must provide accurate and complete information when creating an account. You are responsible for maintaining the confidentiality of your account credentials. You must be at least 18 years old to use this platform. Handova reserves the right to suspend or terminate accounts that violate these terms.`
      },
      {
        heading: '4. Landlord and Agent Obligations',
        body: `Landlords and agents must provide accurate property information including location, size, amenities, and price. All images and videos must be genuine representations of the property. NIN verification is required before listings go live. Misrepresentation of property details is grounds for immediate account termination and legal action.`
      },
      {
        heading: '5. Tenant Obligations',
        body: `Tenants must use the platform in good faith. Inspection bookings must be honored or cancelled in accordance with the applicable booking terms. Users should review transaction details and use the supported Handova payment flow where available. False dispute claims or misuse of the platform may result in account suspension.`
      },
      {
        heading: '6. Platform Fees',
        body: `For qualifying transactions involving independent-agent listings, Handova charges a 2% platform fee, paid by the tenant in addition to the agreed property amount. Listings belonging to companies are exempt from this transaction fee. Agent commissions are separate arrangements agreed between the agent and property owner; Handova does not set or collect those commissions. Inspection fees are non-refundable once payment is completed. Tenants should confirm property details, inspection requirements, date, time and availability with the agent or landlord before paying.`
      },
      {
        heading: '7. Prohibited Activities',
        body: `Users must not: post false or misleading property listings, engage in fraudulent transactions, harass or threaten other users, attempt to hack or disrupt the platform, use the platform for money laundering or any illegal activity, or create multiple accounts to circumvent suspensions.`
      },
      {
        heading: '8. Off-Platform Transactions',
        body: `Payments arranged outside Handova cannot be verified or reconciled by the platform and are not covered by Handova's supported payment-processing or transaction-record services. Handova cannot guarantee recovery or refunds for payments made outside its supported payment flows. If someone asks you to move a transaction outside the platform, use the Report option in your conversation to flag it to our team. Any action taken will depend on the circumstances and applicable platform rules.`
      },
      {
        heading: '9. Limitation of Liability',
        body: `Handova is a marketplace platform and does not own or manage listed properties. Users remain responsible for their property arrangements and for reviewing agreements before signing. Handova may assist with platform records, reports and supported payment-processing enquiries, but does not guarantee the outcome of disputes between users or the condition of any property. Nothing in these Terms excludes liability that cannot lawfully be excluded.`
      },
      {
        heading: '10. Governing Law',
        body: `These terms are governed by the laws of the Federal Republic of Nigeria. Any disputes shall be resolved in the courts of Lagos State, Nigeria. By using this platform you consent to the jurisdiction of Nigerian courts.`
      },
      {
        heading: '11. Changes to Terms',
        body: `Handova reserves the right to modify these terms at any time. Users will be notified of significant changes via email. Continued use of the platform after changes constitutes acceptance of the new terms.`
      },
    ]
  },
  {
    id: 'privacy',
    icon: Lock,
    title: 'Privacy Policy',
    lastUpdated: 'January 1, 2025',
    content: [
      {
        heading: '1. Information We Collect',
        body: `We collect information you provide directly including: full name, email address, phone number, National Identification Number (NIN) for verification, bank account details for payouts, property information for landlords and agents, and profile photos. We also collect usage data including IP addresses, browser type, pages visited, and transaction history.`
      },
      {
        heading: '2. How We Use Your Information',
        body: `We use your information to: verify your identity and prevent fraud, process transactions and disbursements, send notifications about bookings and deals, improve our platform and user experience, comply with Nigerian law including the Data Protection Act 2023 (NDPA), and communicate important updates about your account.`
      },
      {
        heading: '3. NIN Data Handling',
        body: `Your National Identification Number is collected solely for identity verification purposes. NIN data is encrypted at rest and in transit. We do not share NIN data with third parties except where required by Nigerian law. NIN data is retained for the duration of your account and deleted within 90 days of account closure.`
      },
      {
        heading: '4. Data Sharing',
        body: `We do not sell your personal data. We may share data with: payment processors (Paystack) for transaction processing, identity verification services for NIN checks, law enforcement when required by Nigerian law, and service providers who assist in platform operations under strict confidentiality agreements.`
      },
      {
        heading: '5. Data Security',
        body: `We implement industry-standard security measures including SSL encryption, secure database storage via Supabase, row-level security policies, and regular security audits. Despite these measures, no system is 100% secure and we cannot guarantee absolute security.`
      },
      {
        heading: '6. Your Rights Under NDPA 2023',
        body: `Under the Nigeria Data Protection Act 2023, you have the right to: access your personal data, correct inaccurate data, request deletion of your data, object to processing of your data, and lodge complaints with the Nigeria Data Protection Commission (NDPC). To exercise these rights, contact us at joinrenteasy@gmail.com.`
      },
      {
        heading: '7. Cookies',
        body: `We use essential cookies to maintain your session and preferences. We do not use advertising or tracking cookies. You can disable cookies in your browser settings but this may affect platform functionality.`
      },
      {
        heading: '8. Data Retention',
        body: `We retain your data for as long as your account is active. Transaction records are kept for 7 years as required by Nigerian financial regulations. After account deletion, personal data is removed within 90 days except where retention is legally required.`
      },
    ]
  },
  {
    id: 'refund',
    icon: RefreshCw,
    title: 'Refund Policy',
    lastUpdated: 'January 1, 2025',
    content: [
      {
        heading: '1. Inspection Fee Policy',
        body: `Inspection fees are non-refundable once payment is completed. Before paying, tenants should confirm the property details, inspection requirements, date, time and availability directly with the agent or landlord.`
      },
      {
        heading: 'Before Payment',
        body: `You may choose not to proceed with an inspection before making payment. Confirm all arrangements with the agent or landlord before paying.`
      },
      {
        heading: 'After Payment',
        body: `Once payment is completed, the inspection fee is non-refundable, including in cases of cancellation, missed appointments, the agent or landlord failing to attend, or changes in property availability.`
      },
      {
        heading: 'Reporting a Concern',
        body: `You may report misleading listings or concerns about an agent or landlord to Handova for review. Reporting a concern does not create an entitlement to an inspection fee refund.`
      },
      {
        heading: '2. Property Transaction Payment Refunds',
        body: `Handova does not hold property transaction funds in escrow. Refund requests for payments made through supported payment flows are reviewed against the transaction record and the circumstances of the request. For a voluntary tenant cancellation, the cancellation deduction is 5% of the agreed contract amount, capped at the amount actually paid. No 5% deduction applies where cancellation is caused by the landlord, agent, Handova, an invalid listing or a failed handover. Eligible refunds for those causes are for the full amount paid. A report or dispute does not by itself guarantee a refund.`
      },
      {
        heading: '3. Refund Processing Time',
        body: `Once a refund is approved and submitted through the applicable payment process, it remains pending until the payment provider confirms processing. The time taken for the funds to appear depends on the payment provider and the receiving bank. Handova cannot guarantee a fixed settlement time for every payment method. Users should retain their payment reference and contact support if a submitted refund has not appeared within the timeframe provided by the payment provider.`
      },
      {
        heading: '4. How to Request a Refund',
        body: `To request a refund, contact us at joinrenteasy@gmail.com with your booking or deal reference number, the reason for your refund request, and any supporting evidence. Our team will review your request within 48 hours.`
      },
      {
        heading: '5. Platform Fee',
        body: `The 2% Handova platform fee applies to qualifying transactions involving independent-agent listings and is paid by the tenant in addition to the agreed property amount. Company listings are exempt from this transaction fee. Refund treatment is determined by the applicable transaction terms and refund circumstances; Handova does not provide an escrow service.`
      },
    ]
  },
  {
    id: 'escrow',
    icon: Shield,
    title: 'Direct Payment Terms',
    lastUpdated: 'January 1, 2025',
    content: [
      {
        heading: '1. Scope of Payment Services',
        body: `Handova provides supported payment-processing and transaction-record services for eligible property transactions. Handova is not an escrow agent and does not hold property transaction funds until a tenant confirms move-in.`
      },
      {
        heading: '2. How Supported Payments Work',
        body: `Where a property transaction is eligible for in-platform payment, the parties review and agree the transaction terms and complete the required agreement steps before payment. The payer is shown the applicable amount and platform fee before proceeding. Payments are processed through the supported payment provider, with settlement handled according to the applicable payment arrangement. Handova does not hold the property payment pending move-in confirmation.`
      },
      {
        heading: '3. Parties to a Property Transaction',
        body: `The tenant or buyer is responsible for making the agreed payment. The landlord, seller or other designated recipient is responsible for the property-side obligations and receipt of settlement. Handova provides the platform and supported payment-processing interface but does not act as a neutral holder of transaction funds.`
      },
      {
        heading: '4. Payment Settlement',
        body: `Payment settlement is handled through the applicable payment-provider arrangement and is not conditional on a move-in confirmation being submitted to Handova. Settlement timing and status may depend on payment-provider processing, recipient details and banking systems. Users should rely on the transaction status and payment records shown through the supported flow.`
      },
      {
        heading: '5. Transaction Concerns and Disputes',
        body: `Users may report transaction concerns and provide relevant records or supporting evidence through the platform or to Handova support. Handova may review platform activity and assist with enquiries within the scope of its services. Handova does not guarantee a particular dispute outcome and cannot reverse a completed recipient settlement merely by changing a platform transaction status. Payment-provider dispute and chargeback processes may also apply.`
      },
      {
        heading: '6. Handova Platform Fee',
        body: `A 2% Handova platform fee applies to qualifying property transactions involving independent-agent listings. The tenant pays this fee in addition to the agreed property amount. Company listings are exempt from this transaction fee. Agent commissions are separate arrangements between the agent and property owner and are not set or collected by Handova.`
      },
      {
        heading: '7. Unsupported Payment Arrangements',
        body: `Only payment types and transaction flows made available through Handova's supported payment interface should be treated as in-platform payments. Payments arranged independently between users, including cash or direct bank transfers outside a supported flow, cannot be verified or reconciled by Handova. Users should review the displayed payment instructions and report suspicious requests.`
      },
      {
        heading: '8. Responsibilities and Liability',
        body: `Handova provides marketplace and supported payment-processing tools. Handova does not act as an escrow agent, guarantee the conduct of landlords, sellers, agents or tenants, or guarantee the physical condition or legal status of a property. Users are responsible for their own due diligence and agreements. Nothing in these Terms excludes liability that cannot lawfully be excluded.`
      },
      {
        heading: '9. Payment Provider',
        body: `Payments made through supported Handova payment flows are processed by the payment provider identified in the applicable checkout experience. Payment processing, settlement, refunds and payment disputes are subject to the provider's applicable terms and processes. Handova does not represent that it holds or safeguards property transaction funds as an escrow provider.`
      },
    ]
  },
];

export default function LegalPage() {
  const location = useLocation();
  const [activeSection, setActiveSection] = useState('terms');

  useEffect(() => {
    const hash = location.hash.replace('#', '');
    if (hash && sections.find(s => s.id === hash)) {
      setActiveSection(hash);
      setTimeout(() => {
        document.getElementById(hash)?.scrollIntoView({ behavior: 'smooth' });
      }, 100);
    }
  }, [location.hash]);

  const active = sections.find(s => s.id === activeSection) || sections[0];

  return (
    <div className="min-h-screen bg-ink pt-24 pb-20" style={font}>
      <div className="max-w-6xl mx-auto px-5">

        {/* Header */}
        <div className="mb-10">
          <div className="text-[11px] font-bold text-gold uppercase tracking-widest mb-3">Legal</div>
          <h1 className="text-[32px] font-black text-paper mb-3">Legal Documents</h1>
          <p className="text-[14px] text-paper/45 max-w-xl">
            Please read these documents carefully. By using Handova you agree to all terms outlined below.
          </p>
        </div>

        <div className="flex gap-8 flex-col lg:flex-row">

          {/* Sidebar */}
          <div className="lg:w-64 flex-shrink-0">
            <div className="bg-ink border border-white/6 rounded-2xl p-4 lg:sticky lg:top-24">
              <p className="text-[10px] font-bold text-paper/30 uppercase tracking-widest mb-3 px-2">Documents</p>
              <div className="space-y-1">
                {sections.map(section => {
                  const Icon = section.icon;
                  return (
                    <button
                      key={section.id}
                      onClick={() => {
                        setActiveSection(section.id);
                        window.history.pushState(null, '', `#${section.id}`);
                        window.scrollTo({ top: 0, behavior: 'smooth' });
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-[13px] font-semibold transition-all text-left ${
                        activeSection === section.id
                          ? 'bg-gold text-paper'
                          : 'text-paper/50 hover:bg-white/5 hover:text-paper'
                      }`}
                    >
                      <Icon className="w-4 h-4 flex-shrink-0" />
                      {section.title}
                    </button>
                  );
                })}
              </div>
            </div>
          </div>

          {/* Content */}
          <div className="flex-1 min-w-0">
            <div className="bg-ink border border-white/6 rounded-2xl p-6 lg:p-8">
              <div className="flex items-start gap-4 mb-8 pb-6 border-b border-white/5">
                <div className="w-12 h-12 bg-gold/15 rounded-xl flex items-center justify-center flex-shrink-0">
                  <active.icon className="w-6 h-6 text-gold" />
                </div>
                <div>
                  <h2 className="text-[22px] font-black text-paper">{active.title}</h2>
                  <p className="text-[12px] text-paper/30 mt-1">Last updated: {active.lastUpdated}</p>
                </div>
              </div>

              <div className="space-y-6">
                {active.content.map((item, i) => (
                  <div key={i}>
                    <h3 className="text-[14px] font-bold text-gold mb-2">{item.heading}</h3>
                    <p className="text-[13px] text-paper/55 leading-relaxed">{item.body}</p>
                  </div>
                ))}
              </div>

              <div className="mt-10 pt-6 border-t border-white/5">
                <p className="text-[12px] text-paper/25 leading-relaxed">
                  Questions about this document? Contact us at{' '}
                  <a href="mailto:joinrenteasy@gmail.com" className="text-gold/70 hover:text-gold transition-colors">
                    joinrenteasy@gmail.com
                  </a>
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}