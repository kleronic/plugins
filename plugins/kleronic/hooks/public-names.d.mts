// Types for public-names.mjs: names known to be public whichever registry an install uses.
export const PUBLIC_PACKAGES: Set<string>;
export function isPublicName(name: string): boolean;
/** All of them: where the right spelling of a mistyped name is looked for first. */
export function publicNames(): string[];
export function isBestKnown(name: string, py?: boolean): boolean;
