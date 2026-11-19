// Clipboard API requires HTTPS; selection remains available on ordinary server HTTP pages.
export async function copyText(text: string): Promise<boolean> {
  if(navigator.clipboard&&window.isSecureContext){try{await navigator.clipboard.writeText(text);return true;}catch{/* Use selection fallback. */}}
  const area=document.createElement('textarea');area.value=text;area.setAttribute('readonly','');
  area.style.cssText='position:fixed;top:0;left:0;width:1px;height:1px;opacity:0';document.body.appendChild(area);
  const previous=document.activeElement as HTMLElement|null;
  area.focus();area.select();area.setSelectionRange(0,text.length);
  let copied=false;try{copied=document.execCommand('copy');}catch{/* Caller can offer manual selection. */}
  area.remove();previous?.focus();return copied;
}
let workspaceId='';
export function setPublishWorkspace(value=''){workspaceId=value;}
export const phoneUrl=()=>{const url=new URL('/publish',window.location.href);if(workspaceId)url.searchParams.set('workspace',workspaceId);return url.href;};
