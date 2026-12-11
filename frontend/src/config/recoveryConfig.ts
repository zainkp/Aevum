export const DEFAULT_CHECK_IN_INTERVAL_DAYS = 180;
export const DEFAULT_GRACE_PERIOD_DAYS = 30;

export const CHECK_IN_INTERVAL_OPTIONS = [90, 180, 365] as const;
export const GRACE_PERIOD_OPTIONS = [30, 45, 60] as const;

export type CheckInIntervalDays = (typeof CHECK_IN_INTERVAL_OPTIONS)[number];
export type GracePeriodDays = (typeof GRACE_PERIOD_OPTIONS)[number];
