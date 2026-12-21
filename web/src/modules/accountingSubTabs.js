/**
 * Thin re-export facade for backward compatibility.
 * Each accounting sub-tab lives in web/src/modules/accountingTabs/*.js and is lazy-loaded by accounting.js.
 */
export { renderReceivablesTab } from './accountingTabs/receivablesTab.js';
export { renderSuppliersTab } from './accountingTabs/suppliersTab.js';
export { renderBankChequeTab } from './accountingTabs/bankChequeTab.js';
export { renderLedgerTab } from './accountingTabs/ledgerTab.js';
export { renderReportsAuditTab } from './accountingTabs/reportsAuditTab.js';
