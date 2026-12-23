import type { KeyObject } from 'node:crypto';
interface ManifestBase { $schema?: string; id: string; name: string; version: string; description: string; publisher: string; ui: { entry: string }; files: string[] }
export interface WebAppManifest extends ManifestBase { sdk: 1; permissions?: { storage?: boolean; ai?: boolean; network?: string[] }; agent?: { tools: { name: string; description: string; parameters: Record<string, unknown> }[] } }
export interface BlenderAppManifest extends ManifestBase {
  sdk: 2;
  id: 'nebula-blender';
  permissions: { storage?: boolean; projectFiles: 'user-granted' };
  native: { adapter: 'blender'; entry: 'service/blender-service.mjs'; protocol: 1 };
  agent?: { backend: 'native'; service: 'blender' };
  skill?: { entry: 'skills/blender-studio/SKILL.md' };
}
export type AppManifest = WebAppManifest | BlenderAppManifest;
export function defineManifest(manifest: AppManifest): AppManifest;
export function validateManifest(manifest: unknown): AppManifest;
export function readProject(directory: string): Promise<{ root: string; manifest: AppManifest; files: Record<string,string>; bytes: number; count: number }>;
export function buildApp(directory: string, options: { keyFile?: string; privateKey?: KeyObject }): Promise<{ text: string; release: Record<string,unknown>; publicKey: string; manifest: AppManifest }>;
export function verifyPackage(text: string, publicKey: string): { id: string; manifest: AppManifest|null; files: Record<string,string>; release: Record<string,unknown>; publicKey: string };
export function packageHeader(text: string): Record<string,unknown>;
export function rawPublicKey(key: KeyObject): string;
export function keyId(rawPublicKey: string): string;
