import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";

export async function GET() {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: "TELEGRAM_BOT_TOKEN is not configured" }, { status: 500 });

  const response = await fetch(`https://api.telegram.org/bot${token}/getUpdates`, { cache: "no-store" });
  const data = await response.json() as { ok?: boolean; result?: Array<{ message?: { chat?: { id?: number; type?: string; username?: string }; text?: string } }>; description?: string };
  if (!response.ok || !data.ok) return NextResponse.json({ error: data.description ?? "Telegram API error" }, { status: 502 });

  const chats = [...new Map((data.result ?? []).filter(x => x.message?.chat?.id).map(x => [x.message!.chat!.id!, { id: x.message!.chat!.id, type: x.message!.chat!.type, username: x.message!.chat!.username }])).values()];
  if (!chats.length) return NextResponse.json({ ok: true, found: false, message: "No incoming /start update yet. Send /start to the bot and retry." });

  const chat = chats[0];
  const sent = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chat.id, text: "AICFA: Telegram подключён. Проверка связи успешна." })
  });
  const sentData = await sent.json() as { ok?: boolean; description?: string };
  return NextResponse.json({ ok: sentData.ok === true, found: true, chat, testMessageSent: sentData.ok === true, error: sentData.description });
}
