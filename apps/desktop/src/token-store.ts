import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { safeStorage } from "electron";
import { fileTokenStore, type TokenStore } from "@shipyard/core";

/**
 * The GitHub token, encrypted with a key from the OS keychain (macOS Keychain, Windows DPAPI,
 * the Secret Service on Linux). Where no keychain is available, falls back to a 0600 file.
 */
export function keychainTokenStore(dir: string): TokenStore {
  const file = path.join(dir, "github-token.enc");
  const plain = fileTokenStore(path.join(dir, "github-token"));
  const encrypted = async () => {
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return false;
    // Linux only: "basic_text" means no real keychain, so encrypting would add nothing.
    if (process.platform !== "linux") return true;
    return safeStorage.getSelectedStorageBackend() !== "basic_text";
  };
  return {
    async get() {
      if (!(await encrypted())) return plain.get();
      if (!existsSync(file)) return null;
      try {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(await readFile(file));
        if (result && shouldReEncrypt) await writeFile(file, await safeStorage.encryptStringAsync(result), { mode: 0o600 });
        return result || null;
      } catch {
        return null; // keychain entry gone or changed: sign in again
      }
    },
    async set(token) {
      if (!(await encrypted())) return plain.set(token);
      if (!token) return rm(file, { force: true });
      await mkdir(dir, { recursive: true });
      await writeFile(file, await safeStorage.encryptStringAsync(token), { mode: 0o600 });
    },
  };
}
