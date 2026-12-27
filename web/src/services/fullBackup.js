/**
 * جمع‌آوری مخازن جداگانه برای بکاپ یکپارچه و قابل‌بازیابی.
 * این ماژول فقط snapshot می‌خواند و هیچ داده‌ای را تغییر نمی‌دهد.
 */
import { crmRepo } from '../core/crmEngine.js';
import { ordersMetaRepo } from '../core/ordersEngine.js';
import { accRepo } from '../core/accountingEngine.js';

export function collectFullBackupExtras() {
  return {
    crmData: crmRepo.exportSnapshot(),
    ordersMeta: ordersMetaRepo.exportSnapshot(),
    accountingData: accRepo.exportSnapshot(),
  };
}
