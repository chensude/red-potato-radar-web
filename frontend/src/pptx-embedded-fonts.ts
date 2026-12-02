import type JSZip from 'jszip';
import { courseFonts } from './courseFonts';
import type { CourseFont } from './courseFonts';

const presentation = 'http://schemas.openxmlformats.org/presentationml/2006/main';
const officeRel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const packageRel = 'http://schemas.openxmlformats.org/package/2006/relationships';
const contentTypes = 'http://schemas.openxmlformats.org/package/2006/content-types';

// PowerPoint stores an EOT envelope around the original OpenType data.
// https://www.w3.org/submissions/EOT/
function embeddedOpenType(buffer: ArrayBuffer) {
  const source = new DataView(buffer);
  const tables = new Map<string, DataView>();
  for (let i = 0; i < source.getUint16(4); i++) {
    const entry = 12 + i * 16;
    const tag = String.fromCharCode(...new Uint8Array(buffer, entry, 4));
    tables.set(tag, new DataView(buffer, source.getUint32(entry + 8), source.getUint32(entry + 12)));
  }
  const metrics = tables.get('OS/2');
  const head = tables.get('head');
  const names = tables.get('name');
  if (!metrics || !head || !names) throw new Error('字体文件格式有误');
  const permissions = metrics.getUint16(8);
  if ((permissions & 0x0200) || ((permissions & 0x0006) && !(permissions & 0x0008))) {
    throw new Error('该字体的授权不支持嵌入可编辑课件');
  }
  const strings = [1, 2, 5, 4].map(id => {
    let match = -1;
    for (let i = 0; i < names.getUint16(2); i++) {
      const record = 6 + i * 12;
      if (names.getUint16(record) !== 3 || names.getUint16(record + 6) !== id) continue;
      match = record;
      if (names.getUint16(record + 4) === 0x0409) break;
    }
    if (match < 0) return new Uint16Array();
    const start = names.getUint16(4) + names.getUint16(match + 10);
    return Uint16Array.from({length: names.getUint16(match + 8) / 2}, (_, i) => names.getUint16(start + i * 2));
  });
  const headerSize = 84 + strings.reduce((size, name) => size + 4 + name.byteLength, 0);
  const eot = new Uint8Array(headerSize + buffer.byteLength);
  const header = new DataView(eot.buffer);
  header.setUint32(0, eot.length, true);
  header.setUint32(4, buffer.byteLength, true);
  header.setUint32(8, 0x00020001, true);
  eot.set(new Uint8Array(buffer, metrics.byteOffset + 32, 10), 16);
  header.setUint8(26, 1);
  header.setUint8(27, metrics.getUint16(62) & 1);
  header.setUint32(28, metrics.getUint16(4), true);
  header.setUint16(32, permissions, true);
  header.setUint16(34, 0x504c, true);
  for (let i = 0; i < 4; i++) header.setUint32(36 + i * 4, metrics.getUint32(42 + i * 4), true);
  if (metrics.byteLength >= 86) {
    header.setUint32(52, metrics.getUint32(78), true);
    header.setUint32(56, metrics.getUint32(82), true);
  }
  header.setUint32(60, head.getUint32(8), true);
  let offset = 80;
  for (const name of strings) {
    header.setUint16(offset + 2, name.byteLength, true);
    offset += 4;
    for (const character of name) {
      header.setUint16(offset, character, true);
      offset += 2;
    }
  }
  eot.set(new Uint8Array(buffer), offset + 4);
  return eot;
}

async function downloadFontResource(filename:string,label:string) {
  const url='/course-fonts/'+filename;
  for (let attempt=0;attempt<3;attempt++) {
    try {
      const response=await fetch(url,{signal:AbortSignal.timeout(120_000)});
      if (!response.ok) continue;
      // The response headers can arrive before a large font transfer fails.
      const bytes=await response.arrayBuffer();
      if (bytes.byteLength) return bytes;
    } catch {
      continue;
    }
  }
  throw new Error(`${label}下载未完成，请重新下载交付包。`);
}

export async function embedPptxFonts(zip: JSZip, used: readonly (readonly [CourseFont, string])[], deliveryPack?:JSZip) {
  const licensed = used.map(([font]) => courseFonts[font]).filter(font => 'file' in font);
  if (!licensed.length) return;
  const fonts:{family:string;bold:boolean;bytes:Uint8Array}[]=[];
  // Avoid opening several full-size CJK font transfers at once.
  for (const font of licensed) {
    const original=await downloadFontResource(font.file,font.label);
    let bytes:Uint8Array;
    try {
      bytes=embeddedOpenType(original);
    } catch (error) {
      const reason=error instanceof Error&&error.message==='该字体的授权不支持嵌入可编辑课件'?
        error.message:'字体文件格式有误';
      throw new Error(`无法嵌入${font.label}。${reason}。`);
    }
    if (deliveryPack) deliveryPack.file('字体/'+font.file,original,{compression:'DEFLATE'});
    fonts.push({family:font.family,bold:font.bold,bytes});
  }
  if(deliveryPack)await Promise.all([...new Set(licensed.map(font=>font.license))].map(async filename=>{
    deliveryPack.file('字体/授权/'+filename,await downloadFontResource(filename,'字体授权文件'));
  }));
  const parse = async (path: string) => new DOMParser().parseFromString(await zip.file(path)!.async('string'), 'application/xml');
  const [deck, rels, types] = await Promise.all([
    parse('ppt/presentation.xml'), parse('ppt/_rels/presentation.xml.rels'), parse('[Content_Types].xml'),
  ]);
  deck.documentElement.setAttribute('embedTrueTypeFonts', '1');
  deck.documentElement.setAttribute('saveSubsetFonts', '0');
  const list = deck.createElementNS(presentation, 'p:embeddedFontLst');
  const next = Array.from(deck.documentElement.children).find(element =>
    ['custShowLst', 'photoAlbum', 'custDataLst', 'defaultTextStyle', 'extLst'].includes(element.localName));
  deck.documentElement.insertBefore(list, next ?? null);
  const content = types.createElementNS(contentTypes, 'Default');
  content.setAttribute('Extension', 'fntdata');
  content.setAttribute('ContentType', 'application/x-fontdata');
  types.documentElement.prepend(content);
  fonts.forEach(({family,bold,bytes}, index) => {
    const filename = `fonts/font${index + 1}.fntdata`;
    const id = `rIdEmbeddedFont${index + 1}`;
    zip.file('ppt/' + filename, bytes);
    const rel = rels.createElementNS(packageRel, 'Relationship');
    rel.setAttribute('Id', id);
    rel.setAttribute('Type', officeRel + '/font');
    rel.setAttribute('Target', filename);
    rels.documentElement.append(rel);
    const embedded = deck.createElementNS(presentation, 'p:embeddedFont');
    const font = deck.createElementNS(presentation, 'p:font');
    font.setAttribute('typeface', family);
    const regular = deck.createElementNS(presentation, 'p:regular');
    regular.setAttributeNS(officeRel, 'r:id', id);
    embedded.append(font, regular);
    if(bold){
      const face=deck.createElementNS(presentation,'p:bold');
      face.setAttributeNS(officeRel,'r:id',id);
      embedded.append(face);
    }
    list.append(embedded);
  });
  const serializer = new XMLSerializer();
  zip.file('ppt/presentation.xml', serializer.serializeToString(deck));
  zip.file('ppt/_rels/presentation.xml.rels', serializer.serializeToString(rels));
  zip.file('[Content_Types].xml', serializer.serializeToString(types));
}
