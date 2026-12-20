import { NextResponse } from "next/server";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function POST(request: Request) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || request.headers.get("x-aicfa-setup-secret") !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) return NextResponse.json({ error: "Bot token is not configured" }, { status: 500 });

  const webhookUrl = new URL("/api/telegram/webhook", request.url).toString();
  const webhookResponse = await fetch("https://api.telegram.org/bot" + token + "/setWebhook", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      url: webhookUrl,
      secret_token: secret,
      allowed_updates: ["message"],
      drop_pending_updates: true,
    }),
    signal: AbortSignal.timeout(12000),
  });
  const webhookResult = await webhookResponse.json() as { ok?: boolean; description?: string; result?: boolean };
  if (!webhookResponse.ok || !webhookResult.ok) {
    return NextResponse.json({ error: webhookResult.description || "setWebhook failed" }, { status: 502 });
  }

  const commands = [
    { command: "start", description: "Проверить доступ к AICFA" },
    { command: "id", description: "Показать свой Telegram ID" },
    { command: "add", description: "Добавить получателя (только владелец)" },
    { command: "remove", description: "Удалить получателя (только владелец)" },
    { command: "list", description: "Список получателей (только владелец)" },
    { command: "help", description: "Команды администратора" },
  ];
  const commandsResponse = await fetch("https://api.telegram.org/bot" + token + "/setMyCommands", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ commands }),
    signal: AbortSignal.timeout(12000),
  });
  const commandsResult = await commandsResponse.json() as { ok?: boolean; description?: string };
  if (!commandsResponse.ok || !commandsResult.ok) {
    return NextResponse.json({ error: commandsResult.description || "setMyCommands failed", webhookRegistered: true }, { status: 502 });
  }

  return NextResponse.json({ ok: true, webhookRegistered: true, commandsRegistered: true });
}
