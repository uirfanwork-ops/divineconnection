-- Additive migration. Apply to an isolated staging DB first. Existing Stripe rows stay Stripe.
BEGIN;
ALTER TABLE public.cd_seminar_registrations
  ADD COLUMN IF NOT EXISTS payment_provider text NOT NULL DEFAULT 'stripe'
    CHECK (payment_provider IN ('stripe', 'paypal')),
  ADD COLUMN IF NOT EXISTS paypal_order_id text,
  ADD COLUMN IF NOT EXISTS paypal_capture_id text,
  ADD COLUMN IF NOT EXISTS paypal_return_hash text;
CREATE UNIQUE INDEX IF NOT EXISTS cd_seminar_paypal_order_unique
  ON public.cd_seminar_registrations (paypal_order_id) WHERE paypal_order_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS cd_seminar_paypal_capture_unique
  ON public.cd_seminar_registrations (paypal_capture_id) WHERE paypal_capture_id IS NOT NULL;
COMMIT;
