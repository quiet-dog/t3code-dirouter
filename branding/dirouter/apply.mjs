// Renames a checkout of this fork to the dirouter Code product, in place, before an installer is
// built. The repository keeps upstream's names so merging upstream stays free of conflicts: never
// commit what this writes. A rule that no longer matches fails the run rather than ship upstream's
// name. The t3code:// scheme, remote and WSL host folders and a project's `.t3` folder stay.

import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const UPSTREAM_NAME = "T3 Code";
const NAME = "dirouter Code";
const APP_ID = "com.dirouter.code";
// Upstream's app id, as macOS and Windows write it and as Linux desktop entries do.
const UPSTREAM_IDS = [
  ["com.t3tools.t3code", APP_ID],
  ["com.t3tools.T3Code", "com.dirouter.Code"],
];
// The default state folder in the user's home, and the browser profile folder.
const HOME_DIR = ".dirouter-code";
const PROFILE_DIR = "dirouter-code";
const ARTIFACT_PREFIX = "dirouter-Code-";

const brandRoot = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
const repoRoot = NodePath.resolve(brandRoot, "../..");

/** Exact text, replaced in one file. `count` is how often it must be there. */
const RULES = [
  // What the installer and the operating system call the app.
  ["apps/desktop/package.json", '"productName": "T3 Code (Beta)"', `"productName": "${NAME}"`, 1],
  [
    "scripts/build-desktop-artifact.ts",
    'const DESKTOP_APP_ID = "com.t3tools.t3code";',
    `const DESKTOP_APP_ID = "${APP_ID}";`,
    1,
  ],
  ["scripts/build-desktop-artifact.ts", "T3-Code-", ARTIFACT_PREFIX, 3],
  [
    "apps/desktop/src/app/DesktopEnvironment.ts",
    '"com.t3tools.t3code.dev" : "com.t3tools.t3code"',
    `"${APP_ID}.dev" : "${APP_ID}"`,
    1,
  ],
  // The publisher the operating system shows: the file properties on Windows, the copyright on macOS.
  ["scripts/build-desktop-artifact.ts", 'author: "T3 Tools",', 'author: "dirouter",', 1],
  [
    "apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml",
    "<name>T3 Tools Inc.</name>",
    "<name>dirouter</name>",
    1,
  ],
  // Its own state, so it runs next to an installed T3 Code without sharing a database.
  [
    "apps/server/src/os-jank.ts",
    'HostProcess.HomeDirectory, ".t3")',
    `HostProcess.HomeDirectory, "${HOME_DIR}")`,
    1,
  ],
  ["apps/server/src/cli/browser.ts", 'path.join(home, ".t3")', `path.join(home, "${HOME_DIR}")`, 1],
  [
    "apps/desktop/src/app/DesktopStatePaths.ts",
    'input.homeDirectory, ".t3")',
    `input.homeDirectory, "${HOME_DIR}")`,
    1,
  ],
  [
    "packages/shared/src/managedPolicyFile.ts",
    'yield* HostProcess.HomeDirectory,\n    ".t3",',
    `yield* HostProcess.HomeDirectory,\n    "${HOME_DIR}",`,
    1,
  ],
  [
    "apps/server/src/project/AgentSessionScanner.ts",
    '"/.t3/worktrees/"',
    `"/${HOME_DIR}/worktrees/"`,
    1,
  ],
  [
    "apps/desktop/src/app/DesktopUserData.ts",
    'current: "t3code-v2"',
    `current: "${PROFILE_DIR}"`,
    1,
  ],
  // Never adopts the browser profile an installed T3 Code left behind.
  [
    "apps/desktop/src/app/DesktopUserData.ts",
    '"t3code", "Local State"',
    `"${PROFILE_DIR}-v0", "Local State"`,
    1,
  ],
  // The wordmark is the glyphs "T3" followed by the word "Code".
  [
    "apps/web/src/components/T3Wordmark.tsx",
    'viewBox="15.5309 37 94.3941 56.96"',
    'viewBox="0 0 1240 1240"',
    1,
  ],
  ["apps/web/src/components/sidebar/SidebarChrome.tsx", 'aria-label="T3"', "aria-hidden", 1],
  // The mark is a square where the glyphs were a wide word: a little taller, to read at that size.
  [
    "apps/web/src/components/sidebar/SidebarChrome.tsx",
    'className="h-[1cap] w-auto shrink-0"',
    'className="h-[1.45cap] w-auto shrink-0"',
    1,
  ],
  ["apps/web/src/components/sidebar/SidebarChrome.tsx", '{"Code"}', `{"${NAME}"}`, 1],
  [
    "apps/web/src/components/ui/standalone-page.tsx",
    'tracking-tight">Code</span>',
    `tracking-tight">${NAME}</span>`,
    1,
  ],
];

/** The dirouter mark (dirouter-web/public/logo.svg), in a 1240 square view box. */
const MARK_PATH =
  "M38 370A615 603 0 1 1 5 785A464 407 0 1 0 38 370ZM258 219.6A464 407 0 0 1 364 197L364 1005A464 407 0 0 1 258 982.4Z";
const GLYPHS_FILE = "apps/web/src/components/t3WordmarkPath.ts";
/** Pictures that draw the "T3" glyphs themselves: the disk image's backgrounds. */
const GLYPH_PICTURES = [
  "apps/desktop/resources/dmg/dmg-background-latest.svg",
  "apps/desktop/resources/dmg/dmg-background-nightly.svg",
];
const GLYPH_FRAME = '<svg x="32" y="23" width="30" height="18" viewBox="15.5309 37 94.3941 56.96"';
const MARK_FRAME = '<svg x="32" y="19" width="26" height="26" viewBox="0 0 1240 1240"';

/** Whole files. The wordmark's glyphs become the dirouter mark, for the sidebar and the canvas renderers. */
const FILES = {
  [GLYPHS_FILE]: `/** The dirouter mark, in a 1240 square view box. Shared with canvas renderers. */
export const T3_WORDMARK_VIEWBOX = {
  x: 0,
  y: 0,
  width: 1240,
  height: 1240,
} as const;

export const T3_WORDMARK_PATH =
  "${MARK_PATH}";
`,
};

/** Files named after the app id. What refers to them is renamed with every other mention of the id. */
const MOVES = [
  [
    "apps/desktop/resources/linux/com.t3tools.t3code.metainfo.xml",
    `apps/desktop/resources/linux/${APP_ID}.metainfo.xml`,
  ],
];

/** The phone apps are upstream's own: their store pages and app links keep upstream's id. */
const KEEPS_UPSTREAM_ID = new Set([
  "packages/client-runtime/src/appStore.ts",
  "apps/web/src/components/settings/MobileAppSettingsRow.tsx",
]);

/** Where the product name and the app id are replaced wherever they are written. */
const NAME_ROOTS = [
  "apps/desktop",
  "apps/server",
  "apps/web",
  "packages",
  "scripts/build-desktop-artifact.ts",
  "scripts/lib",
];
const NAME_EXTENSIONS = new Set([
  ".ts",
  ".tsx",
  ".mts",
  ".mjs",
  ".cjs",
  ".js",
  ".json",
  ".html",
  ".xml",
  ".webmanifest",
  // The disk image's background and the Windows installer's script name the product too.
  ".svg",
  ".nsh",
]);
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "dist",
  "dist-electron",
  ".turbo",
  ".vite",
  "translations",
  ".well-known",
]);

/** Catalogs keyed by a hash of the English message: renaming the product in source changes every such key. */
const CATALOG_APPS = ["apps/web", "apps/desktop"];

function fail(message) {
  console.error(`dirouter brand: ${message}`);
  process.exit(1);
}

function applyRules() {
  for (const [file, from, to, count] of RULES) {
    const filePath = NodePath.join(repoRoot, file);
    const source = NodeFS.readFileSync(filePath, "utf8");
    const found = source.split(from).length - 1;
    if (found !== count)
      fail(`${file}: expected ${count} of ${JSON.stringify(from)}, found ${found}`);
    NodeFS.writeFileSync(filePath, source.replaceAll(from, to));
  }
}

function replaceGlyphs() {
  const glyphs = /T3_WORDMARK_PATH =\s*"([^"]+)"/u.exec(
    NodeFS.readFileSync(NodePath.join(repoRoot, GLYPHS_FILE), "utf8"),
  )?.[1];
  if (glyphs === undefined) fail(`${GLYPHS_FILE} no longer holds the glyphs`);
  for (const file of GLYPH_PICTURES) {
    const filePath = NodePath.join(repoRoot, file);
    const source = NodeFS.readFileSync(filePath, "utf8");
    if (source.split(glyphs).length !== 2 || source.split(GLYPH_FRAME).length !== 2) {
      fail(`${file} no longer draws the glyphs the way this replaces them`);
    }
    NodeFS.writeFileSync(
      filePath,
      source.replace(glyphs, MARK_PATH).replace(GLYPH_FRAME, MARK_FRAME),
    );
  }
}

function writeFiles() {
  for (const [file, content] of Object.entries(FILES)) {
    const filePath = NodePath.join(repoRoot, file);
    if (!NodeFS.existsSync(filePath)) fail(`${file} is gone: nothing to replace`);
    NodeFS.writeFileSync(filePath, content);
  }
}

function* textFiles(entry) {
  const stat = NodeFS.statSync(entry);
  if (stat.isFile()) {
    if (NAME_EXTENSIONS.has(NodePath.extname(entry))) yield entry;
    return;
  }
  for (const child of NodeFS.readdirSync(entry, { withFileTypes: true })) {
    if (child.isDirectory() && SKIPPED_DIRECTORIES.has(child.name)) continue;
    if (child.isSymbolicLink()) continue;
    yield* textFiles(NodePath.join(entry, child.name));
  }
}

function moveFiles() {
  for (const [from, to] of MOVES) {
    if (!NodeFS.existsSync(NodePath.join(repoRoot, from)))
      fail(`${from} is gone: nothing to rename`);
    NodeFS.renameSync(NodePath.join(repoRoot, from), NodePath.join(repoRoot, to));
  }
}

function replacementsFor(file) {
  const keepsId = KEEPS_UPSTREAM_ID.has(NodePath.relative(repoRoot, file).replaceAll("\\", "/"));
  return [[UPSTREAM_NAME, NAME], ...(keepsId ? [] : UPSTREAM_IDS)];
}

function renameEverywhere() {
  let files = 0;
  for (const root of NAME_ROOTS) {
    for (const file of textFiles(NodePath.join(repoRoot, root))) {
      const source = NodeFS.readFileSync(file, "utf8");
      const next = replacementsFor(file).reduce(
        (text, [from, to]) => text.replaceAll(from, to),
        source,
      );
      if (next === source) continue;
      NodeFS.writeFileSync(file, next);
      files += 1;
    }
  }
  return files;
}

function copyOverlay(directory = NodePath.join(brandRoot, "overlay")) {
  for (const child of NodeFS.readdirSync(directory, { withFileTypes: true })) {
    const source = NodePath.join(directory, child.name);
    if (child.isDirectory()) {
      copyOverlay(source);
      continue;
    }
    const target = NodePath.join(
      repoRoot,
      NodePath.relative(NodePath.join(brandRoot, "overlay"), source),
    );
    // An overlay only replaces: a file upstream moved must not be shipped twice.
    if (!NodeFS.existsSync(target))
      fail(`overlay has no file to replace at ${NodePath.relative(repoRoot, target)}`);
    NodeFS.copyFileSync(source, target);
  }
}

const renamed = (value) =>
  typeof value === "string"
    ? value.replaceAll(UPSTREAM_NAME, NAME)
    : Array.isArray(value)
      ? value.map(renamed)
      : value !== null && typeof value === "object"
        ? Object.fromEntries(Object.entries(value).map(([key, child]) => [key, renamed(child)]))
        : value;

function readCatalogs(app) {
  const directory = NodePath.join(repoRoot, app, "src/i18n/translations");
  return Object.fromEntries(
    NodeFS.readdirSync(directory)
      .filter((file) => file.endsWith(".json"))
      .map((file) => [
        file,
        JSON.parse(NodeFS.readFileSync(NodePath.join(directory, file), "utf8")),
      ]),
  );
}

/**
 * `gt generate` gives every renamed message a new key holding its English and
 * drops the old key with its translations. Each new key is matched to the old
 * one by its English text, and takes that key's translations, renamed.
 */
function regenerateCatalogs(app) {
  const before = readCatalogs(app);
  const oldKeyOf = new Map();
  for (const [key, english] of Object.entries(before["en.json"])) {
    const text = JSON.stringify(english);
    if (!text.includes(UPSTREAM_NAME)) continue;
    const next = JSON.stringify(renamed(english));
    if (oldKeyOf.has(next))
      fail(`${app}: two messages read ${next}; their translations cannot be told apart`);
    oldKeyOf.set(next, key);
  }

  const generate = NodeChildProcess.spawnSync(
    NodePath.join(repoRoot, app, "node_modules/.bin/gt"),
    ["generate"],
    {
      cwd: NodePath.join(repoRoot, app),
      stdio: "inherit",
    },
  );
  if (generate.status !== 0) fail(`${app}: gt generate failed`);

  const after = readCatalogs(app);
  const moves = [];
  for (const [key, english] of Object.entries(after["en.json"])) {
    // The committed catalogs can trail the source: a new key that does not name the product is not ours.
    if (key in before["en.json"] || !JSON.stringify(english).includes(NAME)) continue;
    const oldKey = oldKeyOf.get(JSON.stringify(english));
    if (oldKey === undefined)
      fail(
        `${app}: new message ${JSON.stringify(english)} matches no message from before the rename`,
      );
    moves.push([key, oldKey]);
  }
  const directory = NodePath.join(repoRoot, app, "src/i18n/translations");
  for (const [file, catalog] of Object.entries(after)) {
    for (const [key, oldKey] of moves) {
      if (oldKey in before[file]) catalog[key] = renamed(before[file][oldKey]);
    }
    // A translation can name the product where its English does not.
    NodeFS.writeFileSync(
      NodePath.join(directory, file),
      `${JSON.stringify(renamed(catalog), null, 2)}\n`,
    );
  }
  return moves.length;
}

function leftovers() {
  const found = [];
  for (const root of [
    ...NAME_ROOTS,
    ...CATALOG_APPS.map((app) => `${app}/src/i18n/translations`),
  ]) {
    const entry = NodePath.join(repoRoot, root);
    const files = root.endsWith("translations")
      ? NodeFS.readdirSync(entry).map((file) => NodePath.join(entry, file))
      : [...textFiles(entry)];
    for (const file of files) {
      const source = NodeFS.readFileSync(file, "utf8");
      if (replacementsFor(file).some(([from]) => source.includes(from))) {
        found.push(NodePath.relative(repoRoot, file));
      }
    }
  }
  return found;
}

if (!process.argv.includes("--in-place")) {
  fail("this rewrites the checkout it runs in. Pass --in-place, and never commit the result.");
}
applyRules();
replaceGlyphs();
writeFiles();
moveFiles();
const files = renameEverywhere();
copyOverlay();
const messages = CATALOG_APPS.map((app) => `${app}: ${regenerateCatalogs(app)}`);
const left = leftovers();
if (left.length > 0) fail(`upstream's name or app id is still written in:\n  ${left.join("\n  ")}`);
console.log(
  `dirouter brand: ${RULES.length} rules, name and app id replaced in ${files} files, messages moved (${messages.join(", ")}).`,
);
