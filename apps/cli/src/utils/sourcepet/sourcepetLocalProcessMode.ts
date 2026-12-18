/**
 * Explicit process-local boundary for the bundled desktop SourcePet helper process.
 *
 * The compiled helper is a dedicated local process, not the general Happier CLI: it must never
 * run the old CLI account lifecycle (runtime-context env mutation, settings/server reads, or
 * directory/key permission tightening). The boundary is set by the helper entrypoint itself
 * before any module that imports the general configuration can evaluate, so direct invocations
 * such as `--bridge hook` are isolated without relying on environment variables set by Rust.
 */
let sourcePetLocalProcessMode = false;
let sourcePetLocalExplicitEntrypoint = false;

export function enterSourcePetLocalProcessMode(): void {
  sourcePetLocalProcessMode = true;
}

export function isSourcePetLocalProcessMode(): boolean {
  return sourcePetLocalProcessMode;
}

export function markSourcePetLocalExplicitEntrypoint(): void {
  sourcePetLocalExplicitEntrypoint = true;
}

export function isSourcePetLocalExplicitEntrypoint(): boolean {
  return sourcePetLocalExplicitEntrypoint;
}
