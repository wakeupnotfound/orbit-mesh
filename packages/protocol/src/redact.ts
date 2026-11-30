const SECRET_KEY_RE =
  /^(?:[a-z0-9_-]*[_-])?(?:api[-_]?key|auth[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key|signing[-_]?key|bot[-_]?token|secret[-_]?key|webhook[-_]?secret|password|passwd|secret|authorization|token|apikey)$/i;

const ENV_KEY_SECRET_RE = /(?:KEY|TOKEN|SECRET|PASS(?:WORD|WD)?|CREDENTIAL|COOKIE)/i;

const PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const AUTH_HEADER_RE =
  /\b(Authorization|Proxy-Authorization|X-Api-Key|X-Auth-Token)\s*([:=])\s*(?:(Bearer|Basic|Token|ApiKey)\s+)?([^\s"'`\\,;}{)(\n\r]{4,})/gi;

const BEARER_RE = /\b(Bearer)\s+([A-Za-z0-9._~+/=-]{6,})/gi;

const ENV_ASSIGN_RE =
  /\b((?:[A-Z0-9_]*_)?(?:API_KEY|AUTH_TOKEN|ACCESS_TOKEN|REFRESH_TOKEN|CLIENT_SECRET|PRIVATE_KEY|SIGNING_KEY|BOT_TOKEN|SECRET_KEY|WEBHOOK_SECRET|PASSWORD|PASSWD|TOKEN|SECRET))\s*=\s*(["']?)([^\s"'`\\,;}{)(\n\r]{4,})\2/gi;

const JSON_SECRET_PAIR_RE =
  /("(?:api[-_]?key|auth[-_]?token|access[-_]?token|refresh[-_]?token|client[-_]?secret|private[-_]?key|secret|password|passwd|authorization|token|apikey)"\s*:\s*")((?:\\.|[^"\\]){4,})(")/gi;

const QUERY_SECRET_RE =
  /([?&](?:token|api_key|apikey|key|secret|password|access_token|auth|t)=)([^&#\s"'`\\]+)/gi;

const KNOWN_PREFIX_RULES: ReadonlyArray<{ re: RegExp; replacement: string }> = [
  { re: /\bsk-(?:proj-|svcacct-|ant-|tp-)?[A-Za-z0-9._-]{10,}\b/g, replacement: "sk-[REDACTED]" },
  { re: /\bgh([pousr])_[A-Za-z0-9_]{12,}\b/g, replacement: "gh$1_[REDACTED]" },
  { re: /\bAIza[0-9A-Za-z_-]{20,}\b/g, replacement: "AIza[REDACTED]" },
  { re: /\bxox([baprs])-[0-9A-Za-z-]{10,}\b/g, replacement: "xox$1-[REDACTED]" },
  { re: /\bAKIA[0-9A-Z]{16}\b/g, replacement: "AKIA[REDACTED]" },
];

const UNIX_HOME_RE = /(^|[^\w./-])(?:\/Users|\/home)\/[^/\s"'`\\,:;)\]}]+/g;
const WIN_HOME_RE = /[A-Za-z]:\\+Users\\+[^\\\s"'`,:;)\]}]+/gi;

export interface RedactOptions {
  /** Additional exact runtime secrets (e.g. from orbit.config.json or daemon token) to mask. */
  extraSecrets?: Iterable<string>;
  /** Replace /Users/<name> and /home/<name> with ~ (default: true). */
  redactPaths?: boolean;
  /** Object property names whose string values are kept untouched unless they match explicit secrets. */
  preservePathKeys?: ReadonlySet<string>;
}

const DEFAULT_PRESERVE_PATH_KEYS = new Set<string>([
  "workspace",
  "cwd",
  "filePath",
  "path",
  "sessionRef",
]);

function normalizeExtraSecrets(extraSecrets?: Iterable<string>): string[] {
  if (!extraSecrets) return [];
  const uniq = new Set<string>();
  for (const s of extraSecrets) {
    if (typeof s !== "string") continue;
    const trimmed = s.trim();
    if (trimmed.length >= 6) {
      uniq.add(trimmed);
    }
  }
  // Replace longer secrets before shorter substrings.
  return Array.from(uniq).sort((a, b) => b.length - a.length);
}

/** Mask `/Users/<name>` or `/home/<name>` paths to `~` for display & privacy. */
export function maskHomePath(input: string): string {
  if (!input) return input;
  return input
    .replace(UNIX_HOME_RE, "$1~")
    .replace(WIN_HOME_RE, "~");
}

/** Redact credentials, tokens, secrets, and optional OS home paths from text. */
export function redactSensitiveText(input: string, options: RedactOptions = {}): string {
  if (!input) return input;
  const { extraSecrets, redactPaths = true } = options;

  let out = input.replace(PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]");

  const extras = normalizeExtraSecrets(extraSecrets);
  for (const secret of extras) {
    if (out.includes(secret)) {
      out = out.split(secret).join("[REDACTED]");
    }
    const encoded = encodeURIComponent(secret);
    if (encoded !== secret && out.includes(encoded)) {
      out = out.split(encoded).join("[REDACTED]");
    }
  }

  out = out.replace(
    AUTH_HEADER_RE,
    (_m, header: string, sep: string, scheme?: string) =>
      `${header}${sep} ${scheme ? `${scheme} ` : ""}[REDACTED]`,
  );

  out = out.replace(BEARER_RE, "$1 [REDACTED]");

  out = out.replace(
    ENV_ASSIGN_RE,
    (_m, key: string, quote: string) => `${key}=${quote}[REDACTED]${quote}`,
  );

  out = out.replace(JSON_SECRET_PAIR_RE, `$1[REDACTED]$3`);

  out = out.replace(QUERY_SECRET_RE, `$1[REDACTED]`);

  for (const rule of KNOWN_PREFIX_RULES) {
    out = out.replace(rule.re, rule.replacement);
  }

  if (redactPaths) {
    out = maskHomePath(out);
  }

  return out;
}

/** Recursively redact sensitive strings inside arbitrary JSON-like structures. */
export function redactSensitiveValue<T>(value: T, options: RedactOptions = {}): T {
  const preserveKeys = options.preservePathKeys ?? DEFAULT_PRESERVE_PATH_KEYS;
  const extras = normalizeExtraSecrets(options.extraSecrets);
  const visited = new WeakSet<object>();

  const walk = (node: unknown, currentKey?: string): unknown => {
    if (typeof node === "string") {
      if (currentKey && SECRET_KEY_RE.test(currentKey) && node.length > 0) {
        return "[REDACTED]";
      }
      if (currentKey && preserveKeys.has(currentKey)) {
        // Keep structural filesystem paths usable on disk, while still stripping literal secrets if any.
        return redactSensitiveText(node, { extraSecrets: extras, redactPaths: false });
      }
      return redactSensitiveText(node, {
        extraSecrets: extras,
        redactPaths: options.redactPaths,
      });
    }
    if (!node || typeof node !== "object") {
      return node;
    }
    if (visited.has(node)) {
      return node;
    }
    visited.add(node);

    if (Array.isArray(node)) {
      let changed = false;
      const mapped = node.map((item) => {
        const next = walk(item, currentKey);
        if (next !== item) changed = true;
        return next;
      });
      return changed ? mapped : node;
    }

    const obj = node as Record<string, unknown>;
    let changed = false;
    const nextObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const nextV = walk(v, k);
      if (nextV !== v) changed = true;
      nextObj[k] = nextV;
    }
    return changed ? nextObj : node;
  };

  return walk(value) as T;
}

/** Extract configured secret strings from runtime OrbitConfig / harness definitions. */
export function collectSecretsFromConfig(config: unknown, ...extra: Array<string | undefined>): string[] {
  const found = new Set<string>();
  for (const item of extra) {
    if (typeof item === "string" && item.trim().length >= 6) {
      found.add(item.trim());
    }
  }
  if (!config || typeof config !== "object") {
    return Array.from(found);
  }
  const harnesses = (config as Record<string, unknown>).harnesses;
  if (harnesses && typeof harnesses === "object") {
    for (const entry of Object.values(harnesses as Record<string, unknown>)) {
      if (!entry || typeof entry !== "object") continue;
      const rec = entry as Record<string, unknown>;
      for (const field of ["apiKey", "token", "secret", "password"]) {
        const val = rec[field];
        if (typeof val === "string" && val.trim().length >= 6) {
          found.add(val.trim());
        }
      }
      if (rec.env && typeof rec.env === "object") {
        for (const [envKey, envVal] of Object.entries(rec.env as Record<string, unknown>)) {
          if (typeof envVal === "string" && envVal.trim().length >= 6 && ENV_KEY_SECRET_RE.test(envKey)) {
            found.add(envVal.trim());
          }
        }
      }
    }
  }
  return Array.from(found);
}
