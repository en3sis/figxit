import type { Source } from "../format";
import { downloadOf, installersOf, packagesFor, UNPACK, type Tag } from "./download";

const IMAGE = "figxit-specs-reader:3";
const PREFIX = "/home/linuxbrew/.linuxbrew";
const HOME = "/home/reader";
const API = "https://formulae.brew.sh/api/formula";
const BOTTLE = /^https:\/\/ghcr\.io\/v2\/homebrew\/core\/[\w./-]+\/blobs\/sha256:[0-9a-f]{64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[\w@.+-]+$/;
const NPM_NAME = /^(@[\w.-]+\/)?[\w.-]+$/;
const APT_NAME = /^[a-z0-9][a-z0-9+.-]*$/;
const MINUTE = 60_000;
const ASK_SECONDS = 10;
const SLOW_SECONDS = 60;
const TIMED_OUT = [124, 137];
const LIFE_SECONDS = 2700;
const MAX_OUTPUT = 4_000_000;
const MAX_TABLE = 100_000_000;
const TABLE_SECONDS = 900;
const MAX_PACKAGES = 150;
const REMOVE_TRIES = 25;
const MAX_THREADS = 2048;

const DOCKERFILE = `FROM ubuntu:26.04
RUN apt-get update && apt-get install -y --no-install-recommends bzip2 ca-certificates curl libgomp1 patchelf unzip xz-utils && rm -rf /var/lib/apt/lists/*
RUN useradd --uid 1001 --create-home reader && mkdir -p ${PREFIX} /usr/local/lib && chown -R reader:reader /home/linuxbrew && ln -s ${PREFIX}/lib/docker /usr/local/lib/docker
USER reader
`;

const withPackages = (image: string, packages: string[]) => `FROM ${image}
USER root
RUN rm -f /etc/dpkg/dpkg.cfg.d/excludes && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ${packages.join(" ")} && rm -rf /var/lib/apt/lists/*
USER reader
`;

export function debianVersion(text: string): string | undefined {
  return /^(?:\d+:)?(\d+(?:\.\d+)*)/.exec(text.trim())?.[1];
}

const FETCH = `set -eu
cd ${PREFIX}
mkdir -p Cellar bin lib share
package=$1
lines=$2
export PREFIX=${PREFIX} VERSION=$3 ARCH=$4
shift 4
for item; do
  url=\${item%=*}
  sum=\${item##*=}
  curl -fsSL --retry 3 --retry-all-errors --proto =https --max-time 600 --max-filesize 1000000000 -H 'Authorization: Bearer QQ==' -o bottle "$url"
  echo "$sum  bottle" | sha256sum -c --quiet
  tar -xzf bottle -C Cellar
  rm bottle
done
chmod -R u+w Cellar
grep -rIlZ '@@HOMEBREW_' Cellar | xargs -0r sed -i 's|@@HOMEBREW_PREFIX@@|${PREFIX}|g; s|@@HOMEBREW_CELLAR@@|${PREFIX}/Cellar|g; s|@@HOMEBREW_PERL@@|/usr/bin/perl|g; s|@@HOMEBREW_JAVA@@|${PREFIX}/opt/openjdk/libexec|g'
loader=$(ls /lib/ld-linux-*.so.* /lib64/ld-linux-*.so.* 2>/dev/null | head -n 1)
grep -rlZ '@@HOMEBREW_PREFIX@@' Cellar | while IFS= read -r -d '' file; do
  if patchelf --print-interpreter "$file" >/dev/null 2>&1; then patchelf --set-interpreter "$loader" "$file"; fi
  if path=$(patchelf --print-rpath "$file" 2>/dev/null) && [ -n "$path" ]; then
    patchelf --set-rpath "$(echo "$path" | sed 's|@@HOMEBREW_PREFIX@@|${PREFIX}|g; s|@@HOMEBREW_CELLAR@@|${PREFIX}/Cellar|g')" "$file"
  fi
done
mkdir -p opt
ln -sfn "$loader" lib/ld.so
for keg in Cellar/*/*; do
  name=\${keg#Cellar/}
  ln -sfn "../$keg" "opt/\${name%%/*}"
  case $name in openjdk@*) [ -e opt/openjdk ] || ln -s "../$keg" opt/openjdk ;; esac
  for part in bin lib share; do
    if [ -d "$keg/$part" ]; then cp -rsf "${PREFIX}/$keg/$part/." "$part/"; fi
  done
  if [ -d "$keg/sbin" ]; then cp -rsf "${PREFIX}/$keg/sbin/." bin/; fi
  if [ -d "$keg/libexec/gnubin" ]; then cp -rsf "${PREFIX}/$keg/libexec/gnubin/." bin/; fi
done
if [ -n "$package" ]; then SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt npm install --global --force --ignore-scripts --no-audit --no-fund --cache ${PREFIX}/.npm-cache --prefix ${PREFIX} "$package@latest" >&2; rm -rf ${PREFIX}/.npm-cache; fi
if [ -n "$lines" ]; then
  export HOME=$PREFIX/.home TMPDIR=$PREFIX/.tmp SSL_CERT_FILE=/etc/ssl/certs/ca-certificates.crt
  export UV_TOOL_DIR=$PREFIX/uv UV_TOOL_BIN_DIR=$PREFIX/bin UV_PYTHON_INSTALL_DIR=$PREFIX/python UV_CACHE_DIR=$TMPDIR/uv UV_LINK_MODE=copy UV_PYTHON=3.13 UV_PYTHON_PREFERENCE=managed
  export GEM_HOME=$PREFIX/gems GOBIN=$PREFIX/bin GOPATH=$TMPDIR/go GOCACHE=$TMPDIR/go-build CGO_ENABLED=0
  mkdir -p "$HOME" "$TMPDIR"
  bash -euo pipefail -c "$lines" >&2
  chmod -R u+w "$TMPDIR"
  rm -rf "$TMPDIR"
fi
`;

const PROJECT = `if [ -d ${PREFIX}/project ]; then find ${PREFIX}/project -mindepth 1 -maxdepth 1 -exec ln -s {} . ";"; fi`;

const PAGE = `for file in ${PREFIX}/share/man/man1/$1.1 ${PREFIX}/lib/node_modules/*/man/man1/$1.1 /usr/share/man/man1/$1.1 /usr/share/man/man8/$1.8; do
  if [ -f "$file" ]; then exec cat "$file"; fi
  if [ -f "$file.gz" ]; then exec zcat "$file.gz"; fi
done`;

interface Formula {
  versions?: { stable?: string };
  dependencies?: string[];
  uses_from_macos?: (string | Record<string, unknown>)[];
  bottle?: { stable?: { files?: Record<string, { url: string; sha256: string }> } };
  variations?: Record<string, { dependencies?: string[]; uses_from_macos?: (string | Record<string, unknown>)[] }>;
}

export interface Box {
  version?: string;
  installed?: string;
  ask: (args: string[]) => Promise<string>;
  page: (name: string) => Promise<string>;
  contains: (text: string) => Promise<boolean>;
  script?: (python: string, text: string) => Promise<string>;
}

async function docker(args: string[], options: { input?: string; timeout?: number; most?: number } = {}): Promise<{ code: number; out: string; error: string }> {
  const proc = Bun.spawn(["docker", ...args], {
    stdin: options.input === undefined ? "ignore" : new Blob([options.input]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: options.timeout ?? MINUTE,
    killSignal: "SIGKILL",
  });
  const capped = async (stream: ReadableStream<Uint8Array>) => {
    const parts: Uint8Array[] = [];
    let size = 0;
    for await (const part of stream) {
      size += part.length;
      if (size > (options.most ?? MAX_OUTPUT)) {
        proc.kill("SIGKILL");
        return "";
      }
      parts.push(part);
    }
    return Buffer.concat(parts).toString();
  };
  const [out, error] = await Promise.all([capped(proc.stdout), capped(proc.stderr)]);
  return { code: await proc.exited, out, error };
}

async function must(what: string, args: string[], options?: { input?: string; timeout?: number }): Promise<string> {
  const { code, out, error } = await docker(args, options);
  if (code !== 0) throw new Error(`${what} failed: ${error.trim().split("\n").findLast((line) => line && !line.startsWith("Run 'docker"))?.slice(0, 200) || `exit ${code}`}`);
  return out.trim();
}

async function architecture(): Promise<Tag> {
  const { code, out } = Bun.which("docker") ? await docker(["info", "--format", "{{.OSType}}/{{.Architecture}}"]) : { code: 1, out: "" };
  if (code !== 0) throw new Error("tools are read only inside a container. Start Docker and try again");
  return /arm64|aarch64/.test(out) ? "arm64_linux" : "x86_64_linux";
}

async function bottles(names: string[], without: string[], tag: string): Promise<{ version?: string; packages: string[] }> {
  const found = new Map<string, string>();
  let version: string | undefined;
  const left = [...names];
  const spare = new Set<string>();
  for (let name = left.shift(); name !== undefined; name = left.shift()) {
    if (found.has(name) || without.includes(name)) continue;
    if (!NAME.test(name) || found.size >= MAX_PACKAGES) throw new Error(`can't fetch ${names[0]}`);
    const response = await fetch(`${API}/${encodeURIComponent(name)}.json`, { signal: AbortSignal.timeout(MINUTE) });
    if (response.status === 404 && spare.has(name)) continue;
    if (!response.ok) throw new Error(`Homebrew has no formula ${name}. Name the package with --brew or --npm`);
    const formula = (await response.json()) as Formula;
    version ??= formula.versions?.stable;
    const files = formula.bottle?.stable?.files;
    const file = files?.[tag] ?? files?.all;
    if (!file || !BOTTLE.test(file.url) || !SHA256.test(file.sha256)) throw new Error(`Homebrew has no Linux build of ${name}`);
    found.set(name, `${file.url}=${file.sha256}`);
    const variation = formula.variations?.[tag];
    const system = (variation?.uses_from_macos ?? formula.uses_from_macos ?? []).filter((entry) => typeof entry === "string");
    for (const entry of system) spare.add(entry);
    left.push(...(variation?.dependencies ?? formula.dependencies ?? []), ...system);
  }
  return { version, packages: [...found.values()] };
}

export function limits(volume: string, access: "rw" | "ro"): string[] {
  const environment = {
    HOME,
    PATH: `${PREFIX}/bin:/usr/bin:/bin:/usr/sbin:/sbin`,
    GEM_PATH: `${PREFIX}/gems`,
    LC_ALL: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    npm_config_user_agent: "npm/11.0.0 node/v24.0.0 linux arm64 workspaces/false",
    PAGER: "cat",
    THOR_COLUMNS: "400",
    JAVA_HOME: `${PREFIX}/opt/openjdk/libexec`,
    ...Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap((name) => [[name, ""], [name.toLowerCase(), ""]])),
  };
  return [
    ...["--rm", "--user", "1001:1001", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--hostname", "localhost"],
    ...["--memory", access === "rw" ? "4g" : "2g", "--memory-swap", access === "rw" ? "4g" : "2g", "--cpus", "1", "--pids-limit", String(MAX_THREADS)],
    ...["--tmpfs", "/tmp:nosuid,nodev,size=256m", "--tmpfs", `${HOME}:nosuid,nodev,uid=1001,gid=1001,size=256m`],
    ...["--mount", `type=volume,src=${volume},dst=/home/linuxbrew${access === "ro" ? ",readonly" : ""}`],
    ...Object.entries(environment).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    ...["--workdir", HOME, "--label", "figxit-specs"],
  ];
}

async function imageFor(source: Source, platform: string[], machine: string): Promise<string> {
  const packages = packagesFor(source);
  const wrong = packages.find((name) => !APT_NAME.test(name));
  if (wrong) throw new Error(`${wrong} is not an Ubuntu package`);
  const base = platform.length ? `${IMAGE}-${machine}` : IMAGE;
  await must("building the reader image", ["build", "--quiet", ...platform, "--tag", base, "-"], { input: DOCKERFILE, timeout: 10 * MINUTE });
  if (packages.length === 0) return base;
  const image = `${base}-${Bun.hash(packages.join(" ")).toString(36)}`;
  await must("installing Ubuntu packages", ["build", "--quiet", ...platform, "--tag", image, "-"], { input: withPackages(base, packages), timeout: 15 * MINUTE });
  return image;
}

export async function inContainer<T>(tool: string, source: Source, use: (box: Box) => Promise<T>): Promise<T> {
  const own = await architecture();
  const tag: Tag = source.arch ? `${source.arch}_linux` : own;
  const platform = tag === own ? [] : ["--platform", "linux/amd64"];
  const { apt, brew, npm } = source.version;
  if (npm && !NPM_NAME.test(npm)) throw new Error(`${npm} is not an npm package`);
  const download = await downloadOf(tool, source, tag);
  const names = source.install ?? [...(brew ? [brew] : npm ? ["node"] : []), ...installersOf(source)];
  if (names.length === 0 && !apt && download.lines.length === 0) throw new Error(`${tool} needs a package under version in source.json`);
  const { version, packages } = names.length ? await bottles(names, source.without ?? [], tag) : { version: undefined, packages: [] };
  const image = await imageFor(source, platform, tag);
  const volume = await must("creating a volume", ["volume", "create", "--label", "figxit-specs"]);
  let container = "";
  try {
    await must("fetching the tool", ["run", "--interactive", ...platform, ...limits(volume, "rw"), image, "bash", "-s", "--", npm ?? "", download.lines.length ? [UNPACK, ...download.lines].join("\n") : "", download.version ?? "", tag === "arm64_linux" ? "arm64" : "amd64", ...packages], { input: FETCH, timeout: 20 * MINUTE });
    container = await must("starting the reader", ["run", "--detach", "--network", "none", ...platform, ...limits(volume, "ro"), image, "sleep", String(LIFE_SECONDS)]);
    const within = (seconds: number, args: string[]) => docker(["exec", container, "timeout", "--signal", "KILL", String(seconds), ...args], { timeout: 3 * seconds * 1000 });
    let alone: Promise<unknown> = Promise.resolve();
    const unanswered = (answer: { code: number; out: string }) => TIMED_OUT.includes(answer.code) && !answer.out.trim();
    const inside = async (args: string[]) => {
      const first = await within(ASK_SECONDS, args);
      if (!unanswered(first)) return first;
      const slow = alone.then(() => within(SLOW_SECONDS, args));
      alone = slow.catch(() => undefined);
      return slow;
    };
    if (download.lines.length) await inside(["sh", "-c", PROJECT]);
    const packaged = apt ? debianVersion((await inside(["dpkg-query", "--show", "--showformat", "${Version}", apt])).out) : undefined;
    const installed = npm ? /"version": "([^"]+)"/.exec((await inside(["cat", `${PREFIX}/lib/node_modules/${npm}/package.json`])).out)?.[1] : undefined;
    const result = await use({
      version: packaged ?? download.version ?? (brew ? version : undefined),
      installed,
      ask: async (args) => {
        const { code, out, error } = await inside([tool, ...args]);
        if (unanswered({ code, out })) {
          console.error(`${[tool, ...args].join(" ")} did not answer`);
          return "";
        }
        return (out.trim() ? out : error).replaceAll(HOME, "~");
      },
      page: async (name) => (await inside(["sh", "-c", PAGE, "sh", name])).out,
      contains: async (text) => (await inside(["sh", "-c", 'grep -qF -- "$2" "$(readlink -f "$(command -v "$1")")"', "sh", tool, text])).code === 0,
      script: async (python, text) => {
        const { code, out, error } = await docker(["exec", "--interactive", "--env", `PREFIX=${PREFIX}`, "--env", `EXTENSIONS=${PREFIX}/extensions`, container, "timeout", "--signal", "KILL", String(TABLE_SECONDS), "sh", "-c", `exec ${python} -`], { input: text, timeout: 2 * TABLE_SECONDS * 1000, most: MAX_TABLE });
        if (code !== 0 || !out) throw new Error(`the commands of ${tool} could not be read: ${error.trim().split("\n").at(-1)?.slice(0, 200) || `exit ${code}`}`);
        return out.replaceAll(HOME, "~");
      },
    });
    const refused = await docker(["exec", container, "cat", "/sys/fs/cgroup/pids.events"]);
    if (/^max [1-9]/m.test(refused.out)) throw new Error(`${tool} needs more than ${MAX_THREADS} threads, so some of its help is missing`);
    return result;
  } finally {
    if (container) await docker(["kill", container]);
    for (let left = REMOVE_TRIES; left > 0 && (await docker(["volume", "rm", volume])).code !== 0; left--) await Bun.sleep(200);
  }
}
