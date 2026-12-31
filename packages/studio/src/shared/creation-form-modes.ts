const MODES = ["short", "script", "storyboard", "interactive-film", "branching", "open-world"] as const;
export type DirectCreationMode = typeof MODES[number];

export function isDirectCreationMode(value: string): value is DirectCreationMode {
  return MODES.some((mode) => mode === value);
}
