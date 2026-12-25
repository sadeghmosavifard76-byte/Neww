/**
 * اعمال کدهای یکتای سفارشِ تخصیص‌یافته توسط سرور روی استور محلی بدون ایجاد حلقه همگام‌سازی مجدد
 */
export function applyAssignedOrderCodes(store, assignedOrderCodes, pushedDirty) {
  if (!assignedOrderCodes || typeof assignedOrderCodes !== 'object') return;
  if (!Object.keys(assignedOrderCodes).length) return;
  store.update((s) => {
    if (!Array.isArray(s.orders)) return;
    if (!s.counters) s.counters = { nextCustomerCode: 1001, nextOrderCode: 1001 };
    for (const o of s.orders) {
      if (!o || typeof o !== 'object' || !o.id) continue;
      const c = Number(assignedOrderCodes[o.id]);
      if (Number.isInteger(c) && c > 0) {
        o.code = c;
        o.oc = c;
        delete o.pendingServerCode;
        if (c >= (Number(s.counters.nextOrderCode) || 1001)) {
          s.counters.nextOrderCode = c + 1;
        }
      }
    }
  }, '', ['orders']);
  if (Array.isArray(pushedDirty)) pushedDirty.push('orders');
}
