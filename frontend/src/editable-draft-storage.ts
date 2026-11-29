import type { EditablePage } from './editable-pptx-export';
import type { EditableDrafts } from './EditablePptx';

export type DraftSave = {
  loading:boolean;
  saving:boolean;
  dirty:boolean;
  error?:string;
  save:()=>void;
};

type StoredPages = Record<number,EditablePage>;

async function withDraftStore<T>(mode:IDBTransactionMode,access:(store:IDBObjectStore)=>IDBRequest<T>) {
  const db=await new Promise<IDBDatabase>((resolve,reject)=>{
    const request=indexedDB.open('radar-editable-pptx',1);
    request.onupgradeneeded=()=>request.result.createObjectStore('projects');
    request.onsuccess=()=>resolve(request.result);
    request.onerror=()=>reject(request.error);
  });
  try {
    return await new Promise<T>((resolve,reject)=>{
      const transaction=db.transaction('projects',mode);
      const request=access(transaction.objectStore('projects'));
      transaction.oncomplete=()=>resolve(request.result);
      transaction.onabort=()=>reject(transaction.error??request.error);
    });
  } finally {
    db.close();
  }
}

export function loadEditableDrafts(key:string) {
  return withDraftStore<StoredPages|undefined>('readonly',store=>store.get(key));
}

export function storeEditableDrafts(key:string,drafts:EditableDrafts) {
  const pages=Object.fromEntries(Object.entries(drafts).map(([index,{undo,...page}])=>[index,page]));
  return withDraftStore('readwrite',store=>store.put(pages,key));
}

export function removeEditableDrafts(key:string) {
  return withDraftStore('readwrite',store=>store.delete(key));
}
