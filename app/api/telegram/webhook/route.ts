import { NextResponse } from "next/server";
import { readTelegramRecipients, writeTelegramRecipients } from "@/lib/telegram-access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const maxDuration = 10;

type TelegramUpdate = {
  message?: {
    text?: string;
    chat?: { id?: number; type?: string };
    from?: { id?: number };
  };
};

async function send(chatId: string, text: string) {
  const token = process.env.TELEGRAM_BOT_TOKEN;
  if (!token) throw new Error("Telegram bot token is not configured");
  const response = await fetch("https://api.telegram.org/bot" + token + "/sendMessage", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
    signal: AbortSignal.timeout(10000),
  });
  const result = await response.json() as { ok?: boolean; description?: string };
  if (!response.ok || !result.ok) throw new Error(result.description || "Telegram send failed");
}

export async function POST(request: Request) {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET;
  if (!secret || request.headers.get("x-telegram-bot-api-secret-token") !== secret) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  try {
    const update = await request.json() as TelegramUpdate;
    const message = update.message;
    const chatId = message?.chat?.id;
    const text = message?.text?.trim();
    if (chatId === undefined || !text || message?.chat?.type !== "private") {
      return NextResponse.json({ ok: true });
    }

    const currentChat = String(chatId);
    const ownerChatId = process.env.TELEGRAM_CHAT_ID;
    if (!ownerChatId) return NextResponse.json({ error: "Owner chat is not configured" }, { status: 500 });

    const command = text.split(/\s+/)[0].split("@")[0].toLowerCase();
    const args = text.trim().split(/\s+/).slice(1);

    if (command === "/start" || command === "/id") {
      if (currentChat === ownerChatId) {
        const recipients = await readTelegramRecipients(ownerChatId);
        await writeTelegramRecipients(recipients);
        await send(currentChat,
          "AICFA: ты владелец и администратор бота.\n\n" +
          "Твой Telegram ID: " + currentChat + "\n" +
          "Команды:\n" +
          "/add ID — добавить получателя сигналов\n" +
          "/remove ID — удалить получателя\n" +
          "/list — список получателей\n" +
          "/id — показать свой ID");
      } else {
        await send(currentChat,
          "AICFA закрыт. Твой Telegram ID: " + currentChat +
          "\nЧтобы получать сигналы, попроси владельца добавить этот ID командой /add " + currentChat + ".");
      }
      return NextResponse.json({ ok: true });
    }

    if (currentChat !== ownerChatId) {
      await send(currentChat, "Управлять доступом может только владелец AICFA. Твой ID: " + currentChat);
      return NextResponse.json({ ok: true });
    }

    if (command === "/help") {
      await send(currentChat,
        "Команды администратора:\n" +
        "/add ID — добавить получателя\n" +
        "/remove ID — удалить получателя\n" +
        "/list — список получателей\n" +
        "/id — твой Telegram ID");
    } else if (command === "/add") {
      const id = args[0];
      if (!id || !/^-?\d+$/.test(id)) {
        await send(currentChat, "Формат: /add 123456789. Сначала человек должен нажать Start у бота.");
      } else {
        const recipients = await readTelegramRecipients(ownerChatId);
        if (recipients.includes(id)) {
          await send(currentChat, "Этот ID уже получает сигналы: " + id);
        } else {
          await writeTelegramRecipients([...recipients, id]);
          await send(currentChat, "Добавлен получатель сигналов: " + id);
        }
      }
    } else if (command === "/remove") {
      const id = args[0];
      if (!id || !/^-?\d+$/.test(id)) {
        await send(currentChat, "Формат: /remove 123456789");
      } else if (id === ownerChatId) {
        await send(currentChat, "Нельзя удалить владельца бота из списка.");
      } else {
        const recipients = await readTelegramRecipients(ownerChatId);
        const next = recipients.filter(value => value !== id);
        await writeTelegramRecipients(next);
        await send(currentChat, next.length === recipients.length ? "Такого ID нет в списке." : "Доступ удалён для ID: " + id);
      }
    } else if (command === "/list") {
      const recipients = await readTelegramRecipients(ownerChatId);
      await send(currentChat, "Получатели сигналов (" + recipients.length + "):\n" + recipients.join("\n"));
    } else {
      await send(currentChat, "Неизвестная команда. Отправь /help.");
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : "Webhook error" }, { status: 500 });
  }
}
