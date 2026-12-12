import { NextResponse } from "next/server";
import { SESSION_COOKIE } from "@/lib/auth";

export async function POST() {
  const response = NextResponse.json({ ok: true });
  response.headers.append("Set-Cookie", SESSION_COOKIE + "=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure");
  return response;
}
