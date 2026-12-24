// Types for toml.mjs: a small TOML reader, null for anything it can't read.
export function readToml(text: unknown): Record<string, any> | null;
