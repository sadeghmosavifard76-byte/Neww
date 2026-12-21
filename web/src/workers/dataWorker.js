/**
 * Web Worker برای پردازش غیرمسدودکننده داده‌های بزرگ JSON (بدون قفل کردن نخ اصلی UI)
 */

function hasDangerousKeys(raw) {
  return (
    raw.includes('__proto__') ||
    raw.includes('constructor') ||
    raw.includes('prototype') ||
    raw.includes('\\u00')
  );
}

function safeParseInWorker(raw) {
  if (typeof raw !== 'string' || !raw.length) return null;
  if (!hasDangerousKeys(raw)) {
    return JSON.parse(raw);
  }
  return JSON.parse(raw, (key, val) => {
    if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
      return undefined;
    }
    return val;
  });
}

self.addEventListener('message', async (event) => {
  const { id, type, raw, payload } = event.data || {};
  if (!id) return;
  try {
    if (type === 'parseJson') {
      const data = safeParseInWorker(raw);
      self.postMessage({ id, ok: true, data });
      return;
    }
    if (type === 'parseAndSplitState') {
      const parsed = safeParseInWorker(raw);
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.orders)) {
        self.postMessage({ id, ok: true, data: null });
        return;
      }
      const activeOrders = [];
      const archivedOrders = [];
      for (let i = 0; i < parsed.orders.length; i += 1) {
        const o = parsed.orders[i];
        if (o && o.archived) archivedOrders.push(o);
        else if (o) activeOrders.push(o);
      }
      self.postMessage({
        id,
        ok: true,
        data: {
          parsed,
          activeCount: activeOrders.length,
          archivedCount: archivedOrders.length,
        },
      });
      return;
    }
    if (type === 'runAccountingAudit') {
      const mod = await import('../modules/accountingAudit.js');
      const data = mod.runAccountingAudit(payload || {});
      self.postMessage({ id, ok: true, data });
      return;
    }
    self.postMessage({ id, ok: false, error: 'Unknown worker message type' });
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || 'Worker parse failed' });
  }
});
