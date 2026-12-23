export const SUBSTRING = 0.4;
export const OTHER_CASE = 0.9;
const WORD_START = /[-_./ ]/;
const FOLDS: Record<string, string> = {
  "\u00b5": "μ", "ß": "ss", "ŉ": "ʼn", "ſ": "s", "\u0345": "ι", "ς": "σ", "ϐ": "β", "ϑ": "θ", "ϕ": "φ", "ϖ": "π", "ϰ": "κ", "ϱ": "ρ", "ϵ": "ε",
  "և": "եւ", "ᲀ": "в", "ᲁ": "д", "ᲂ": "о", "ᲃ": "с", "ᲄ": "т", "ᲅ": "т", "ᲆ": "ъ", "ᲇ": "ѣ", "ᲈ": "ꙋ", "ẚ": "aʾ",
  "ﬀ": "ff", "ﬁ": "fi", "ﬂ": "fl", "ﬃ": "ffi", "ﬄ": "ffl", "ﬅ": "st", "ﬆ": "st", "ﬓ": "մն", "ﬔ": "մե", "ﬕ": "մի", "ﬖ": "վն", "ﬗ": "մխ",
};
const UNFOLDED = new RegExp(`[${Object.keys(FOLDS).join("")}]`, "g");
const DECOMPOSE = /[\u1e9b\u1f80-\u1fff]/;
const ASCII = /^[\x00-\x7f]*$/;

export function fold(name: string): string {
  if (ASCII.test(name)) return name.toLowerCase();
  const lower = name.normalize("NFC").toLowerCase();
  return (DECOMPOSE.test(lower) ? lower.normalize("NFD") : lower).replace(UNFOLDED, (c) => FOLDS[c]!).normalize("NFC");
}

export function matchScore(label: string, prefix: string): number {
  if (prefix === "") return 1;
  const name = ASCII.test(label) ? label : label.normalize("NFC");
  const typed = prefix.normalize("NFC");
  const a = fold(name);
  const b = fold(typed);
  if (a.startsWith(b)) return name.startsWith(typed) ? 1 : OTHER_CASE;
  const coverage = b.length / a.length;
  const at = a.indexOf(b);
  if (at > 0 && WORD_START.test(a[at - 1]!)) return 0.6 + 0.1 * coverage;
  if (at >= 0) return SUBSTRING + 0.1 * coverage;
  let index = 0;
  for (const c of a) {
    if (c === b[index]) index++;
    if (index === b.length) return 0.15 + 0.1 * coverage;
  }
  return 0;
}
