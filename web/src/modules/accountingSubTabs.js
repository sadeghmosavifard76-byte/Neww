/**
 * نمای سازگار (facade) زیرتب‌های حسابداری — کد هر تب در accountingTabs/ است.
 */
export const loadReceivablesTab = () => import('./accountingTabs/receivablesTab.js');
export const loadSuppliersTab = () => import('./accountingTabs/suppliersTab.js');
export const loadBankChequeTab = () => import('./accountingTabs/bankChequeTab.js');
export const loadLedgerTab = () => import('./accountingTabs/ledgerTab.js');
export const loadReportsAuditTab = () => import('./accountingTabs/reportsAuditTab.js');
