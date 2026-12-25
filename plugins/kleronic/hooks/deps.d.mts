export interface Ask { name: string; range: string; as?: string; from?: string; catalog?: string; far?: 'local' | 'afar' | 'catalog' | 'odd' }
export function catalogsOf(dir: string, pj?: any): { file: string; all: Record<string, Record<string, string>> }[];
export function asksFor(name: string, value: unknown, catalogs?: ReturnType<typeof catalogsOf> | (() => ReturnType<typeof catalogsOf>)): Ask;
export function asksIn(pj: any, dir: string): (Ask & { key: string })[];
export function rangesIn(pj: any, dir: string): Record<string, string>;
export function peersIn(pj: any): string[];
export function inCatalog(d: Partial<Ask> | undefined, version: string, top: string): string | null;
/** What the project sets for a package past what its list says. */
export function heldIn(top: string, ws?: unknown): (d: { name: string; as?: string; range?: string; version?: string; at?: string[]; patched?: boolean }) => { set: { file: string; refused: boolean } | null; patched: boolean };
