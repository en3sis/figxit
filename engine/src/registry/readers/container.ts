import type { Source } from "../format";

const IMAGE = "figxit-specs-reader:2";
const PREFIX = "/home/linuxbrew/.linuxbrew";
const HOME = "/home/reader";
const API = "https://formulae.brew.sh/api/formula";
const BOTTLE = /^https:\/\/ghcr\.io\/v2\/homebrew\/core\/[\w./-]+\/blobs\/sha256:[0-9a-f]{64}$/;
const SHA256 = /^[0-9a-f]{64}$/;
const NAME = /^[\w@.+-]+$/;
const NPM_NAME = /^(@[\w.-]+\/)?[\w.-]+$/;
const MINUTE = 60_000;
const ASK_SECONDS = 10;
const SLOW_SECONDS = 60;
const TIMED_OUT = [124, 137];
const LIFE_SECONDS = 1800;
const MAX_OUTPUT = 4_000_000;
const MAX_PACKAGES = 150;
const REMOVE_TRIES = 25;
const MAX_THREADS = 2048;

const DOCKERFILE = `FROM ubuntu:26.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl libgomp1 patchelf && rm -rf /var/lib/apt/lists/*
RUN useradd --uid 1001 --create-home reader && mkdir -p ${PREFIX} /usr/local/lib && chown -R reader:reader /home/linuxbrew && ln -s ${PREFIX}/lib/docker /usr/local/lib/docker
USER reader
`;

const FETCH = `set -eu
cd ${PREFIX}
mkdir -p Cellar bin lib share
package=$1
shift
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
`;

const PAGE = `for file in ${PREFIX}/share/man/man1/$1.1 ${PREFIX}/lib/node_modules/*/man/man1/$1.1; do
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
}

async function docker(args: string[], options: { input?: string; timeout?: number } = {}): Promise<{ code: number; out: string; error: string }> {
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
      if (size > MAX_OUTPUT) {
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

async function architecture(): Promise<string> {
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
    PATH: `${PREFIX}/bin:/usr/bin:/bin`,
    LC_ALL: "C.UTF-8",
    TERM: "dumb",
    NO_COLOR: "1",
    PAGER: "cat",
    JAVA_HOME: `${PREFIX}/opt/openjdk/libexec`,
    ...Object.fromEntries(["HTTP_PROXY", "HTTPS_PROXY", "FTP_PROXY", "ALL_PROXY", "NO_PROXY"].flatMap((name) => [[name, ""], [name.toLowerCase(), ""]])),
  };
  return [
    ...["--rm", "--user", "1001:1001", "--cap-drop", "ALL", "--security-opt", "no-new-privileges", "--read-only", "--hostname", "localhost"],
    ...["--memory", "2g", "--memory-swap", "2g", "--cpus", "1", "--pids-limit", String(MAX_THREADS)],
    ...["--tmpfs", "/tmp:nosuid,nodev,size=256m", "--tmpfs", `${HOME}:nosuid,nodev,uid=1001,gid=1001,size=256m`],
    ...["--mount", `type=volume,src=${volume},dst=/home/linuxbrew${access === "ro" ? ",readonly" : ""}`],
    ...Object.entries(environment).flatMap(([name, value]) => ["--env", `${name}=${value}`]),
    ...["--workdir", HOME, "--label", "figxit-specs"],
  ];
}

export async function inContainer<T>(tool: string, source: Source, use: (box: Box) => Promise<T>): Promise<T> {
  const tag = await architecture();
  const { brew, npm } = source.version;
  const names = source.install ?? (brew ? [brew] : npm ? ["node"] : []);
  if (names.length === 0) throw new Error(`${tool} needs a Homebrew or npm package under version in source.json`);
  if (npm && !NPM_NAME.test(npm)) throw new Error(`${npm} is not an npm package`);
  const { version, packages } = await bottles(names, source.without ?? [], tag);
  await must("building the reader image", ["build", "--quiet", "--tag", IMAGE, "-"], { input: DOCKERFILE, timeout: 10 * MINUTE });
  const volume = await must("creating a volume", ["volume", "create", "--label", "figxit-specs"]);
  let container = "";
  try {
    await must("fetching the tool", ["run", "--interactive", ...limits(volume, "rw"), IMAGE, "bash", "-s", "--", npm ?? "", ...packages], { input: FETCH, timeout: 20 * MINUTE });
    container = await must("starting the reader", ["run", "--detach", "--network", "none", ...limits(volume, "ro"), IMAGE, "sleep", String(LIFE_SECONDS)]);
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
    const installed = npm ? /"version": "([^"]+)"/.exec((await inside(["cat", `${PREFIX}/lib/node_modules/${npm}/package.json`])).out)?.[1] : undefined;
    const result = await use({
      version: npm ? undefined : version,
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
    });
    const refused = await docker(["exec", container, "cat", "/sys/fs/cgroup/pids.events"]);
    if (/^max [1-9]/m.test(refused.out)) throw new Error(`${tool} needs more than ${MAX_THREADS} threads, so some of its help is missing`);
    return result;
  } finally {
    if (container) await docker(["kill", container]);
    for (let left = REMOVE_TRIES; left > 0 && (await docker(["volume", "rm", volume])).code !== 0; left--) await Bun.sleep(200);
  }
}
