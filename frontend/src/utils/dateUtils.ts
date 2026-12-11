import { useEffect, useState } from 'react';

const MS_PER_DAY = 86_400_000;

export function parseValidDate(input?: string | Date | null): Date | null {
  if (!input) return null;
  const date = input instanceof Date ? new Date(input.getTime()) : new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

export function startOfLocalDay(date: Date): Date {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate());
}

export function addDays(date: Date, days: number): Date {
  const result = new Date(date.getTime());
  result.setDate(result.getDate() + days);
  return result;
}

export function diffCalendarDays(from: Date, to: Date): number {
  const fromUtc = Date.UTC(from.getFullYear(), from.getMonth(), from.getDate());
  const toUtc = Date.UTC(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((toUtc - fromUtc) / MS_PER_DAY);
}

export function formatHeaderDate(input?: string | Date | null): string {
  const date = parseValidDate(input);
  if (!date) return 'DATE UNAVAILABLE';
  const weekday = new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format(date);
  const day = date.getDate();
  const month = new Intl.DateTimeFormat('en-GB', { month: 'long' }).format(date);
  return `${weekday}, ${day} ${month}`.toUpperCase();
}

export function formatShortDate(input?: string | Date | null): string {
  const date = parseValidDate(input);
  if (!date) return '—';
  const day = date.getDate();
  const month = new Intl.DateTimeFormat('en-GB', { month: 'short' }).format(date);
  return `${day} ${month}`;
}

export function formatShortDateTime(input?: string | Date | null): string {
  const date = parseValidDate(input);
  if (!date) return '—';
  const shortDate = formatShortDate(date);
  const time = new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
  return `${shortDate}, ${time}`;
}

export function formatShortTime(input?: string | Date | null): string {
  const date = parseValidDate(input);
  if (!date) return '—';
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function getGreeting(date: Date): string {
  const hour = date.getHours();
  if (hour < 12) return 'Good morning';
  if (hour < 17) return 'Good afternoon';
  return 'Good evening';
}

export function createOffsetDateIso(daysAgo: number, hour = 9, minute = 42): string {
  const now = new Date();
  const target = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - daysAgo,
    hour,
    minute,
    0,
    0
  );
  return target.toISOString();
}

export function useCurrentDate(): Date {
  const [currentDate, setCurrentDate] = useState<Date>(() => new Date());

  useEffect(() => {
    let timerId: ReturnType<typeof setTimeout> | undefined;

    const scheduleNextMidnight = () => {
      const now = new Date();
      const nextMidnight = new Date(
        now.getFullYear(),
        now.getMonth(),
        now.getDate() + 1,
        0,
        0,
        1,
        0
      );
      const delay = Math.max(1000, nextMidnight.getTime() - now.getTime());
      timerId = setTimeout(() => {
        setCurrentDate(new Date());
        scheduleNextMidnight();
      }, delay);
    };

    scheduleNextMidnight();

    const syncIfDateChanged = () => {
      const now = new Date();
      setCurrentDate((prev) =>
        prev.getFullYear() !== now.getFullYear() ||
        prev.getMonth() !== now.getMonth() ||
        prev.getDate() !== now.getDate()
          ? now
          : prev
      );
    };

    const intervalId = setInterval(syncIfDateChanged, 60_000);
    document.addEventListener('visibilitychange', syncIfDateChanged);

    return () => {
      if (timerId) clearTimeout(timerId);
      clearInterval(intervalId);
      document.removeEventListener('visibilitychange', syncIfDateChanged);
    };
  }, []);

  return currentDate;
}
