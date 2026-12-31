export const BUNDLED_TOOLS_DIR_ENV = "T3CODE_BUNDLED_TOOLS_DIR";
export const BUNDLED_TOOLS_RESOURCE_DIR = "bundled-tools";

export function bundledToolsTargetKey(platform: NodeJS.Platform, arch: string): string {
  return `${platform}-${arch}`;
}

export function readBundledToolsDirectory(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): string | undefined {
  const raw =
    platform === "win32"
      ? Object.entries(env).findLast(([key]) => key.toUpperCase() === BUNDLED_TOOLS_DIR_ENV)?.[1]
      : env[BUNDLED_TOOLS_DIR_ENV];
  return raw?.trim() || undefined;
}

export function bundledCliInstallDirectories(input: {
  readonly platform: NodeJS.Platform;
  readonly arch: string;
  readonly env: NodeJS.ProcessEnv;
}): ReadonlyArray<string> {
  const root = readBundledToolsDirectory(input.env, input.platform);
  if (root === undefined) return [];
  const sep = input.platform === "win32" ? "\\" : "/";
  const trimmedRoot = root.replace(/[\\/]+$/u, "");
  const targetDir = `${trimmedRoot}${sep}${bundledToolsTargetKey(input.platform, input.arch)}`;
  return [`${targetDir}${sep}claude${sep}bin`, `${targetDir}${sep}codex${sep}bin`];
}

export function isBundledToolPath(
  commandPath: string,
  input: {
    readonly platform: NodeJS.Platform;
    readonly env: NodeJS.ProcessEnv;
  },
): boolean {
  const root = readBundledToolsDirectory(input.env, input.platform);
  if (root === undefined) return false;
  const normalize = (value: string) => {
    const slashed = value.replaceAll("\\", "/").replace(/\/+$/u, "");
    return input.platform === "win32" ? slashed.toLowerCase() : slashed;
  };
  const normalizedRoot = normalize(root);
  const normalizedPath = normalize(commandPath);
  return normalizedRoot.length > 0 && normalizedPath.startsWith(`${normalizedRoot}/`);
}
