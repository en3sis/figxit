import { SETTINGS } from "../config";
import { EXTRAS } from "../extras";
import type { Spec } from "../specs";

const ABOUT: Record<string, string> = {
  ui: "Style of the list: inline or popup",
  rows: "Most rows the inline list shows, 1 to 20",
  enter: "What Enter does with a selected row",
  icons: "Row icons and footer keys",
  hints: "Key hints under the inline list",
  badge: "Logo and FIGXIT before the count under the inline list",
  theme: "Colors of the inline list",
  updates: "Notify about updates, or install them",
  panel: "Tinted background behind the inline list",
  preview: "Rest of the selected name after the cursor, in zsh",
  history: "Record the commands you run",
  "history-ignore": "Commands that history never records",
  "popup-theme": "Look of the IDE-style list",
  compact: "Smaller IDE-style rows",
  "editor-terminals": "Find the terminal in VS Code, Cursor and other Electron apps",
  "zed-terminals": "Find the cursor in Zed and Herdr.app",
};

const keyArg: Spec = { name: "key", suggestions: Object.keys(SETTINGS).map((name) => ({ name, description: ABOUT[name] ?? "" })) };

const valueArg: Spec = {
  name: "value",
  generators: {
    custom: async (tokens: string[]) => {
      const key = tokens[tokens.length - 2] ?? "";
      const values: readonly string[] = Object.hasOwn(SETTINGS, key) ? SETTINGS[key as keyof typeof SETTINGS].values : [];
      return values.map((name, index) => ({ name, description: index === 0 ? "default" : "value" }));
    },
  },
};

const extraArg: Spec = { name: "extra", suggestions: Object.entries(EXTRAS).map(([name, description]) => ({ name, description })) };

export const figxit: Spec = {
  name: "figxit",
  description: "Autocomplete for the terminal",
  subcommands: [
    {
      name: "setup",
      description: "Set up your shells and pick how the list looks",
      options: [
        { name: ["--shell", "--shells"], description: "Shells to set up, like zsh,bash", args: { name: "shells", suggestions: ["zsh", "bash", "fish", "zsh,bash", "zsh,bash,fish"] } },
        { name: "--ui", description: "How the list looks", args: { name: "ui", suggestions: ["inline", "popup"] } },
        { name: "--icons", description: "Icon set", args: { name: "icons", suggestions: ["auto", "unicode", "nerd", "ascii"] } },
        { name: ["--yes", "-y"], description: "Apply without asking" },
      ],
    },
    {
      name: "config",
      description: "List, read or change the settings",
      subcommands: [
        { name: "list", description: "List the settings" },
        { name: "get", description: "Print one setting", args: keyArg },
        { name: "set", description: "Change one setting", args: [keyArg, valueArg] },
      ],
    },
    {
      name: "update",
      description: "Update Figxit, the IDE-style app included",
      options: [{ name: "--check", description: "Print the newer version, if there is one" }],
    },
    {
      name: "history",
      description: "The commands you ran",
      subcommands: [
        { name: "list", description: "The last commands", args: { name: "count", isOptional: true } },
        { name: "search", description: "Commands that contain the text", args: { name: "text" } },
        { name: "forget", description: "Remove commands that match a pattern, like 'vault *'", args: { name: "pattern" } },
        { name: "import", description: "Import the shell and atuin history again" },
        { name: "stats", description: "How many commands, and the most used" },
        { name: "clear", description: "Remove all history", options: [{ name: "--yes", description: "Clear without asking" }] },
      ],
    },
    { name: "doctor", description: "Check the installation", options: [{ name: "--json", description: "Print the result as JSON" }] },
    {
      name: "extras",
      description: "List the extra completions you can download",
      subcommands: [
        { name: "add", description: "Download an extra", args: extraArg },
        { name: "remove", description: "Remove an extra", args: extraArg },
      ],
      options: [{ name: "--json", description: "Print the list as JSON" }],
    },
    {
      name: "init",
      description: "Print the lines that load Figxit in a shell",
      args: { name: "shell", suggestions: ["zsh", "bash", "fish"] },
    },
    { name: "start", description: "Start the engine, and the popup helper when ui = popup" },
    { name: "stop", description: "Stop the engine and the popup helper" },
    { name: "access", description: "Allow Accessibility for IDE-style on macOS" },
    {
      name: "uninstall",
      description: "Remove Figxit and its lines in your shell files, keeping your settings",
      options: [
        { name: "--purge", description: "Also remove your settings and history" },
        { name: "--yes", description: "Remove without asking" },
      ],
    },
  ],
  options: [
    { name: ["--version", "-v"], description: "Print the version" },
    { name: "--help", description: "Print the commands" },
  ],
};
