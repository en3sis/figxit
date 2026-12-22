import { version } from "../package.json";
import type { Update } from "./inline";
import { DAY, offered, type UpdateState } from "./update";

const UPDATED_OPENS = 3;

export function updateMark(state: UpdateState, mode: string, opens: number, now: number, current = version): Update | null {
  if (mode === "off") return null;
  if (state.updated === current && state.updatedAt !== undefined && now - state.updatedAt < DAY && opens < UPDATED_OPENS) return { state: "updated", version: current };
  if (state.latest && offered(state.latest, current)) return { state: "available", version: state.latest };
  return null;
}
