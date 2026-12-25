// A folder token identifies a destination. Never accept document or wiki URLs.
export function feishuFolder(input) {
  let value = String(input ?? '').trim();
  if (value.includes('/')) {
    let url;
    try {
      url = new URL(value);
    } catch {
      return '';
    }
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !(url.hostname === 'feishu.cn' || url.hostname.endsWith('.feishu.cn'))
    )
      return '';
    value = url.pathname.match(/^\/drive\/folder\/([a-zA-Z0-9]+)\/?$/)?.[1] || '';
  }
  return /^[a-zA-Z0-9]{8,128}$/.test(value) ? value : '';
}
