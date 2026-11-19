let csrf = '';
export const setCsrf = (value: string) => { csrf = value; };
export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }
export type ApiOptions = { signal?: AbortSignal; timeoutMs?: number };
type DownloadOptions={filename:string;timeoutMs?:number};
export const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';

// Keep large exports binary: base64 + Uint8Array.from materializes millions of
// JS characters and can freeze the tab even after the server finishes packing.
export async function downloadFile(path:string,body:object,options:DownloadOptions){
  const controller=new AbortController();
  const timer=window.setTimeout(()=>controller.abort(),options.timeoutMs??120_000);
  try{
    const response=await fetch('/api'+path,{method:'POST',credentials:'same-origin',signal:controller.signal,
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(body)});
    if(!response.ok){
      if(response.status===401)window.dispatchEvent(new Event('session-expired'));
      const error=await response.json().catch(()=>({error:`下载失败 (${response.status})`}));
      throw new ApiError(error.error||'下载失败',response.status);
    }
    const blob=await response.blob();
    if(!blob.size)throw new Error('下载文件为空，请重试');
    const url=URL.createObjectURL(blob),anchor=document.createElement('a');
    anchor.href=url;anchor.download=options.filename;anchor.hidden=true;
    document.body.appendChild(anchor);anchor.click();anchor.remove();
    window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
  }catch(error){
    if(controller.signal.aborted)throw new ApiError('打包超时，请重试；若再次超时，请联系管理员检查服务日志',408);
    throw error;
  }finally{window.clearTimeout(timer);}
}

function cancelledError() { const error = new Error('请求已取消'); error.name = 'AbortError'; return error; }

export async function api<T>(path: string, body?: object, options: ApiOptions = {}): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? (body ? 60_000 : 30_000);
  let timedOut = false;
  const cancel = () => controller.abort();
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  const timeout = timeoutMs > 0 ? window.setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : undefined;
  try {
    const r = await fetch('/api' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', signal: controller.signal,
      headers: body ? { 'Content-Type': 'application/json', 'X-CSRF-Token': csrf } : undefined,
      body: body ? JSON.stringify(body) : undefined });
    let value: unknown;
    try { value = await r.json(); }
    catch { throw new ApiError(r.ok ? '服务器返回格式异常' : `请求失败 (${r.status})`, r.status); }
    if (!r.ok) {
      if (r.status === 401 && path !== '/login') window.dispatchEvent(new Event('session-expired'));
      const message = value && typeof value === 'object' && 'error' in value ? String(value.error || '请求失败') : '请求失败';
      throw new ApiError(message, r.status);
    }
    return value as T;
  } catch (error) {
    if (timedOut) throw new ApiError('请求超时，请稍后重试', 408);
    if (options.signal?.aborted) throw cancelledError();
    throw error;
  } finally {
    if (timeout !== undefined) window.clearTimeout(timeout);
    options.signal?.removeEventListener('abort', cancel);
  }
}
export const num = (n: number | null | undefined) => n == null ? '—' : n.toLocaleString('zh-CN');
export const money = (n: number | null | undefined) => n == null ? '—' : '¥' + n.toFixed(2);
export function dateTime(value: string | null | undefined, full = false) {
  if (!value) return '—';
  return new Date(value).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(full ? {second:'2-digit'} : {}), hour12: false });
}
export const today = () => new Intl.DateTimeFormat('en-CA', {timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit'}).format(new Date());
