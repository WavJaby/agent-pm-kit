export const PLATFORM_NAMES = ["claude", "codex", "antigravity"] as const;

export type PlatformName = (typeof PLATFORM_NAMES)[number];
