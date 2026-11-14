export type LibraryFilter = 'all' | 'slides' | 'documents' | 'images';
type FileInfo = {name:string; size:number};
type LibraryItem = {id:string; title:string; audience?:string; material_count:number; formats?:string[]; file_names?:string[]};

export const PRODUCT_FILE_ACCEPT = '.pdf,.pptx,.docx,.xlsx,.png,.jpg,.jpeg,.webp';
export const IMAGE_FILE_ACCEPT = '.png,.jpg,.jpeg,.webp';
export const IMPORT_LIMITS = {count:20, file:8*1024*1024, total:24*1024*1024};
const allowed = new Set(PRODUCT_FILE_ACCEPT.split(',').map(value=>value.slice(1)));

export function fileFormat(name:string) { return name.includes('.') ? name.split('.').pop()!.toLowerCase() : ''; }
export function productFormats(product:Pick<LibraryItem,'formats'|'file_names'>) {
  return [...new Set((product.formats?.length ? product.formats : (product.file_names||[]).map(fileFormat)).map(value=>value.replace(/^\./,'').toLowerCase()).filter(Boolean))];
}
export function formatLabel(product:Pick<LibraryItem,'formats'|'file_names'>) {
  const formats=productFormats(product);
  return formats.length ? formats.map(value=>value.toUpperCase()).join(' + ') : '资料文件';
}
export function matchesProduct(product:LibraryItem,filter:LibraryFilter,query:string) {
  if(product.material_count<=0)return false;
  const formats=productFormats(product);
  const matches=filter==='all'||(filter==='slides'&&formats.includes('pptx'))||(filter==='documents'&&formats.some(value=>['pdf','docx','xlsx'].includes(value)))||(filter==='images'&&formats.some(value=>['png','jpg','jpeg','webp'].includes(value)));
  const haystack=[product.title,product.audience,...(product.file_names||[])].filter(Boolean).join(' ').toLocaleLowerCase();
  return matches&&haystack.includes(query.trim().toLocaleLowerCase());
}
export function replaceLibraryProduct<T extends LibraryItem>(products:T[],product:T) {
  if(product.material_count<=0)return products.filter(value=>value.id!==product.id);
  return products.some(value=>value.id===product.id) ? products.map(value=>value.id===product.id?product:value) : [product,...products];
}
export function validateProductFiles(files:FileInfo[],importing=true,existing:FileInfo[]=[]) {
  if(!files.length)return '请至少选择 1 个真实文件';
  if(importing&&files.length>IMPORT_LIMITS.count)return '一次最多导入 20 个文件';
  for(const file of files){
    if(!allowed.has(fileFormat(file.name)))return `${file.name}：支持 PPTX、DOCX、PDF、XLSX 和常见图片`;
    if(file.name.length>180||/[\\/\x00-\x1f]/.test(file.name))return `${file.name}：文件名不符合要求`;
    if(file.size<=0)return `${file.name} 是空文件`;
    if(file.size>IMPORT_LIMITS.file)return `${file.name} 超过 8 MB`;
  }
  if(importing&&files.reduce((total,file)=>total+file.size,0)>IMPORT_LIMITS.total)return '一次导入的文件合计不能超过 24 MB';
  if(!importing&&(existing.length+files.length>100||[...existing,...files].reduce((total,file)=>total+file.size,0)>200*1024*1024))return '每个产品最多 100 个文件、合计 200 MB';
  return '';
}
