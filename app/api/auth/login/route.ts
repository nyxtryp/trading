import { NextResponse } from "next/server";
import { createSession, sessionCookie, verifyPin } from "@/lib/auth";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (!verifyPin(body?.pin)) {
      return NextResponse.json({ error: "Неверный пароль." }, { status: 401 });
    }
    const session = createSession();
    const response = NextResponse.json({ ok: true });
    response.headers.append("Set-Cookie", sessionCookie(session.token, session.maxAge));
    return response;
  } catch (error) {
    const message = error instanceof Error ? error.message : "AUTH_ERROR";
    const status = message.includes("NOT_CONFIGURED") ? 503 : 500;
    return NextResponse.json({ error: status === 503 ? "Парольный вход ещё не настроен в Vercel." : "Ошибка входа." }, { status });
  }
}
