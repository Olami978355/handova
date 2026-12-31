import React, { useState } from 'react';
import { X, Scale, CheckCircle2 } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useAuth } from '../../context/AuthContext';
import { formatNaira } from '../../utils/format';

const font = { fontFamily: "'Plus Jakarta Sans', sans-serif" };
const PLATFORM_FEE = 500;

interface LawyerConsultationModalProps {
  lawyerId: string;
  lawyerName: string;
  lawyerFee: number;
  onClose: () => void;
}

export const LawyerConsultationModal: React.FC<LawyerConsultationModalProps> = ({ lawyerId, lawyerName, lawyerFee, onClose }) => {
  const { user } = useAuth();
  const [booking, setBooking] = useState(false);
  const [booked, setBooked] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const total = PLATFORM_FEE + lawyerFee;

  const handlePaymentStart = async () => {
    if (!user || booking) return;

    setBooking(true);
    setError(null);

    try {
      const { data, error: invokeError } = await supabase.functions.invoke(
        'initialize-lawyer-review-payment',
        {
          body: {
            lawyer_id: lawyerId,
            booking_type: 'consultation',
            deal_id: null,
          },
        },
      );

      if (invokeError) throw invokeError;
      if (!data?.authorization_url || typeof data.authorization_url !== 'string') {
        throw new Error(data?.error || 'Could not initialize consultation payment.');
      }

      window.location.assign(data.authorization_url);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Could not start payment.');
      setBooking(false);
    }
  };

    return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[100] flex items-center justify-center p-5" onClick={onClose}>
      <div
        className="bg-slate/20 border border-white/8 rounded-2xl p-6 max-w-md w-full"
        style={font}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-5">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 bg-gold/12 rounded-xl flex items-center justify-center">
              <Scale className="w-5 h-5 text-gold" />
            </div>
            <h3 className="text-[16px] font-bold text-paper">Book a Consultation</h3>
          </div>
          <button onClick={onClose} className="w-8 h-8 bg-white/5 rounded-xl flex items-center justify-center text-paper/40 hover:text-paper transition-colors">
            <X className="w-4 h-4" />
          </button>
        </div>

        {booked ? (
          <div className="text-center py-6">
            <CheckCircle2 className="w-12 h-12 text-gold mx-auto mb-4" />
            <h4 className="text-[15px] font-bold text-paper mb-2">Consultation Requested</h4>
            <p className="text-[12px] text-paper/45 leading-relaxed mb-6">
              {lawyerName} has been notified. If they don't respond within 48 hours, Handova will request a refund of the lawyer's fee. You'll be notified when Paystack confirms the refund.
            </p>
            <button
              onClick={onClose}
              className="w-full bg-gold text-ink py-3 rounded-xl font-bold text-[13px] hover:bg-gold-dark transition-colors"
            >
              Done
            </button>
          </div>
        ) : (
          <>
            <p className="text-[12px] text-paper/45 leading-relaxed mb-4">
              Book {lawyerName} for general advice, no specific deal required. They'll follow up through your notifications.
            </p>

            {error && (
              <div className="mb-4 p-3 bg-danger/8 border border-danger/20 rounded-xl">
                <p className="text-[11px] text-danger">{error}</p>
              </div>
            )}

            <div className="bg-white/5 border border-white/8 rounded-xl p-4 mb-5 space-y-1.5">
              <div className="flex justify-between text-[12px]">
                <span className="text-paper/45">Platform fee</span>
                <span className="text-paper/70 tabular-nums">{formatNaira(PLATFORM_FEE)}</span>
              </div>
              <div className="flex justify-between text-[12px]">
                <span className="text-paper/45">{lawyerName}'s fee</span>
                <span className="text-paper/70 tabular-nums">{formatNaira(lawyerFee)}</span>
              </div>
              <div className="flex justify-between text-[13px] font-bold pt-1.5 border-t border-white/8">
                <span className="text-paper">Total</span>
                <span className="text-gold tabular-nums">{formatNaira(total)}</span>
              </div>
            </div>

            {user && (
              <button
                type="button"
                onClick={handlePaymentStart}
                disabled={booking}
                className="w-full rounded-xl bg-gold px-5 py-3.5 text-sm font-bold text-black transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {booking ? 'Connecting to Paystack…' : 'Pay and Book Consultation'}
              </button>
            )}
          </>
        )}
      </div>
    </div>
  );
};
