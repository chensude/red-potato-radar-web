let csrf = '';
export const setCsrf = (value: string) => { csrf = value; };
export class ApiError extends Error { constructor(message: string, public status: number) { super(message); } }
export type ApiOptions = { signal?: AbortSignal; timeoutMs?: number };
export type DownloadProgress={phase:'packing'|'receiving'|'complete'|'error';loaded:number;total?:number};
type TransferOptions={timeoutMs?:number;onProgress?:(progress:DownloadProgress)=>void};
type DownloadOptions=TransferOptions&{filename:string};
export const isAbortError = (error: unknown) => error instanceof Error && error.name === 'AbortError';

// Keep large exports binary: base64 + Uint8Array.from materializes millions of
// JS characters and can freeze the tab even after the server finishes packing.
export async function downloadFile(path:string,body:object,options:DownloadOptions){
  const blob=await fetchDownload(path,body,options);
  saveDownload(blob,options.filename);
  options.onProgress?.({phase:'complete',loaded:blob.size,total:blob.size});
}

export function saveDownload(blob:Blob,filename:string){
  const url=URL.createObjectURL(blob),anchor=document.createElement('a');
  anchor.href=url;anchor.download=filename;anchor.hidden=true;
  document.body.appendChild(anchor);anchor.click();anchor.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),60_000);
}

export async function fetchDownload(path:string,body:object,options:TransferOptions={}){
  const controller=new AbortController();
  const timer=window.setTimeout(()=>controller.abort(),options.timeoutMs??300_000);
  options.onProgress?.({phase:'packing',loaded:0});
  try{
    const response=await fetch('/api'+path,{method:'POST',credentials:'same-origin',signal:controller.signal,
      headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify(body)});
    if(!response.ok){
      if(response.status===401)window.dispatchEvent(new Event('session-expired'));
      const error=await response.json().catch(()=>({error:`下载失败 (${response.status})`}));
      throw new ApiError(error.error||'下载失败',response.status);
    }
    const length=Number(response.headers?.get('Content-Length'));
    const encoding=response.headers?.get('Content-Encoding');
    const total=Number.isSafeInteger(length)&&length>0&&(!encoding||encoding==='identity')?length:undefined;
    let loaded=0,lastUpdate=0;
    options.onProgress?.({phase:'receiving',loaded,total});
    let blob:Blob;
    if(response.body&&options.onProgress){
      const reader=response.body.getReader(),chunks:BlobPart[]=[];
      try{
        while(true){
          const {done,value}=await reader.read();if(done)break;
          chunks.push(value);loaded+=value.byteLength;
          const now=Date.now();
          if(now-lastUpdate>=150||loaded===total){options.onProgress({phase:'receiving',loaded,total});lastUpdate=now;}
        }
      }finally{reader.releaseLock();}
      blob=new Blob(chunks,{type:response.headers.get('Content-Type')||'application/octet-stream'});
    }else{blob=await response.blob();loaded=blob.size;}
    if(!blob.size)throw new Error('下载文件为空，请重试');
    return blob;
  }catch(error){
    options.onProgress?.({phase:'error',loaded:0});
    if(controller.signal.aborted)throw new ApiError('下载超时，请重试；若再次超时，请联系管理员检查服务日志',408);
    if(error instanceof TypeError)throw new ApiError('下载连接中断，请重新下载',0);
    throw error;
  }finally{window.clearTimeout(timer);}
}

function cancelledError() { const error = new Error('请求已取消'); error.name = 'AbortError'; return error; }

export async function api<T>(path: string, body?: object, options: ApiOptions = {}): Promise<T> {
  const upload = body instanceof Blob ? body : undefined;
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? (body ? 60_000 : 30_000);
  let timedOut = false;
  const cancel = () => controller.abort();
  if (options.signal?.aborted) cancel();
  else options.signal?.addEventListener('abort', cancel, { once: true });
  const timeout = timeoutMs > 0 ? window.setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs) : undefined;
  try {
    const r = await fetch('/api' + path, { method: body ? 'POST' : 'GET', credentials: 'same-origin', signal: controller.signal,
      headers: body ? { 'Content-Type': upload?.type || 'application/json', 'X-CSRF-Token': csrf } : undefined,
      body: upload ?? (body ? JSON.stringify(body) : undefined) });
    let value: unknown;
    try { value = await r.json(); }
    catch (error) {
      if (error instanceof TypeError && r.ok) throw error;
      throw new ApiError(r.ok ? '服务器返回格式异常' : `请求失败 (${r.status})`, r.status);
    }
    if (!r.ok) {
      if (r.status === 401 && path !== '/login') window.dispatchEvent(new Event('session-expired'));
      const message = value && typeof value === 'object' && 'error' in value ? String(value.error || '请求失败') : '请求失败';
      throw new ApiError(message, r.status);
    }
    return value as T;
  } catch (error) {
    if (timedOut) throw new ApiError('请求超时，请稍后重试', 408);
    if (options.signal?.aborted) throw cancelledError();
    if (error instanceof TypeError) throw new ApiError('连接中断，请稍后重试', 0);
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
