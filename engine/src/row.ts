export interface Candidate {
  label: string;
  detail: string;
  score: number;
  icon?: string;
  tint?: string;
  insert?: string;
  aliases?: string[];
  pick?: boolean;
  hold?: boolean;
  run?: boolean;
  likely?: boolean;
  matched?: boolean;
  download?: string;
  group?: string;
}

export function typedAt(label: string, typed: string | undefined): Set<number> {
  const found = new Set<number>();
  if (!typed) return found;
  const chars = [...label.toLowerCase()];
  const want = [...typed.toLowerCase()];
  const text = chars.join("");
  const start = text.indexOf(want.join(""));
  if (start >= 0) {
    const from = [...text.slice(0, start)].length;
    for (let at = 0; at < want.length; at++) found.add(from + at);
    return found;
  }
  let next = 0;
  for (let at = 0; at < chars.length && next < want.length; at++) {
    if (chars[at] === want[next]) {
      found.add(at);
      next++;
    }
  }
  return next === want.length ? found : new Set();
}
