// Build the desktop app: node scripts/package.mjs [--dir] [--mac|--win|--linux]
//
// pnpm's symlinked node_modules and electron-builder don't mix well, so the app is staged in a
// plain folder: the main process, server and core bundled into one file by esbuild, plus a normal
// `npm install` of the one dependency that can't be bundled (embedded-postgres, native binaries).
import { execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const here = path.dirname(fileURLToPath(import.meta.url));
const desktop = path.resolve(here, "..");
const root = path.resolve(desktop, "../..");
const stage = path.join(desktop, "build/app");
const resources = path.join(desktop, "build/resources");
const args = process.argv.slice(2);
const pkg = JSON.parse(readFileSync(path.join(desktop, "package.json"), "utf8"));
const serverPkg = JSON.parse(readFileSync(path.join(root, "apps/server/package.json"), "utf8"));
const embeddedPg = serverPkg.dependencies["embedded-postgres"];

const sh = (cmd, cwd = root) => {
  console.log(`$ ${cmd}`);
  execSync(cmd, { cwd, stdio: "inherit" });
};

// 1. Compile everything.
sh("pnpm --filter @shipyard/core --filter @shipyard/server --filter @shipyard/desktop build");
sh("pnpm --filter @shipyard/web build:static");

// 2. Stage: one bundled main.mjs.
rmSync(path.join(desktop, "build"), { recursive: true, force: true });
mkdirSync(stage, { recursive: true });
await build({
  entryPoints: [path.join(desktop, "dist/main.js")],
  outfile: path.join(stage, "main.mjs"),
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // CommonJS dependencies inside an ES module bundle still call require().
  banner: {
    js: [
      'import { createRequire as __createRequire } from "node:module";',
      'import { fileURLToPath as __fileURLToPath } from "node:url";',
      'import { dirname as __pathDirname } from "node:path";',
      "const require = __createRequire(import.meta.url);",
      "const __filename = __fileURLToPath(import.meta.url);",
      "const __dirname = __pathDirname(__filename);",
    ].join("\n"),
  },
  external: [
    "electron",
    "embedded-postgres",
    "@embedded-postgres/*",
    // Optional packages that Nest and pg load only if present.
    "pg-native",
    "@nestjs/microservices",
    "@nestjs/microservices/*",
    "@nestjs/websockets",
    "@nestjs/websockets/*",
    "class-transformer",
    "class-transformer/*",
    "class-validator",
    "@fastify/static",
  ],
  logLevel: "warning",
  legalComments: "none",
});

writeFileSync(
  path.join(stage, "package.json"),
  JSON.stringify(
    {
      name: "shipyard",
      productName: pkg.productName,
      version: pkg.version,
      description: "A task board for coding agents",
      author: "Shipyard",
      type: "module",
      main: "main.mjs",
      dependencies: { "embedded-postgres": embeddedPg },
    },
    null,
    2,
  ),
);
// Keep the lockfile: it is how electron-builder knows this folder uses npm, not the pnpm workspace.
sh("npm install --omit=dev --no-audit --no-fund", stage);

// The Postgres package ships each library three times (libfoo.dylib, libfoo.1.dylib, libfoo.1.2.dylib)
// as full copies: ~165 MB. Keep the most specific name and make the others relative symlinks.
for (const dir of [path.join(stage, "node_modules/@embedded-postgres")]) {
  if (!existsSync(dir)) continue;
  for (const platform of readdirSync(dir)) {
    const lib = path.join(dir, platform, "native/lib");
    if (existsSync(lib)) console.log(`deduplicated ${(dedupe(lib) / 1e6).toFixed(0)} MB in ${platform}`);
  }
}

// 3. Files the app reads at runtime: the board and the database migrations.
cpSync(path.join(root, "apps/web/out"), path.join(resources, "web"), { recursive: true });
cpSync(path.join(root, "packages/core/drizzle"), path.join(resources, "drizzle"), { recursive: true });

// 4. Package.
const icon = path.join(desktop, "assets/icon.png");
const config = {
  appId: "dev.shipyard.desktop",
  productName: pkg.productName,
  electronVersion: pkg.devDependencies.electron.replace(/^[^\d]*/, ""),
  directories: { output: path.join(desktop, "release") },
  // Postgres runs its binaries from inside the app folder, which asar archives would break.
  asar: false,
  extraResources: [
    { from: path.join(resources, "web"), to: "web" },
    { from: path.join(resources, "drizzle"), to: "drizzle" },
  ],
  ...(existsSync(icon) ? { icon } : {}),
  mac: {
    category: "public.app-category.developer-tools",
    target: ["dmg", "zip"],
    // Signs when a Developer ID certificate is available (CSC_LINK / keychain); unsigned otherwise.
    identity: process.env.CSC_LINK || process.env.CSC_NAME ? undefined : null,
  },
  dmg: { title: "Shipyard" },
  win: { target: ["nsis"] },
  linux: { target: ["AppImage"], category: "Development" },
};
writeFileSync(path.join(desktop, "build/electron-builder.json"), JSON.stringify(config, null, 2));
const platform = args.find((a) => ["--mac", "--win", "--linux"].includes(a)) ?? "";
// Run from inside the stage, with pnpm's environment removed, so the workspace is never seen.
const builder = path.join(desktop, "node_modules/.bin/electron-builder");
const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(npm_|PNPM_|pnpm_)/i.test(k)));
console.log(`$ electron-builder ${platform} (in ${stage})`);
execSync(`"${builder}" ${platform} ${args.includes("--dir") ? "--dir" : ""} --projectDir . --config ../electron-builder.json --publish never`, {
  cwd: stage,
  stdio: "inherit",
  env,
});
console.log(`\nDone: ${path.join(desktop, "release")}`);

/** Replace identical files in `dir` with symlinks to one of them. Returns the bytes saved. */
function dedupe(dir) {
  const groups = new Map();
  for (const name of readdirSync(dir)) {
    const file = path.join(dir, name);
    const st = lstatSync(file);
    if (!st.isFile() || st.size < 64 * 1024) continue;
    const key = `${st.size}:${createHash("sha256").update(readFileSync(file)).digest("hex")}`;
    groups.set(key, [...(groups.get(key) ?? []), { name, size: st.size }]);
  }
  let saved = 0;
  for (const files of groups.values()) {
    if (files.length < 2) continue;
    // libicudata.77.1.dylib is the real one; libicudata.77.dylib and libicudata.dylib point to it.
    files.sort((a, b) => b.name.length - a.name.length);
    const [keep, ...rest] = files;
    for (const f of rest) {
      rmSync(path.join(dir, f.name));
      symlinkSync(keep.name, path.join(dir, f.name));
      saved += f.size;
    }
  }
  return saved;
}
