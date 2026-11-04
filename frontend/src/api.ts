let csrf = '';
export const setCsrf = (value: string) => { csrf = value; };
export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }
export async function api<T>(path: string, body?: object): Promise<T> {
  const r = await fetch('/api' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } : undefined,
    body: body ? JSON.stringify(body) : undefined });
  const value = await r.json();
  if (!r.ok) { if (r.status === 401 && path !== '/login') window.dispatchEvent(new Event('session-expired')); throw new ApiError(value.error || '请求失败', r.status); }
  return value as T;
}
export const num = (n: number | null | undefined) => n == null ? '—' : n.toLocaleString('zh-CN');
export const money = (n: number | null | undefined) => n == null ? '—' : '¥' + n.toFixed(2);
export function dateTime(value: string | null | undefined, full = false) {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(full ? {second:'2-digit'} : {}), hour12: false });
}
export const today = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
