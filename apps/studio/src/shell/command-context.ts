import { createContext, useContext, type Dispatch, type SetStateAction } from "react";
import type { Handlers } from "./commands";

export type CommandContextValue = {
  open: () => void;
  setEditorHandlers: Dispatch<SetStateAction<Handlers>>;
};

export const CommandContext = createContext<CommandContextValue | null>(null);

export function useCommandContext(): CommandContextValue {
  const value = useContext(CommandContext);
  if (!value) throw new Error("Command context is unavailable");
  return value;
}
