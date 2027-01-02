// Closes an unpaid checkout after Paystack confirms it was not paid.
export async function closeUnpaidCheckout(
  supabase: any,
  payment: { id: string; provider_reference: string; metadata: any },
  secretKey: string,
): Promise<string | null> {
  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(payment.provider_reference)}`,
    { headers: { Authorization: `Bearer ${secretKey}` } },
  );
  const result = await response.json().catch(() => null);
  const state = result?.data?.status;
  const missing = result?.status === false && /not found/i.test(String(result?.message ?? ''));
  if (state === 'success') return 'Your last payment is being confirmed. Refresh in a minute.';
  if (!missing && !['abandoned', 'failed'].includes(state)) {
    return 'Your last payment is still processing. Try again shortly.';
  }
  const { error } = await supabase.from('company_subscription_payments')
    .update({
      status: 'failed',
      failure_reason: 'Replaced by a new checkout',
      metadata: { ...(payment.metadata ?? {}), replaced: true },
    })
    .eq('id', payment.id)
    .eq('status', 'pending');
  if (error) throw error;
  return null;
}
