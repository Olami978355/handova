const PAYSTACK_PUBLIC_KEY = import.meta.env.VITE_PAYSTACK_PUBLIC_KEY;

export const generateReference = () => {
  return `REASY_${Date.now()}_${Math.random().toString(36).substr(2, 9).toUpperCase()}`;
};

export const formatAmountToKobo = (naira: number): number => {
  return Math.round(naira * 100);
};

export const paystackConfig = (email: string, amount: number, onSuccess: (ref: any) => void, onClose: () => void) => ({
  reference: generateReference(),
  email,
  amount: formatAmountToKobo(amount),
  publicKey: PAYSTACK_PUBLIC_KEY,
  onSuccess,
  onClose,
});
