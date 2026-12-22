/**
 * استخراج دقیق نام اپراتور و داخلی تماس برای نمایش روی کارت‌های تماس و بنر تماس زنده.
 * هرگز به نام کاربر بیننده، «اپراتور»، «خط فروش» یا نام پیش‌فرض برنمی‌گردد.
 */

const MISLEADING_LABELS = new Set([
  '',
  'اپراتور',
  'خط فروش',
  'نامشخص',
  'داخلی نامشخص',
  'unknown',
  '-',
  '—',
]);

function cleanTargetPart(value) {
  const s = String(value ?? '').trim();
  if (!s) return '';
  return MISLEADING_LABELS.has(s) ? '' : s;
}

export function resolveCallTargetInfo(call) {
  if (!call || typeof call !== 'object') {
    return { operator: '', ext: '', known: false, label: 'داخلی نامشخص' };
  }
  const rawExt = cleanTargetPart(call.ext || call.extPhone || '');
  const rawOp = cleanTargetPart(call.operator || call.op || '');
  const rawExtName = cleanTargetPart(call.extName || '');
  const extNameIsDigits = Boolean(rawExtName && /^[\d۰-۹+\-\s]+$/.test(rawExtName));
  const ext = rawExt || (extNameIsDigits ? rawExtName : '');
  const operator = rawOp || (rawExtName && !extNameIsDigits ? rawExtName : '');

  if (operator && ext) {
    return { operator, ext, known: true, label: `به: ${operator} (داخلی ${ext})` };
  }
  if (operator) {
    return { operator, ext: '', known: true, label: `به: ${operator}` };
  }
  if (ext) {
    return { operator: '', ext, known: true, label: `به: داخلی ${ext}` };
  }
  return { operator: '', ext: '', known: false, label: 'داخلی نامشخص' };
}
