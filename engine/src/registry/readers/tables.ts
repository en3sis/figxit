import type { Command, Source } from "../format";
import type { Box } from "./container";
import aws from "./python/aws.py" with { type: "text" };
import az from "./python/az.py" with { type: "text" };
import gcloud from "./python/gcloud.py" with { type: "text" };

const TABLES = {
  aws: { script: aws, python: `"$(sed -n '1s/^#!//p' "$(readlink -f "$(command -v aws)")")"` },
  az: { script: az, python: '"$PREFIX/uv/azure-cli/bin/python"' },
  gcloud: { script: gcloud, python: "python3" },
};

export type Table = keyof typeof TABLES;

export function isTable(read: Source["read"]): read is Table {
  return Object.hasOwn(TABLES, read);
}

export async function readTable(box: Box, read: Table): Promise<Command> {
  const { script, python } = TABLES[read];
  const { name: _name, ...command } = JSON.parse(await box.script!(python, script)) as Command & { name: string };
  return command;
}
