import { get, put } from "@vercel/blob";

const SUBSCRIBERS_PATH = "aicfa-telegram/subscribers.json";

export async function readTelegramRecipients(ownerChatId: string): Promise<string[]> {
  const blob = await get(SUBSCRIBERS_PATH, { access: "private" });
  if (!blob) return [ownerChatId];
  const raw = await new Response(blob.stream).text();
  const parsed = JSON.parse(raw) as unknown;
  const stored = Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string" && /^-?\d+$/.test(value)) : [];
  return Array.from(new Set([ownerChatId, ...stored]));
}

export async function writeTelegramRecipients(chatIds: string[]): Promise<void> {
  const normalized = Array.from(new Set(chatIds.filter(value => /^-?\d+$/.test(value))));
  await put(SUBSCRIBERS_PATH, JSON.stringify(normalized), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
  });
}
