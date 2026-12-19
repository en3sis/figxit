import type { Spec } from "../specs";

export const figxit: Spec = {
  name: "figxit",
  description: "Autocomplete for the terminal",
  subcommands: [
    {
      name: "init",
      description: "Print the lines that load Figxit in a shell",
      args: { name: "shell", suggestions: ["zsh", "bash", "fish"] },
    },
    { name: "start", description: "Start the engine, and the popup helper when ui = popup" },
    { name: "access", description: "Allow Accessibility for IDE-style on macOS" },
    { name: "stop", description: "Stop the engine and the popup helper" },
    {
      name: "doctor",
      description: "Check the installation",
      options: [{ name: "--json", description: "Print the result as JSON" }],
    },
  ],
  options: [
    { name: ["--version", "-v"], description: "Print the version" },
    { name: "--help", description: "Print the commands" },
  ],
};
