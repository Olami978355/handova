import React, { useState } from 'react';
import { Loader2, CreditCard } from 'lucide-react';
import { supabase } from '../../lib/supabase';
import { useToast } from '../../hooks/useToast';

interface InstallmentPayButtonProps {
  installmentId: string;
  amount: number;
  disabled?: boolean;
  className?: string;
}

export function InstallmentPayButton({
  installmentId,
  amount,
  disabled = false,
  className = '',
}: InstallmentPayButtonProps) {
  const [processing, setProcessing] = useState(false);
  const [paymentAmount, setPaymentAmount] = useState(String(amount));
  const { showToast } = useToast();

  const numericAmount = Number(paymentAmount);
  const validAmount =
    Number.isFinite(numericAmount) &&
    numericAmount > 0 &&
    numericAmount <= amount &&
    Math.round(numericAmount * 100) > 0;

  const handlePayment = async () => {
    if (processing || disabled || !installmentId) return;

    if (!validAmount) {
      showToast('Enter an amount greater than zero and no more than the outstanding balance.', true);
      return;
    }

    setProcessing(true);

    try {
      const { data, error } = await supabase.functions.invoke(
        'initialize-installment-payment',
        {
          body: {
            installment_id: installmentId,
            amount: Math.round(numericAmount * 100) / 100,
          },
        },
      );

      if (error) {
        throw new Error(
          data?.error || error.message || 'Unable to initialize installment payment.',
        );
      }

      if (!data?.authorization_url || !data?.reference) {
        throw new Error(
          data?.error || 'Payment checkout could not be confirmed. Contact support before retrying.',
        );
      }

      window.location.assign(data.authorization_url);
    } catch (error) {
      console.error('Installment checkout error:', error);

      showToast(
        error instanceof Error
          ? error.message
          : 'Installment payment could not be initialized.',
        true,
      );

      setProcessing(false);
    }
  };

  return (
    <div className={`space-y-3 ${className}`}>
      <div>
        <label
          htmlFor={`installment-payment-${installmentId}`}
          className="block text-xs font-semibold text-gray-500 mb-2"
        >
          Amount to pay (₦)
        </label>

        <input
          id={`installment-payment-${installmentId}`}
          type="number"
          inputMode="decimal"
          min="0.01"
          max={amount}
          step="0.01"
          value={paymentAmount}
          onChange={(event) => setPaymentAmount(event.target.value)}
          disabled={disabled || processing}
          className="w-full rounded-xl border border-gray-700 bg-[#0B0D10] px-4 py-3 text-sm text-white outline-none focus:border-[#D4AF37] disabled:opacity-50"
        />

        <p className="mt-1 text-xs text-gray-500">
          Outstanding: ₦{amount.toLocaleString('en-NG')}
        </p>
      </div>

      <button
        type="button"
        onClick={handlePayment}
        disabled={disabled || processing || !installmentId || !validAmount}
        className="flex w-full items-center justify-center gap-2 rounded-xl bg-gold px-5 py-3 text-[13px] font-bold text-paper transition-colors hover:bg-gold-dark disabled:cursor-not-allowed disabled:opacity-50"
      >
        {processing ? (
          <>
            <Loader2 className="h-4 w-4 animate-spin" />
            Initializing payment...
          </>
        ) : (
          <>
            <CreditCard className="h-4 w-4" />
            Pay ₦{validAmount ? numericAmount.toLocaleString('en-NG') : '—'}
          </>
        )}
      </button>
    </div>
  );
}
