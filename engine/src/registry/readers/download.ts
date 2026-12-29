import type { Source } from "../format";

const MINUTE = 60_000;
const NAMES: Record<string, RegExp> = {
  pypi: /^[\w.-]+$/,
  crate: /^[\w-]+$/,
  gem: /^[\w.-]+$/,
  cask: /^[\w@.-]+$/,
  github: /^[\w.-]+\/[\w.-]+$/,
};
const VERSION = /^\d+(\.\d+)*[\w.-]*$/;
const HTTPS = /^https:\/\/[\w./%~+:@-]+$/;
const NOT_LINUX = /darwin|mac|osx|apple|windows|win(?:32|64)|\.exe|\.msi|freebsd|netbsd|openbsd|android|illumos|solaris/i;
const NOT_A_PROGRAM = /\.(?:sha\d*(?:sums?)?|md5|sig|asc|pem|sbom|json|txt|rpm|apk|pkg|dmg|AppImage|zsync|sigstore|crt|b3|yaml|yml|zst)$|checksum|sha256sum|\bsrc\b|source|debug/i;
const MACHINES = {
  arm64_linux: /arm64|aarch64/i,
  x86_64_linux: /amd64|x86[_-]64|x64|linux-?64/i,
};
const OTHER_MACHINES = /arm|aarch|amd64|x86|x64|386|i686|riscv|ppc|s390|mips|loong/i;
const LIBC = [/musl/i, /static/i, /gnu/i];

export type Tag = keyof typeof MACHINES;

export interface Download {
  version?: string;
  lines: string[];
}

interface Asset {
  name: string;
  browser_download_url: string;
  digest?: string | null;
}

async function json(url: string): Promise<any> {
  const token = url.startsWith("https://api.github.com/") ? process.env.GITHUB_TOKEN : undefined;
  const response = await fetch(url, { headers: { "User-Agent": "figxit-specs", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, signal: AbortSignal.timeout(MINUTE) });
  if (!response.ok) throw new Error(`${url} answers ${response.status}`);
  return response.json();
}

export function assetFor(assets: Asset[], tag: Tag, pattern?: string): Asset | undefined {
  const linux = assets.filter(({ name }) => (pattern ? new RegExp(pattern).test(name) : !NOT_LINUX.test(name)) && !NOT_A_PROGRAM.test(name));
  const own = linux.filter(({ name }) => MACHINES[tag].test(name));
  const fitting = own.length ? own : linux.filter(({ name }) => pattern !== undefined || (/linux/i.test(name) && !OTHER_MACHINES.test(name)));
  const rank = ({ name }: Asset) => (name.endsWith(".deb") ? 10 : 0) + (LIBC.findIndex((libc) => libc.test(name)) + LIBC.length + 1) % (LIBC.length + 1);
  return fitting.sort((a, b) => rank(a) - rank(b) || a.name.length - b.name.length)[0];
}

export async function downloadOf(tool: string, source: Source, tag: Tag): Promise<Download> {
  const [kind, name] = Object.entries(source.version).find(([kind]) => NAMES[kind]) ?? [];
  if (!kind || !name) return { lines: source.fetch ?? [] };
  if (!NAMES[kind]!.test(name)) throw new Error(`${name} is not a ${kind} name`);
  const found = await latest(kind, name, tool, source, tag);
  if (!found.version || !VERSION.test(found.version)) throw new Error(`${kind} has no version of ${name}`);
  return { version: found.version, lines: source.fetch ?? found.lines };
}

async function latest(kind: string, name: string, tool: string, source: Source, tag: Tag): Promise<Download> {
  if (kind === "pypi") return { version: (await json(`https://pypi.org/pypi/${name}/json`)).info.version, lines: [`uv tool install "${name}==$VERSION"`] };
  if (kind === "gem") return { version: (await json(`https://rubygems.org/api/v1/gems/${name}.json`)).version, lines: [`gem install ${name} --version "$VERSION" --no-document --bindir "$PREFIX/bin"`] };
  if (kind === "cask") return { version: String((await json(`https://formulae.brew.sh/api/cask/${name}.json`)).version).split(",")[0], lines: [] };
  if (kind === "crate") return { version: (await json(`https://crates.io/api/v1/crates/${name}`)).crate.max_stable_version, lines: [`cargo install ${name} --version "$VERSION" --locked --root "$PREFIX"`] };
  const release = await json(`https://api.github.com/repos/${name}/releases/latest`);
  const version = String(release.tag_name).replace(/^\D+/, "");
  if (source.fetch) return { version, lines: [] };
  const asset = assetFor(release.assets, tag, source.asset);
  if (!asset || !HTTPS.test(asset.browser_download_url)) throw new Error(`${name} has no Linux download for ${tag.replace("_linux", "")}`);
  const sum = /^sha256:([0-9a-f]{64})$/.exec(asset.digest ?? "")?.[1] ?? "";
  return { version, lines: [`unpack ${asset.browser_download_url} ${tool} ${sum}`.trim()] };
}

const INSTALLERS: Record<string, string[]> = { pypi: ["uv"], gem: ["ruby"], crate: ["rust"] };
const COMPILED = ["gem", "crate"];

export function installersOf(source: Source): string[] {
  return Object.keys(source.version).flatMap((kind) => INSTALLERS[kind] ?? []);
}

export const UNPACK = String.raw`unpack() {
  mkdir -p "$PREFIX/unpacked/$2"
  cd "$PREFIX/unpacked/$2"
  curl -fsSL --retry 3 --retry-all-errors --proto =https --max-time 900 -o "$TMPDIR/file" "$1"
  if [ $# -gt 2 ]; then echo "$3  $TMPDIR/file" | sha256sum -c --quiet; fi
  case $1 in
    *.tar.*|*.tgz|*.txz|*.tbz) tar -xf "$TMPDIR/file" --no-same-owner ;;
    *.zip) unzip -q "$TMPDIR/file" ;;
    *.deb) dpkg-deb -x "$TMPDIR/file" . ;;
    *.gz) gunzip <"$TMPDIR/file" >"$2" ;;
    *) cp "$TMPDIR/file" "$2" ;;
  esac
  rm "$TMPDIR/file"
  found=$(find "$PWD" -type f -name "$2" ! -ipath '*complet*' -printf '%s %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)
  [ -n "$found" ] || found=$(find "$PWD" -type f \( -name "$2-*" -o -name "$2_*" \) ! -name '*.*sh' ! -name '*.[1-9]' ! -ipath '*complet*' -printf '%s %p\n' | sort -rn | head -n 1 | cut -d' ' -f2-)
  if [ -z "$found" ]; then echo "there is no $2 in $1" >&2; exit 1; fi
  chmod +x "$found"
  ln -sf "$found" "$PREFIX/bin/$2"
  cd "$PREFIX"
}`;

export function packagesFor(source: Source): string[] {
  const compiler = Object.keys(source.version).some((kind) => COMPILED.includes(kind)) ? ["build-essential"] : [];
  return [...new Set([...(source.version.apt ? [source.version.apt] : []), ...compiler, ...(source.packages ?? [])])].sort();
}
