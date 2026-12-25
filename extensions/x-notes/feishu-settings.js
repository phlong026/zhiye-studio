import { feishuFolder } from './feishu-folder.js';

export const feishuSetting = 'zhiye.feishu';

export function cleanFeishuConfig(value) {
  if (!value || typeof value !== 'object') return null;
  const folder = feishuFolder(value.folder);
  const account = typeof value.account === 'string' ? value.account : '';
  if (!folder || folder !== value.folder || !/^[A-Za-z0-9_-]{1,128}$/.test(account)) return null;
  return { folder, account };
}

export async function readFeishuConfig() {
  try {
    const data = await chrome.storage.local.get(feishuSetting);
    return cleanFeishuConfig(data?.[feishuSetting]);
  } catch {
    return null;
  }
}

export async function storeFeishuConfig(value) {
  const config = cleanFeishuConfig(value);
  if (config) await chrome.storage.local.set({ [feishuSetting]: config });
  else await chrome.storage.local.remove(feishuSetting);
  return config;
}
