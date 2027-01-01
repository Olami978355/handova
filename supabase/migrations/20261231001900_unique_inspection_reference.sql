create unique index if not exists inspection_bookings_paystack_reference_key
  on public.inspection_bookings (paystack_reference)
  where paystack_reference <> '';
