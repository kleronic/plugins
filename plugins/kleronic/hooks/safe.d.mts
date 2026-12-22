// Types for safe.mjs: the one reader of project files, and the one place programs are found.
export const MANIFEST_MAX: number;
export const CONFIG_MAX: number;
export const refused: Set<string>;
export function readPlain(path: string, max?: number, o?: { own?: boolean; from?: string }): string | null | undefined;
export function readJson(path: string, max?: number): any;
export function real(p: string): string;
export function up(dir: string): string[];
export function projectTop(dir: string): string;
export function inProject(path: string, top: string): boolean;
export function cleanPath(dir: string): string[];
export function program(name: string, dir: string): string | null;
export function wild(pattern: string, text: string): boolean;
export function alternatives(glob: string): string[] | null;
export function wildPath(glob: string, path: string): boolean;
export function there(p: string): boolean;
export function crowded(text: string, max?: number): boolean;
