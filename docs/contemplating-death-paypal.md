# PayPal event checkout (draft / staging first)

Existing Stripe remains the default; this branch adds a separately configured PayPal hosted Checkout for the same C$50 full-price ticket. No live changes, keys or customer data in the repository. Stripe promotion codes are not accepted by this PayPal path; do not silently promise a discount. Existing paid/expired/refunded Stripe records remain intact. The emergency reusable PayPal Payment Link is not evidence of attendance or automated ticket delivery; reconcile manually if used and avoid duplicates.

## Configuration
Apply the additive migration `docs/migration-contemplating-death-paypal.sql` to an isolated staging DB, then production only after review. Use separate Mathabah PayPal sandbox and live Merchant REST apps and put the secrets directly into protected Vercel environment variables:
- CD_PAYMENT_PROVIDER=paypal
- CD_PAYPAL_MODE=sandbox (preview/local), live (production only)
- CD_PAYPAL_CLIENT_ID, CD_PAYPAL_CLIENT_SECRET, CD_PAYPAL_MERCHANT_ID, CD_PAYPAL_WEBHOOK_ID (matching account and mode)
- CD_SITE_URL = exact approved origin (isolated preview in sandbox, https://retreat.mathabahlc.com in live)
- Isolate CD_SUPABASE_URL/CD_SUPABASE_SERVICE_ROLE_KEY and email delivery for preview; do not run sandbox against production registration records.
- Register webhook: /api/contemplating-death/paypal-webhook (CHECKOUT.ORDER.APPROVED, PAYMENT.CAPTURE.COMPLETED, PAYMENT.CAPTURE.REFUNDED). Configure approved public sandbox webhook endpoint reachable by PayPal without bypassing protected preview; secure the handler using signature verification. Live credentials never in preview.
- Rollback: remove CD_PAYMENT_PROVIDER or set stripe, redeploy the verified prior or revised build; do not remove PayPal webhook or fields while pending PayPal orders exist.

## Required release verification
1. Build and typecheck exact branch. Test only isolated synthetic attendees and PayPal sandbox, sandbox business receiving CAD, no actual charge.
2. Full $50 CAD order, merchant ID, single purchase unit, matching ID, approved capture status COMPLETED, QR and email exactly once, staff check-in. At least one recovery test with buyer not returning (approved webhook capture; completed webhook fulfillment), duplicate webhook/return, and failure/retry.
3. Wrong state, other merchant / order / amount / currency, missing signature, pending, declined and canceled must never grant ticket. Full refund via sandbox should revoke paid status; partial refunds don't.
4. Regression: unchanged Stripe signup/promotion/paid/QR flow (sandbox only), existing records preserved, no financial changes. Review pre-existing rate limiter outage and capacity race; don't treat failure as a payment or ticket.
5. Verify that no sandbox payment can touch production DB or ticket delivery. Verify correct live Mathabah account, credentials and webhook setup before enabling PayPal. No live payment or production release until these gates pass. Preserve existing pending Stripe attempts for reconciliation; do not automatically email or delete.

## Controlled live owner test
At the founder's explicit direction, a production-only canary may be used before opening to everyone. Set CD_PAYPAL_CANARY_EMAIL to the verified tester email; all other email submissions receive maintenance notice before a row or order is created. No assistant may charge or refund; founder performs the real test personally. Verify payer checkout, confirmed database capture, QR and email, then full refund status; only then remove the canary gate and redeploy. No live sandbox or test card use. A real-money test may incur nonrefundable fees.
