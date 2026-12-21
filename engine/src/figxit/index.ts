import { ICONS, type Icon } from "../brands";
import type { Spec } from "../specs";
import { bat } from "./bat";
import { figxit } from "./figxit";
import { gh } from "./gh";
import { kubectl } from "./kubectl";
import { isOmarchy, omarchyPrograms, omarchySpec } from "./omarchy";
import { z, zi } from "./z";

export const FIGXIT_SPECS: Record<string, Spec> = { figxit, z, zi };

export const FIGXIT_ICONS: Record<string, Icon> = { z: ICONS.jump, zi: ICONS.jump };

export const PATCHES: Record<string, (spec: Spec) => Spec> = { bat, gh, kubectl };

export function installedSpec(name: string): Promise<Spec | null> | null {
  return isOmarchy(name) ? omarchySpec(name) : null;
}

export const installedPrograms = omarchyPrograms;
