import { fromMinor, type TargetFiguresDTO } from '@roopelle/shared';

/** Days in a YYYY-MM month. */
export const daysInMonth = (month: string) => new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();

/**
 * Days still available in `month` as seen on the Bangladesh day `today` (YYYY-MM-DD), today included: the whole month for a future month, 0 for a past one.
 * Pure so a test can pass any date.
 */
export function daysLeft(month: string, today: string) {
  const current = today.slice(0, 7);
  if (month < current) return 0;
  if (month > current) return daysInMonth(month);
  return daysInMonth(month) - Number(today.slice(8, 10)) + 1;
}

/**
 * One goal against what was achieved, money in minor units. `percent` is the real figure (not capped; the screen caps the bar, not the number), rounded to 2 places.
 * `left` never goes below 0. `perDay` = left / days left (rounded up to the paisa, so that many days of it really reach the goal) and is 0 once the goal is met or no day is left;
 * `ordersPerDay` is the same for whole orders.
 */
export function figures(goal: { sales: number; orders: number | null }, got: { sold: number; delivered: number }, days: number): TargetFiguresDTO {
  const left = Math.max(goal.sales - got.sold, 0);
  const ordersLeft = goal.orders === null ? null : Math.max(goal.orders - got.delivered, 0);
  return {
    salesValue: fromMinor(goal.sales), orderCount: goal.orders,
    achieved: fromMinor(got.sold), delivered: got.delivered,
    percent: Math.round((got.sold * 10_000) / goal.sales) / 100,
    orderPercent: goal.orders === null ? null : Math.round((got.delivered * 10_000) / goal.orders) / 100,
    left: fromMinor(left), ordersLeft,
    perDay: fromMinor(days > 0 ? Math.ceil(left / days) : 0),
    ordersPerDay: ordersLeft === null ? null : days > 0 ? Math.ceil(ordersLeft / days) : 0,
  };
}
