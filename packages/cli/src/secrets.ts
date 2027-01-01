const SECRET_FILE_NAME =
  /^(?:\.env.*|.+\.env|\.netrc|\.pgpass|id_(?:rsa|dsa|ecdsa|ed25519)|.+\.(?:pem|key|p12|pfx|jks|keystore))$/i;

const EXAMPLE_ENV_FILE = /^\.env\.(?:example|sample|template)$/i;

const BINARY_PROBE_BYTES = 8000;

const SECRET_PATTERNS: Readonly<Record<string, RegExp>> = {
  anthropic: /sk-ant-[\w-]{8,}/,
  aws: /AKIA[0-9A-Z]{16}/,
  'aws-secret': /aws_secret_access_key["']?\s*[:=]\s*["']?[A-Za-z0-9/+]{40}/i,
  github: /gh[opsur]_[A-Za-z0-9]{30,}|github_pat_\w{40,}/,
  'google-chat-webhook': /chat\.googleapis\.com\/v1\/spaces\/[^\s"'<>]{0,512}token=[^\s"'<>]+/,
  jwt: /(?:(?<![\w-])|(?<=%[\dA-Fa-f]{2}))eyJ[\w-]{10,4096}\.[\w-]{10,16384}\./,
  npm: /npm_[A-Za-z0-9]{36}|_authToken=(?!\$)\S{8,}/,
  'private-key': /-----BEGIN (?:[A-Z]+ ){0,3}PRIVATE KEY/,
  slack: /xox[abprs]-[A-Za-z0-9-]{8,}/,
  stripe: /sk_live_[A-Za-z0-9]{8,}/,
  teachfluence: /tf_sk_[A-Za-z0-9]{16,}/,
};

export function isSecretFileName(file: string): boolean {
  const name = file.slice(file.lastIndexOf('/') + 1);

  return SECRET_FILE_NAME.test(name) && !EXAMPLE_ENV_FILE.test(name);
}

function textOf(bytes: Buffer): string | null {
  const probe = bytes.subarray(0, BINARY_PROBE_BYTES);

  if (!probe.includes(0)) return bytes.toString('utf8');

  const isBigEndian = probe[0] === 0xFE && probe[1] === 0xFF;
  const hasMark = isBigEndian || (probe[0] === 0xFF && probe[1] === 0xFE);
  const enough = probe.length / 4;
  const nullsAt = (offset: number) =>
    probe.filter((byte, at) => at % 2 === offset && byte === 0).length;

  if (isBigEndian || (!hasMark && nullsAt(0) > enough)) {
    return Buffer.from(bytes.subarray(0, bytes.length - (bytes.length % 2)))
      .swap16()
      .toString('utf16le');
  }

  return hasMark || nullsAt(1) > enough ? bytes.toString('utf16le') : null;
}

export function secretIn(bytes: Buffer): string | null {
  const text = textOf(bytes);

  if (text === null) return null;

  return (
    Object.entries(SECRET_PATTERNS).find(([, pattern]) => pattern.test(text))?.[0] ?? null
  );
}
