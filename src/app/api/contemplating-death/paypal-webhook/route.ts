import { NextResponse } from "next/server";
import { fulfillPayPalOrder, reconcilePayPalRefund, verifyPayPalWebhook, type PayPalEvent } from "@/lib/contemplating-death/paypal";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function POST(request: Request) {
  let event: PayPalEvent;
  try { event = await request.json() as PayPalEvent; } catch { return NextResponse.json({ error: "Invalid event" }, { status: 400 }); }
  try {
    if (!(await verifyPayPalWebhook(event, request.headers))) return NextResponse.json({ error: "Invalid signature" }, { status: 400 });
  } catch { return NextResponse.json({ error: "Signature verification unavailable" }, { status: 503 }); }
  try {
    if (event.event_type === "CHECKOUT.ORDER.APPROVED" || event.event_type === "PAYMENT.CAPTURE.COMPLETED") {
      const id = event.event_type === "CHECKOUT.ORDER.APPROVED" ? event.resource?.id : event.resource?.supplementary_data?.related_ids?.order_id;
      if (id) {
        const result = await fulfillPayPalOrder(id, { trustedWebhook: true });
        if (result.state === "unpaid") return NextResponse.json({ error: "Payment not confirmed yet" }, { status: 503 });
        if (result.state === "paid" && result.emailError) return NextResponse.json({ error: "Ticket email failed" }, { status: 500 });
      }
    } else if (event.event_type === "PAYMENT.CAPTURE.REFUNDED") {
      const link = event.resource?.links?.find(l => l.rel === "up")?.href;
      const captureId = event.resource?.supplementary_data?.related_ids?.capture_id ??
        link?.match(/\/v2\/payments\/captures\/([A-Za-z0-9_-]+)$/)?.[1];
      if (captureId) await reconcilePayPalRefund(captureId);
    }
    return NextResponse.json({ received: true });
  } catch { return NextResponse.json({ error: "Handler failed" }, { status: 500 }); }
}
