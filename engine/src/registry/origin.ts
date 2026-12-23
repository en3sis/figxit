export const SPECS_REPO = "en3sis/figxit-specs";
export const SIGNING_KEY = "";
export const SPECS_FILE = "figxit-specs";

export function downloadUrl(): string {
  return process.env.FIGXIT_SPECS_URL ?? `https://github.com/${SPECS_REPO}/releases/latest/download/${SPECS_FILE}`;
}
