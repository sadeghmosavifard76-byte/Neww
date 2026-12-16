/** ابزارهای ریاضی تقویم شمسی (بارگذاری تنبل — خارج از گراف راه‌اندازی اولیه) */

import { toLatinDigits, jalaliToGregorian } from './jalali.js';

/** تبدیل دقیق تاریخ میلادی به شمسی { jy, jm, jd } */
export function gregorianToJalali(gyInput, gmInput, gdInput) {
  let gy = Number(gyInput);
  const gm = Number(gmInput);
  const gd = Number(gdInput);
  if (!Number.isFinite(gy) || !Number.isFinite(gm) || !Number.isFinite(gd)) return null;
  if (gm < 1 || gm > 12 || gd < 1 || gd > 31) return null;
  const gdm = [0, 31, 59, 90, 120, 151, 181, 212, 243, 273, 304, 334];
  const gy2 = gm > 2 ? gy + 1 : gy;
  let days =
    355666 +
    365 * gy +
    Math.floor((gy2 + 3) / 4) -
    Math.floor((gy2 + 99) / 100) +
    Math.floor((gy2 + 399) / 400) +
    gd +
    gdm[gm - 1];
  let jy = -1595 + 33 * Math.floor(days / 12053);
  days %= 12053;
  jy += 4 * Math.floor(days / 1461);
  days %= 1461;
  if (days > 365) {
    jy += Math.floor((days - 1) / 365);
    days = (days - 1) % 365;
  }
  const jm = days < 186 ? 1 + Math.floor(days / 31) : 7 + Math.floor((days - 186) / 30);
  const jd = 1 + (days < 186 ? days % 31 : (days - 186) % 30);
  return { jy, jm, jd };
}

/** اختلاف روز بین دو تاریخ شمسی YYYY/MM/DD (عدد صحیح: d2 - d1 یا null در صورت نامعتبر بودن) */
export function daysBetweenJalali(dateA, dateB) {
  const parse = (raw) => {
    const m = toLatinDigits(String(raw || '').trim())
      .replace(/-/g, '/')
      .match(/^(\d{4})\/(\d{1,2})\/(\d{1,2})$/);
    if (!m) return null;
    const jy = Number(m[1]);
    const jm = Number(m[2]);
    const jd = Number(m[3]);
    if (jy < 1200 || jy > 1600 || jm < 1 || jm > 12 || jd < 1 || jd > 31) return null;
    const [gy, gm, gd] = jalaliToGregorian(jy, jm, jd);
    return Math.floor(Date.UTC(gy, gm - 1, gd) / 86400000);
  };
  const a = parse(dateA);
  const b = parse(dateB);
  if (a === null || b === null) return null;
  return b - a;
}
