// Types for python.mjs: what a pip or uv command, a requirements file or a pyproject.toml installs, and which index it asks.
import type { Word } from './lexers.mjs';
import type { PySpec } from './pep440.mjs';
export type Says = 'public' | 'private' | 'unknown';
export type Req = { name: string; shown: string; extras: string; spec: PySpec };
/** `path`: null when it can't be told. `lost`: written by a step that can't be read. `more`: `text` is added to what is there. */
export type PyFile = { path: string | null; says: string; text?: string; lost?: true; more?: true };
export type PyCall = { tool: 'pip' | 'uv' | 'pipx'; add?: true; own?: true; then?: Word[]; script?: Word; specs: (Req & { raw: string; text?: string })[]; files: Word[]; limits: Word[]; urls: Says[]; remote: string[]; unread: string[]; pre: boolean; python?: string; dir?: Word; chdir?: Word };
export type PyInstall = Omit<PyCall, 'files' | 'limits' | 'script'> & { script?: PyFile; files: PyFile[]; limits: PyFile[]; exe: string | null };
type Line = { t: string; raw?: string; file?: string };
export type Reqs = { reqs: Line[]; limits: Line[]; urls: Says[]; unread: string[]; seen: Set<string> };
export function pyName(n: string): string;
export function isPip(name: string): boolean;
export function isPython(name: string): boolean;
export function isPyTool(name: string): boolean;
export function isPyFile(path: string): boolean;
export function notAList(text: string): boolean;
export function parseReq(text: string): Req | { path: string } | { remote: string } | null;
export function indexSays(value: unknown): Says;
export function pipConfSays(text: string): Says;
export function whichIndex(dirs: string[], opts?: { tool?: 'pip' | 'uv' | 'pipx'; exe?: string | null; vars?: Record<string, string>; env?: Record<string, string | undefined>; home?: string; top?: string }): { says: Says; why?: string; elsewhere: Set<string>; python?: string };
export function tomlSays(text: string): { says: Says; elsewhere: string[] } | null;
export function tomlReqs(text: string, opts?: { project?: boolean }): string[] | null;
export function readReqs(file: string, text?: string, got?: Reqs, depth?: number, limit?: boolean): Reqs;
export function pyCall(tool: 'pip' | 'uv' | 'pipx', args: Word[], verb?: 'add' | 'pip' | 'tool' | 'run' | 'install' | 'inject'): PyCall | { changes: true } | null;
export function specsOf(reqs: Line[], limits?: Line[]): { specs: (Req & { raw: string; file?: string })[]; unread: string[] };
export const SPECS_MAX: number;
