import { chmod, mkdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";

const CONFIG_VERSION = 2;
const LEGACY_CONFIG_VERSION = 1;

export class JiraConfigError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "JiraConfigError";
    this.code = code;
  }
}

export function normalizeJiraUrl(value) {
  if (typeof value !== "string" || value.includes("?") || value.includes("#")) {
    throw new JiraConfigError(
      "INVALID_JIRA_URL",
      "Use HTTP or HTTPS without credentials, query parameters or fragments.",
    );
  }
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new JiraConfigError("INVALID_JIRA_URL", "Invalid Jira URL.");
  }
  if (
    (url.protocol !== "http:" && url.protocol !== "https:")
    || url.username
    || url.password
    || url.search
    || url.hash
  ) {
    throw new JiraConfigError(
      "INVALID_JIRA_URL",
      "Use HTTP or HTTPS without credentials, query parameters or fragments.",
    );
  }
  url.pathname = url.pathname.replace(/\/+$/, "");
  return url.toString().replace(/\/$/, "");
}

function validateCredentials(username, password) {
  if (
    typeof username !== "string"
    || !username.trim()
    || username.length > 254
    || username.includes(":")
  ) {
    throw new JiraConfigError(
      "INVALID_JIRA_USERNAME",
      "Provide a Jira username up to 254 characters without a colon.",
    );
  }
  if (typeof password !== "string" || !password || password.length > 4096) {
    throw new JiraConfigError(
      "INVALID_JIRA_PASSWORD",
      "Provide a Jira password up to 4096 characters.",
    );
  }
  return { username: username.trim(), password };
}

function validateProjects(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20) {
    throw new JiraConfigError("INVALID_JIRA_PROJECTS", "Provide an array of up to 20 Jira projects.");
  }
  const projects = value.map((project) => {
    if (
      typeof project !== "string"
      || !project.trim()
      || project.length > 128
      || /[\u0000-\u001f\u007f]/.test(project)
    ) {
      throw new JiraConfigError(
        "INVALID_JIRA_PROJECTS",
        "Use a nonempty project name or key up to 128 characters without control characters.",
      );
    }
    return project.trim();
  });
  return [...new Set(projects)];
}

function parseConfig(value) {
  if (
    value === null
    || typeof value !== "object"
    || Array.isArray(value)
    || (value.version !== LEGACY_CONFIG_VERSION && value.version !== CONFIG_VERSION)
  ) {
    throw new JiraConfigError("INVALID_JIRA_CONFIG", "Invalid Jira configuration.");
  }
  const allowedKeys = new Set([
    "version",
    "baseUrl",
    "username",
    "password",
    "originId",
    "displayName",
    "projects",
  ]);
  if (value.version === LEGACY_CONFIG_VERSION) allowedKeys.delete("originId");
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new JiraConfigError("INVALID_JIRA_CONFIG", "Unknown Jira configuration fields.");
  }
  const credentials = validateCredentials(value.username, value.password);
  if (
    value.version === CONFIG_VERSION
    && (typeof value.originId !== "string" || !/^[a-f0-9]{64}$/.test(value.originId))
  ) {
    throw new JiraConfigError("INVALID_JIRA_CONFIG", "Missing Jira instance identity.");
  }
  if (typeof value.displayName !== "string" || !value.displayName.trim()) {
    throw new JiraConfigError("INVALID_JIRA_CONFIG", "Missing Jira display name.");
  }
  return {
    version: value.version,
    baseUrl: normalizeJiraUrl(value.baseUrl),
    ...credentials,
    ...(value.version === CONFIG_VERSION ? { originId: value.originId } : {}),
    displayName: value.displayName.trim().slice(0, 254),
    projects: validateProjects(value.projects),
  };
}

export function createJiraConfigStore({ configPath }) {
  if (!configPath) throw new Error("configPath is required");
  let pendingWrite = Promise.resolve();

  async function readFromDisk() {
    try {
      return parseConfig(JSON.parse(await readFile(configPath, "utf8")));
    } catch (error) {
      if (error?.code === "ENOENT") return null;
      throw error;
    }
  }

  async function writeAtomically(config) {
    await mkdir(path.dirname(configPath), { recursive: true });
    const temporaryPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temporaryPath, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
    await chmod(temporaryPath, 0o600);
    await rename(temporaryPath, configPath);
    await chmod(configPath, 0o600);
  }

  return {
    async read() {
      await pendingWrite;
      return readFromDisk();
    },
    async save(input) {
      const config = parseConfig({ ...input, version: CONFIG_VERSION });
      const operation = pendingWrite.catch(() => {}).then(async () => {
        await writeAtomically(config);
        return config;
      });
      pendingWrite = operation.catch(() => {});
      return operation;
    },
    async clear() {
      await pendingWrite;
      try {
        await unlink(configPath);
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
      }
    },
    validate({ baseUrl, username, password, projects }) {
      return {
        baseUrl: normalizeJiraUrl(baseUrl),
        ...validateCredentials(username, password),
        projects: validateProjects(projects),
      };
    },
  };
}
