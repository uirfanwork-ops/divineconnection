import crypto from "crypto";
import { cdEvent } from "../../../content/contemplating-death";
import { CD_PATH, getCdBaseUrl } from "./config";
import { CD_TABLE, cdDb, type CdRegistration } from "./db";
import { sendTicketEmail, type FulfillResult } from "./tickets";

type PayPalMode = "sandbox" | "live";
type Amount = { currency_code?: string; value?: string };
type Capture = { id?: string; status?: string; amount?: Amount };
type Unit = {
  reference_id?: string;
  custom_id?: string;
  invoice_id?: string;
  amount?: Amount;
  payee?: { merchant_id?: string };
  payments?: { captures?: Capture[] };
};
type Order = {
  id?: string;
  status?: string;
  purchase_units?: Unit[];
  links?: Array<{ rel?: string; href?: string }>;
};
export type PayPalEvent = {
  event_type?: string;
  resource?: {
    id?: string;
    supplementary_data?: { related_ids?: { order_id?: string; capture_id?: string } };
    links?: Array<{ rel?: string; href?: string }>;
  };
};

const ORDER_ID = /^[A-Za-z0-9_-]{8,64}$/;
const STATE = /^[a-f0-9]{64}$/;
export function isPayPalOrderId(id: string): boolean { return ORDER_ID.test(id); }
export function paypalReturnState() {
  const state = crypto.randomBytes(32).toString("hex");
  return { state, hash: stateHash(state) };
}
function stateHash(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}
function config() {
  const mode = process.env.CD_PAYPAL_MODE as PayPalMode | undefined;
  const clientId = process.env.CD_PAYPAL_CLIENT_ID;
  const secret = process.env.CD_PAYPAL_CLIENT_SECRET;
  const webhookId = process.env.CD_PAYPAL_WEBHOOK_ID;
  const merchantId = process.env.CD_PAYPAL_MERCHANT_ID;
  if ((mode !== "sandbox" && mode !== "live") || !clientId || !secret || !webhookId || !merchantId) {
    throw new Error("PayPal event checkout is not configured");
  }
  // Prevent sandbox payments issuing real tickets, and prevent real charges in preview.
  if (mode === "sandbox" && process.env.VERCEL_ENV === "production") throw new Error("Sandbox PayPal is not allowed in production");
  if (mode === "live" && process.env.VERCEL_ENV !== "production") throw new Error("Live PayPal is allowed only in the production deployment");
  const base = mode === "live" ? "https://api-m.paypal.com" : "https://api-m.sandbox.paypal.com";
  return { mode, clientId, secret, webhookId, merchantId, base };
}
export function paypalConfigured(): boolean {
  try { config(); return true; } catch { return false; }
}
export function getCdPaymentProvider(): "stripe" | "paypal" {
  return process.env.CD_PAYMENT_PROVIDER === "paypal" ? "paypal" : "stripe";
}
async function token() {
  const c = config();
  const response = await fetch(c.base + "/v1/oauth2/token", {
    method: "POST", cache: "no-store", signal: AbortSignal.timeout(15000),
    headers: { Authorization: "Basic " + Buffer.from(c.clientId + ":" + c.secret).toString("base64"), "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials",
  });
  if (!response.ok) throw new Error("PayPal authorization failed (" + response.status + ")");
  const body = await response.json() as { access_token?: string };
  if (!body.access_token) throw new Error("PayPal authorization returned no token");
  return body.access_token;
}
async function request<T>(path: string, method = "GET", body?: unknown, requestId?: string): Promise<T> {
  const c = config();
  const response = await fetch(c.base + path, {
    method, cache: "no-store", signal: AbortSignal.timeout(20000),
    headers: { Authorization: "Bearer " + await token(), "Content-Type": "application/json", Prefer: "return=representation", ...(requestId ? { "PayPal-Request-Id": requestId } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) throw new Error("PayPal API request failed (" + response.status + ")");
  return await response.json() as T;
}
function operationId(registrationId: string, action: string) {
  return crypto.createHash("sha256").update(registrationId + ":" + action).digest("hex").slice(0, 32);
}
function cents(amount: Amount | undefined): number | null {
  if (!amount || amount.currency_code !== cdEvent.currency.toUpperCase() || !/^\d{1,7}\.\d{2}$/.test(amount.value ?? "")) return null;
  const [whole, fraction] = amount.value!.split(".");
  return Number(whole) * 100 + Number(fraction);
}
function checkOrder(order: Order, registration: CdRegistration): Unit {
  const units = order.purchase_units ?? [];
  const unit = units[0];
  if (!unit || units.length !== 1 || order.id !== registration.paypal_order_id ||
      unit.custom_id !== registration.id || unit.reference_id !== registration.id ||
      unit.payee?.merchant_id !== config().merchantId ||
      registration.currency.toUpperCase() !== cdEvent.currency.toUpperCase() ||
      registration.amount_cents !== cdEvent.priceCents || cents(unit.amount) !== registration.amount_cents) {
    throw new Error("PayPal order failed event, merchant or amount validation");
  }
  return unit;
}
export async function createPayPalOrder(registrationId: string, state: string) {
  const c = config();
  if (!STATE.test(state)) throw new Error("Invalid callback state");
  const baseUrl = getCdBaseUrl();
  const order = await request<Order>("/v2/checkout/orders", "POST", {
    intent: "CAPTURE",
    purchase_units: [{
      reference_id: registrationId,
      custom_id: registrationId,
      description: cdEvent.title + ": seminar ticket (one attendee)",
      amount: { currency_code: cdEvent.currency.toUpperCase(), value: (cdEvent.priceCents / 100).toFixed(2) },
    }],
    payment_source: { paypal: { experience_context: {
      brand_name: "Mathabah Learning Centre",
      shipping_preference: "NO_SHIPPING",
      user_action: "PAY_NOW",
      return_url: baseUrl + CD_PATH + "/paypal-return?state=" + state,
      cancel_url: baseUrl + CD_PATH + "?payment=cancelled#register",
    } } },
  }, operationId(registrationId, "create"));
  if (!order.id || !ORDER_ID.test(order.id)) throw new Error("PayPal returned an invalid order");
  // Validate the recipient and exact amount BEFORE redirecting a buyer, not only at capture.
  const created = await request<Order>("/v2/checkout/orders/" + order.id);
  const unit = created.purchase_units?.[0];
  if (created.id !== order.id || created.purchase_units?.length !== 1 || !unit ||
      unit.custom_id !== registrationId || unit.reference_id !== registrationId ||
      unit.payee?.merchant_id !== c.merchantId || cents(unit.amount) !== cdEvent.priceCents) {
    throw new Error("PayPal created order failed merchant or amount validation");
  }
  const link = order.links?.find(l => l.rel === "payer-action" || l.rel === "approve")?.href;
  if (!link) throw new Error("PayPal returned no checkout URL");
  const url = new URL(link);
  const expectedHost = c.mode === "live" ? "www.paypal.com" : "www.sandbox.paypal.com";
  if (url.protocol !== "https:" || url.hostname !== expectedHost) throw new Error("PayPal returned an unexpected checkout URL");
  const { data, error } = await cdDb().from(CD_TABLE).update({ paypal_order_id: order.id })
    .eq("id", registrationId).eq("payment_provider", "paypal").eq("status", "pending").is("paypal_order_id", null)
    .select("id").maybeSingle();
  if (error || !data) throw new Error("Could not link PayPal checkout to the registration");
  return url.toString();
}
async function registrationForOrder(orderId: string) {
  if (!ORDER_ID.test(orderId)) return null;
  const { data, error } = await cdDb().from(CD_TABLE).select("*")
    .eq("paypal_order_id", orderId).eq("payment_provider", "paypal").maybeSingle();
  if (error) throw new Error("Could not load PayPal registration");
  return data as CdRegistration | null;
}
export async function fulfillPayPalOrder(orderId: string, options: { browserState?: string; trustedWebhook?: true }): Promise<FulfillResult> {
  const registration = await registrationForOrder(orderId);
  if (!registration || registration.status === "refunded") return { state: "not_found" };
  if (!options.trustedWebhook) {
    const state = options.browserState ?? "";
    if (!STATE.test(state) || !registration.paypal_return_hash ||
        !STATE.test(registration.paypal_return_hash) ||
        !crypto.timingSafeEqual(Buffer.from(stateHash(state), "hex"), Buffer.from(registration.paypal_return_hash, "hex"))) return { state: "not_found" };
  }
  let order = await request<Order>("/v2/checkout/orders/" + orderId);
  checkOrder(order, registration);
  if (order.status === "APPROVED" && registration.status === "pending") {
    try {
      await request<Order>("/v2/checkout/orders/" + orderId + "/capture", "POST", {}, operationId(registration.id, "capture"));
    } catch {
      // Another trusted callback may have captured already, or the response may have timed out.
      // Re-read actual provider status, never assume a successful charge.
    }
    order = await request<Order>("/v2/checkout/orders/" + orderId);
  }
  const unit = checkOrder(order, registration);
  const captures = unit.payments?.captures ?? [];
  const capture = captures.length === 1 ? captures[0] : undefined;
  if (order.status !== "COMPLETED" || capture?.status !== "COMPLETED" ||
      !capture.id || !ORDER_ID.test(capture.id) || cents(capture.amount) !== registration.amount_cents) return { state: "unpaid" };
  const { error: updateError } = await cdDb().from(CD_TABLE).update({
    status: "paid", paid_at: new Date().toISOString(), paypal_capture_id: capture.id,
  }).eq("id", registration.id).eq("payment_provider", "paypal").eq("paypal_order_id", orderId).eq("status", "pending").is("paypal_capture_id", null);
  if (updateError) throw new Error("Could not record completed PayPal capture");
  const updated = await registrationForOrder(orderId);
  if (!updated || updated.status !== "paid" || updated.paypal_capture_id !== capture.id) return { state: "not_found" };
  let emailError = false;
  try { await sendTicketEmail(updated); } catch { emailError = true; }
  return { state: "paid", registration: updated, emailError };
}
export async function verifyPayPalWebhook(event: PayPalEvent, headers: Headers): Promise<boolean> {
  const transmissionId = headers.get("paypal-transmission-id");
  const transmissionTime = headers.get("paypal-transmission-time");
  const certUrl = headers.get("paypal-cert-url");
  const authAlgo = headers.get("paypal-auth-algo");
  const transmissionSig = headers.get("paypal-transmission-sig");
  if (!transmissionId || !transmissionTime || !certUrl || !authAlgo || !transmissionSig) return false;
  const result = await request<{ verification_status?: string }>("/v1/notifications/verify-webhook-signature", "POST", {
    transmission_id: transmissionId, transmission_time: transmissionTime, cert_url: certUrl,
    auth_algo: authAlgo, transmission_sig: transmissionSig, webhook_id: config().webhookId, webhook_event: event,
  });
  return result.verification_status === "SUCCESS";
}
export async function reconcilePayPalRefund(captureId: string) {
  if (!ORDER_ID.test(captureId)) return;
  const { data, error } = await cdDb().from(CD_TABLE).select("id")
    .eq("payment_provider", "paypal").eq("paypal_capture_id", captureId).eq("status", "paid").maybeSingle();
  if (error) throw new Error("Could not find refunded PayPal capture");
  if (!data) return;
  const capture = await request<Capture>("/v2/payments/captures/" + captureId);
  if (capture.id !== captureId || capture.status !== "REFUNDED") return; // Partial refunds retain ticket status.
  const { error: updateError } = await cdDb().from(CD_TABLE).update({ status: "refunded" })
    .eq("id", data.id).eq("payment_provider", "paypal").eq("paypal_capture_id", captureId).eq("status", "paid");
  if (updateError) throw new Error("Could not record PayPal refund");
}
