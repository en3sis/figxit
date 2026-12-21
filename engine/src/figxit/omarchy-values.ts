import { readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { escapePath } from "../generators";
import type { Spec } from "../specs";

type Run = (input: unknown) => Promise<{ stdout: string; status: number }>;
type Env = Record<string, string | undefined>;
type Rows = (run: Run, env: Env, tokens: string[]) => Promise<Spec[]> | Spec[];

export interface Known {
  agents: string[];
  agentClis: string[];
  agentUsage: string[];
  cameraControls: string[];
  dictation: string[];
  harnesses: string[];
}

interface Source {
  value: RegExp;
  route?: RegExp;
  spec: (known: Known) => Spec;
}

const SLOW_MS = 60_000;

function omarchyPath(env: Env): string {
  return env.OMARCHY_PATH || "/usr/share/omarchy";
}

function row(name: string, description?: string): Spec {
  const escaped = escapePath(name);
  return { name, description, ...(escaped === name ? {} : { insertValue: `${escaped} ` }) };
}

function generated(rows: Rows, ttl?: number): () => Spec {
  const generator: Spec = {
    custom: async (tokens: string[], run: Run, context: { environmentVariables: Env }) => rows(run, context.environmentVariables, tokens),
    ...(ttl ? { cache: { ttl } } : {}),
  };
  return () => ({ generators: generator });
}

async function lines(run: Run, command: string, ...args: string[]): Promise<string[]> {
  const { stdout, status } = await run({ command, args });
  return status === 0 ? stdout.split("\n").filter((line) => line.trim() !== "") : [];
}

async function json(run: Run, command: string, ...args: string[]): Promise<any> {
  const { stdout, status } = await run({ command, args });
  if (status !== 0) return [];
  try {
    return JSON.parse(stdout) ?? [];
  } catch {
    return [];
  }
}

function entries(dir: string, foldersOnly = false): string[] {
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((entry) => !foldersOnly || entry.isDirectory() || entry.isSymbolicLink())
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

function read(file: string): string {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
}

function unique(names: string[]): Spec[] {
  return [...new Set(names)].map((name) => row(name));
}

function listed(command: string, ...args: string[]): () => Spec {
  return generated(async (run) => (await lines(run, command, ...args)).map((name) => row(name)));
}

function owned(folder: string): () => Spec {
  return generated(() => unique(entries(join(homedir(), folder), true)));
}

interface Plugin {
  id: string;
  name: string;
  kinds: string[];
  enabled: boolean;
  canDisable: boolean;
  firstParty: boolean;
}

function plugins(keep: (plugin: Plugin) => boolean): () => Spec {
  return generated(async (run) => (await json(run, "omarchy-plugin-list", "--json")).filter(keep).map((plugin: Plugin) => row(plugin.id, plugin.name)));
}

function monitors(): () => Spec {
  return generated(async (run) => (await json(run, "hyprctl", "monitors", "-j")).map((monitor: Spec) => row(monitor.name, monitor.description)));
}

function networks(...args: string[]): () => Spec {
  return generated(async (run) => unique((await json(run, "omarchy-network-wifi", "list", ...args, "--json")).map((network: Spec) => network.ssid ?? network.name).filter(Boolean)));
}

function interfaces(kind: "wireless" | "wired"): string[] {
  const root = "/sys/class/net";
  return entries(root).filter((name) => name !== "lo" && entries(join(root, name)).includes("wireless") === (kind === "wireless"));
}

async function ethernetProfiles(run: Run): Promise<Spec[]> {
  return (await json(run, "omarchy-network-ethernet", "list", "--json")).map((profile: Spec) => row(profile.name, profile.interface));
}

async function accounts(run: Run, tokens: string[]): Promise<Spec[]> {
  const providers = await json(run, "omarchy-agent-account-list", "--json");
  const chosen = providers.filter((provider: Spec) => tokens.includes(provider.provider));
  return (chosen.length ? chosen : providers).flatMap((provider: Spec) =>
    provider.accounts.map((account: Spec) => row(account.id, chosen.length ? account.label : provider.name)),
  );
}

function launchers(pattern: RegExp): () => Spec {
  const dir = join(homedir(), ".local/share/applications");
  return generated(() =>
    unique(
      entries(dir)
        .filter((file) => file.endsWith(".desktop") && pattern.test(read(join(dir, file))))
        .map((file) => file.slice(0, -".desktop".length)),
    ),
  );
}

function desktopIds(env: Env): Spec[] {
  const roots = [join(homedir(), ".local/share"), ...(env.XDG_DATA_DIRS || "/usr/local/share:/usr/share").split(":")];
  const files = roots.flatMap((root) => entries(join(root, "applications")));
  return unique(files.filter((file) => file.endsWith(".desktop")).map((file) => file.slice(0, -".desktop".length)));
}

function hooks(env: Env): Spec[] {
  const roots = [join(homedir(), ".config/omarchy/hooks"), join(omarchyPath(env), "config/omarchy/hooks")];
  return unique(roots.flatMap((root) => entries(root)).map((name) => name.replace(/\.d$/, "")));
}

function menuRoutes(env: Env): Spec[] {
  const text = read(join(omarchyPath(env), "default/omarchy/omarchy-menu.jsonc"));
  return [...text.matchAll(/^\s*"([\w.-]+)":\s*\{(?:.*?"label":\s*"([^"]*)")?/gm)].map(([, id, label]) => row(id!, label));
}

function shippedConfigs(env: Env): Spec[] {
  const root = join(omarchyPath(env), "config");
  try {
    return readdirSync(root, { recursive: true, withFileTypes: true })
      .filter((entry) => entry.isFile())
      .map((entry) => row(join(entry.parentPath, entry.name).slice(root.length + 1)))
      .sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

const themes = listed("omarchy-theme-list", "--folders");
const languages = generated(async (run) =>
  (await lines(run, "omarchy-language", "list")).map((line) => {
    const [name, code, english] = line.split("\t");
    return row(code ?? name!, english ?? name);
  }),
);
const regions = generated(async (run) =>
  (await lines(run, "omarchy-region-formats", "list")).map((line) => {
    const [code, name] = line.split("\t");
    return row(code!, name);
  }),
);
const recipes = generated(
  async (run) => (await json(run, "omarchy-models", "list", "--json")).map((recipe: Spec) => row(recipe.id, [recipe.name, recipe.kind].filter(Boolean).join(", "))),
  SLOW_MS,
);
const tailnet = generated(async (run) =>
  Object.values<Spec>((await json(run, "tailscale", "status", "--json")).Peer ?? {}).map((peer) => row(peer.HostName, peer.OS)),
);
const available = generated(async (run) => (await lines(run, "pacman", "-Slq")).map((name) => row(name)), SLOW_MS);
const installed = listed("pacman", "-Qq");
const drives = generated(async (run) =>
  (await lines(run, "lsblk", "-dnpo", "NAME,SIZE,MODEL")).map((line) => {
    const [name, ...about] = line.trim().split(/\s+/);
    return row(name!, about.join(" "));
  }),
);
const windows = generated(async (run) => unique((await json(run, "hyprctl", "clients", "-j")).map((client: Spec) => client.class).filter(Boolean)));
const games = generated((_run, env) => unique([join(omarchyPath(env), "default/games/vibes"), join(homedir(), "Games/vibes")].flatMap((dir) => entries(dir, true))));
const suggestions = (names: string[]) => ({ suggestions: names });
const widget = plugins((plugin) => plugin.kinds.includes("bar-widget"));

const SOURCES: Source[] = [
  { value: /^(--theme name|--theme dir|theme-name)$/, route: /^(?!theme remove)/, spec: themes },
  { value: /^theme-name$/, spec: owned(".config/omarchy/themes") },
  { value: /^font-name$/, spec: listed("omarchy-font-list") },
  { value: /^icon-set-name$/, route: /^icons remove/, spec: owned(".config/omarchy/icons") },
  { value: /^icon-set-name$/, spec: listed("omarchy-icons-list") },
  { value: /^kernel$/, spec: listed("omarchy-kernel", "list") },
  { value: /^code$/, route: /^region/, spec: regions },
  { value: /^(--language )?code$/, route: /^(language|agent|locale)/, spec: languages },
  { value: /^(--local-model )?(recipe|model)$/, route: /^(models|local|agent)/, spec: recipes },
  { value: /^agent$/, route: /^(install|remove) ai cli/, spec: (known) => suggestions(known.agentClis) },
  { value: /^(--except )?agent$/, route: /^agent usage/, spec: (known) => suggestions(known.agentUsage) },
  { value: /^--agent |^agent$/, spec: (known) => suggestions(known.agents) },
  { value: /^control$/, route: /^camera/, spec: (known) => suggestions(known.cameraControls) },
  { value: /^key=value$/, route: /^camera/, spec: (known) => ({ suggestions: known.cameraControls.map((name) => ({ name: `${name}=`, insertValue: `${name}=` })) }) },
  { value: /^harness$/, spec: (known) => suggestions(known.harnesses) },
  { value: /^backend$/, route: /dictation/, spec: (known) => suggestions(known.dictation) },
  { value: /^account$|^--reauth /, route: /^agent account/, spec: generated((run, _env, tokens) => accounts(run, tokens)) },
  { value: /^id$/, route: /^bar use/, spec: plugins((plugin) => plugin.kinds.includes("bar")) },
  { value: /^(--before |--after )?id$/, route: /^bar/, spec: widget },
  { value: /^--(before|after) /, route: /^plugin/, spec: widget },
  { value: /^id$/, route: /^plugin enable/, spec: plugins((plugin) => !plugin.enabled) },
  { value: /^id$/, route: /^plugin disable/, spec: plugins((plugin) => plugin.enabled && plugin.canDisable) },
  { value: /^id$/, route: /^plugin/, spec: plugins((plugin) => !plugin.firstParty) },
  { value: /^source-id$/, spec: plugins((plugin) => plugin.firstParty) },
  { value: /^placement$|section$/, route: /^(bar|plugin)/, spec: () => suggestions(["left", "centerBegin", "center", "centerEnd", "tray", "right"]) },
  { value: /^--monitor |^monitor$|^OUTPUT$/, spec: monitors() },
  { value: /^(device|address)$/, route: /^bluetooth/, spec: generated(async (run) =>
    (await lines(run, "bluetoothctl", "devices")).flatMap((line) => {
      const [, address, name] = /^Device (\S+) (.*)$/.exec(line) ?? [];
      return address ? [row(address, name)] : [];
    })) },
  { value: /^ssid$/, route: /wifi forget/, spec: networks("--known") },
  { value: /^ssid$/, spec: networks() },
  { value: /interface$|^--interface /, route: /^network (wifi|password|qr)/, spec: generated(() => unique(interfaces("wireless"))) },
  { value: /^(interface|profile)$/, route: /^network ethernet forget/, spec: generated(ethernetProfiles) },
  { value: /^interface$/, route: /^network ethernet/, spec: generated(async (run) => [...unique(interfaces("wired")), ...(await ethernetProfiles(run))]) },
  { value: /^(machine|host|peer)$/, spec: tailnet },
  { value: /^packages$/, route: /^pkg (drop|present|missing)/, spec: installed },
  { value: /^packages?$/, route: /^(pkg add|install)/, spec: available },
  { value: /^game$/, route: /^games vibes remove/, spec: owned("Games/vibes") },
  { value: /^game$/, spec: games },
  { value: /^core$/, spec: generated(async (run) =>
    (await lines(run, "omarchy-games-retro-cores")).map((line) => {
      const [, name, id] = /^(.*) \((.*)\)$/.exec(line) ?? [];
      return row(id ?? line, name);
    })) },
  { value: /^flag-name$/, route: /^hyprland/, spec: generated((_run, env) =>
    unique(entries(join(omarchyPath(env), "default/hypr/toggles")).map((file) => file.replace(/\.lua$/, "")))) },
  { value: /^flag-name$/, spec: generated(() => unique(entries(join(homedir(), ".local/state/omarchy/toggles")).filter((name) => name !== "hypr"))) },
  { value: /^(name|type)$/, route: /^hook/, spec: generated((_run, env) => hooks(env)) },
  { value: /^check$/, route: /^rollcall/, spec: generated(async (run) =>
    (await lines(run, "omarchy-rollcall", "--list")).map((line) => {
      const [name, about] = line.split(/\s{2,}/);
      return row(name!, about);
    })) },
  { value: /^config-path$/, spec: generated((_run, env) => shippedConfigs(env)) },
  { value: /^desktop-id$/, route: /^dock unpin/, spec: listed("omarchy-dock", "pinned") },
  { value: /^desktop-id$/, spec: generated((_run, env) => desktopIds(env)) },
  { value: /^name$/, route: /^webapp remove/, spec: launchers(/^Exec=.*(omarchy-launch-webapp|omarchy-webapp-handler)/m) },
  { value: /^name$/, route: /^tui remove/, spec: launchers(/^Exec=.*(\$TERMINAL|xdg-terminal-exec).*-e/m) },
  { value: /^(app-name|application-name|window-pattern)$/, spec: windows },
  { value: /^drive$/, spec: drives },
  { value: /^route$/, route: /^menu/, spec: generated((_run, env) => menuRoutes(env)) },
  { value: /^sink-name$/, spec: generated(async (run) => (await lines(run, "pactl", "list", "short", "sinks")).map((line) => row(line.split("\t")[1]!))) },
  { value: /^source-name$/, spec: generated(async (run) => (await lines(run, "pactl", "list", "short", "sources")).map((line) => row(line.split("\t")[1]!))) },
  { value: /(^|[ -])(dir|directory|folder|checkout)$/, spec: () => ({ template: "folders" }) },
  { value: /(^|[ -])(files?|path|path-to-(media|game)|image|input|location)$/i, route: /^(?!hw|update)/, spec: () => ({ template: "filepaths" }) },
];

export function valuesFor(names: string[], route: string, option: string | undefined, known: Known): Spec {
  const spec: Spec = {};
  for (const name of names) {
    const key = option ? `${option} ${name}` : name;
    const source = SOURCES.find((entry) => entry.value.test(key) && (entry.route?.test(route) ?? true));
    if (!source) continue;
    const { suggestions: more, generators, template } = source.spec(known);
    if (more) spec.suggestions = [...(spec.suggestions ?? []), ...more];
    if (generators) spec.generators = [...new Set([...(spec.generators ?? []), generators])];
    if (template) spec.template = template;
  }
  return spec;
}
