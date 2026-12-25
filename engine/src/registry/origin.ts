export const SPECS_REPO = "en3sis/figxit-specs";
export const SIGNING_KEY = "MCowBQYDK2VwAyEAA5D25Xq+EIOMxj30+MA1d0JcuFobKE4wjZKYnsWBQso=";
export const SPECS_FILE = "figxit-specs";

export function separateName(file: string, tool: string): string {
  return `${file}-${tool}`;
}

export function downloadUrl(tool?: string): string {
  const url = process.env.FIGXIT_SPECS_URL ?? `https://github.com/${SPECS_REPO}/releases/latest/download/${SPECS_FILE}`;
  return tool ? separateName(url, tool) : url;
}
