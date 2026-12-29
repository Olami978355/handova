import React, { useState } from 'react';
import { CreditCard, Loader2, AlertCircle } from 'lucide-react';
import { supabase } from '../../lib/supabase';

interface PaystackButtonProps {
  amount: number;
  email: string;
  reference: string;
  metadata?: Record<string, any>;
  onSuccess: (reference: string) => void | Promise<void>;
  onClose: () => void;
  label: string;
  disabled?: boolean;
  className?: string;
}

export const PaystackButton: React.FC<PaystackButtonProps> = ({
  amount,
  email,
  reference,
  metadata,
  onSuccess,
  onClose,
  label,
  disabled = false,
  className = '',
}) => {
  const [isProcessing, setIsProcessing] = useState(false);
  const [configError, setConfigError] = useState<string | null>(null);

  const handlePayment = async () => {
    if (disabled || isProcessing) return;

    const dealId = metadata?.deal_id;

    if (!dealId || typeof dealId !== 'string') {
      setConfigError('Unable to identify this deal. Please refresh and try again.');
      return;
    }

    setConfigError(null);
    setIsProcessing(true);

    try {
      const { data, error } = await supabase.functions.invoke(
        'initialize-deal-payment',
        { body: { deal_id: dealId } }
      );

      if (error) throw error;

      if (!data?.access_code || !data?.reference) {
        throw new Error('Payment initialization returned an invalid response.');
      }

      if (!data.authorization_url) {
        throw new Error('Paystack did not return a checkout URL.');
      }

      // Payment confirmation remains webhook-authoritative.
      window.location.assign(data.authorization_url);
    } catch (err: any) {
      console.error('Deal payment initialization failed:', err);
      setConfigError(
        err?.message || 'Unable to initialize payment. Please try again.'
      );
      setIsProcessing(false);
      onClose();
    }
  };

  const formattedAmount = new Intl.NumberFormat('en-NG', {
    style: 'currency',
    currency: 'NGN',
    minimumFractionDigits: 0,
  }).format(amount);

  return (
    <div
      className={className}
      style={{ fontFamily: "'Plus Jakarta Sans', sans-serif" }}
    >
      {configError && (
        <div className="flex items-start gap-2 mb-2 p-2.5 bg-danger/8 border border-danger/20 rounded-lg">
          <AlertCircle className="w-3.5 h-3.5 text-danger flex-shrink-0 mt-0.5" />
          <span className="text-[11px] text-danger">{configError}</span>
        </div>
      )}

      <button
        onClick={handlePayment}
        disabled={disabled || isProcessing}
        className="w-full flex items-center justify-center gap-2 bg-gold text-ink py-3.5 rounded-xl font-bold text-[14px] hover:bg-gold-dark transition-all disabled:opacity-40 disabled:cursor-not-allowed active:scale-[0.98]"
      >
        {isProcessing ? (
          <>
            <Loader2 className="w-4 h-4 flex-shrink-0 animate-spin" />
            <span>Processing...</span>
          </>
        ) : (
          <>
            <CreditCard className="w-4 h-4 flex-shrink-0" />
            <span>
              {label}{' '}
              <span className="tabular-nums">{formattedAmount}</span>
            </span>
          </>
        )}
      </button>
    </div>
  );
};
