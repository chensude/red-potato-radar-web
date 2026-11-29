import type { AnimationStep, LayerId, TextLayer } from './editable-pptx-export';

const normalize = (value: string) => value.normalize('NFKC').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();

export function classroomSteps(texts: TextLayer[], title: string): AnimationStep[] {
  const heading = normalize(title);
  const lines = texts.flatMap((text, index) => {
    const value = normalize(text.text);
    return value ? [{...text, value, id: `text-${index}` as LayerId}] : [];
  }).sort((a,b) => a.y - b.y || a.x - b.x);
  if (lines.length < 2) return [];

  const titleLine = lines.find(line => heading && (
    line.value === heading || (heading.length >= 4 && line.value.includes(heading))
  )) ?? lines[0];

  const rows: { center: number; height: number; layers: LayerId[] }[] = [];
  for (const line of lines) {
    if (line === titleLine) continue;
    const center = line.y + line.h / 2;
    const previous = rows.at(-1);
    if (previous && (Math.abs(center - previous.center) <= Math.min(line.h, previous.height) * 0.55 || rows.length === 5)) {
      previous.layers.push(line.id);
    } else {
      rows.push({center, height:line.h, layers:[line.id]});
    }
  }
  return rows.map(row => ({effect:'fade', layers:row.layers}));
}
