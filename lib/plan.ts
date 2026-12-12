export const TIME_ZONE = "Europe/Moscow";

export function moscowDateKey(date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit",
  }).format(date);
}

export function dayNumber(startDate: string, dateKey: string): number {
  const start = new Date(startDate + "T00:00:00Z").getTime();
  const current = new Date(dateKey + "T00:00:00Z").getTime();
  return Math.floor((current - start) / 86400000) + 1;
}

export function plannedClose(initial: number, rate: number, day: number): number {
  return initial * Math.pow(1 + rate, day);
}

export function money(value: number): string {
  return new Intl.NumberFormat("ru-RU", {
    style: "currency", currency: "USD", minimumFractionDigits: 2, maximumFractionDigits: 2,
  }).format(value);
}
