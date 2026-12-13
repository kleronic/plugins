// Types for cli.mjs (the `kleronic` command).
export const UNINSTALL: string;
export const HELP: string;
export function originOf(mcpUrl: string): string;
export function stackOf(cwd: string): string[];
export function openBrowser(url: string, env?: Record<string, string | undefined>, platform?: string): boolean;
export type Io = {
  url: string; fetch: (url: string, init?: any) => Promise<any>; home?: string; cwd: string; now(): number; sleep(ms: number): Promise<void>;
  out(s: string): void; open(url: string): boolean; confirm(q: string): Promise<boolean>; ms?: number;
};
export function main(argv: string[], over?: Partial<Io> & Record<string, unknown>): Promise<number>;
