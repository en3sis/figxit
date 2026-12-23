import { SETTINGS } from "../config";
import { EXTRAS } from "../extras";
import type { Spec } from "../specs";

const ABOUT: Record<string, string> = {
  ui: "List style",
  rows: "List height",
  enter: "What Enter does",
  look: "Plain or a card",
  icons: "Icon set",
  hints: "Footer under the list: keys and count",
  theme: "List colors",
  updates: "How updates arrive",
  panel: "List background",
  preview: "Name preview in zsh",
  history: "Record commands",
  "history-ignore": "Lines never recorded",
  "files-first": "Commands that list files before folders",
  "folders-first": "Commands that list folders before files",
  "popup-theme": "IDE-style look",
  compact: "Smaller IDE-style rows",
  "editor-terminals": "VS Code and Cursor terminals",
  "zed-terminals": "Zed and Herdr terminals",
};

const VALUES: Record<string, Record<string, string>> = {
  rows: { auto: "Up to half the terminal" },
  ui: { inline: "Under the prompt", ide: "Floating at the cursor" },
};

const keyArg: Spec = { name: "key", strict: true, suggestions: Object.keys(SETTINGS).map((name) => ({ name, description: ABOUT[name] ?? "" })) };

const valueArg: Spec = {
  name: "value",
  strict: true,
  generators: {
    custom: async (tokens: string[]) => {
      const key = tokens[tokens.length - 2] ?? "";
      const values: readonly string[] = Object.hasOwn(SETTINGS, key) ? SETTINGS[key as keyof typeof SETTINGS].values : [];
      return values.map((name, index) => ({ name, description: [VALUES[key]?.[name], index === 0 ? "default" : ""].filter(Boolean).join(" · ") }));
    },
  },
};

const extraArg: Spec = { name: "extra", strict: true, suggestions: Object.entries(EXTRAS).map(([name, description]) => ({ name, description })) };

export const figxit: Spec = {
  name: "figxit",
  description: "Autocomplete for the terminal",
  subcommands: [
    {
      name: "setup",
      description: "Set up shells, or open the settings",
      options: [
        { name: ["--shell", "--shells"], description: "Shells to set up, like zsh,bash", args: { name: "shells", suggestions: ["zsh", "bash", "fish", "zsh,bash", "zsh,bash,fish"] } },
        { name: "--ui", description: "List style", args: { name: "ui", strict: true, suggestions: ["inline", "ide"] } },
        { name: "--icons", description: "Icon set", args: { name: "icons", strict: true, suggestions: ["nerd", "unicode", "none", "ascii"] } },
        { name: ["--yes", "-y"], description: "Apply without asking" },
      ],
    },
    {
      name: "config",
      description: "Change settings",
      subcommands: [
        { name: "list", description: "List the settings" },
        { name: "get", description: "Print a setting", args: keyArg },
        { name: "set", description: "Change a setting", args: [keyArg, valueArg] },
      ],
    },
    {
      name: "update",
      description: "Update Figxit",
      options: [{ name: "--check", description: "Print a newer version" }],
    },
    {
      name: "changelog",
      description: "Show what changed",
      options: [{ name: "--all", description: "Show every version" }],
    },
    {
      name: "history",
      description: "Browse the commands you ran",
      subcommands: [
        { name: "list", description: "Print the last commands", args: { name: "count", isOptional: true } },
        { name: "search", description: "Find commands with text", args: { name: "text" } },
        { name: "forget", description: "Delete matching commands", args: { name: "pattern" } },
        { name: "ignore", description: "Delete and never record", args: { name: "pattern" } },
        { name: "import", description: "Import shell and atuin history" },
        { name: "stats", description: "Show counts and top commands" },
        { name: "clear", description: "Delete all history", options: [{ name: "--yes", description: "Clear without asking" }] },
      ],
    },
    { name: "status", description: "Show what is running", options: [{ name: "--json", description: "Print JSON" }] },
    {
      name: "extras",
      description: "Add extra completions",
      subcommands: [
        { name: "add", description: "Download an extra", args: extraArg },
        { name: "remove", description: "Remove an extra", args: extraArg },
      ],
      options: [{ name: "--json", description: "Print JSON" }],
    },
    {
      name: "specs",
      description: "Add, test and update the spec of a tool",
      subcommands: [
        { name: "new", description: "Draft a spec from a tool's package", args: { name: "tool" }, options: [{ name: "--brew", description: "Homebrew formula of the tool", args: { name: "formula" } }, { name: "--npm", description: "npm package of the tool", args: { name: "package" } }] },
        { name: "test", description: "Run the tests of a spec", args: { name: "tool", isOptional: true, isVariadic: true } },
        { name: "update", description: "Read the tool again", args: { name: "tool" } },
        { name: "report", description: "Report a wrong or old spec on GitHub", args: { name: "tool" } },
        { name: "check", description: "Check the files of a spec", args: { name: "tool", isOptional: true, isVariadic: true } },
      ],
    },
    {
      name: "init",
      description: "Print the shell init lines",
      args: { name: "shell", isOptional: true, strict: true, suggestions: ["zsh", "bash", "fish"] },
    },
    { name: "start", description: "Start the engine" },
    { name: "stop", description: "Stop the engine" },
    { name: "access", description: "Allow Accessibility (IDE-style, macOS)" },
    {
      name: "uninstall",
      description: "Remove Figxit",
      options: [
        { name: "--purge", description: "Also delete settings and history" },
        { name: "--yes", description: "Remove without asking" },
      ],
    },
  ],
  options: [
    { name: ["--version", "-v"], description: "Print the version" },
    { name: "--help", description: "Print the commands" },
  ],
};
