import { NextResponse } from "next/server";
import { CD_PATH, getCdBaseUrl } from "@/lib/contemplating-death/config";
import { fulfillPayPalOrder } from "@/lib/contemplating-death/paypal";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export async function GET(request: Request) {
  const url = new URL(request.url);
  const token = url.searchParams.get("token") ?? "";
  const state = url.searchParams.get("state") ?? "";
  const base = getCdBaseUrl();
  try {
    const result = await fulfillPayPalOrder(token, { browserState: state });
    if (result.state === "paid") return NextResponse.redirect(base + CD_PATH + "/ticket/" + result.registration.ticket_token, 303);
    return NextResponse.redirect(base + CD_PATH + "?payment=" + (result.state === "unpaid" ? "processing" : "unconfirmed") + "#register", 303);
  } catch {
    return NextResponse.redirect(base + CD_PATH + "?payment=unconfirmed#register", 303);
  }
}
