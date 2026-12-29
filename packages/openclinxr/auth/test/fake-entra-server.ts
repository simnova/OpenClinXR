import { createHmac, generateKeyPairSync, sign as cryptoSign } from "node:crypto";
import type { KeyObject } from "node:crypto";
import { createServer } from "node:http";
import type { Server } from "node:http";

/**
 * Local fake Entra authority for tests: generated RSA keys, an OpenID
 * configuration document and a JWKS document on 127.0.0.1. Nothing here
 * calls Microsoft and nothing is logged; tokens are signed in memory only.
 */
export type FakeEntraServer = {
  authorityBaseUrl: string;
  tenantId: string;
  apiClientId: string;
  issuer: string;
  counts: { discovery: number; jwks: number };
  publicKeyPem: string;
  sign(payloadOverrides?: Record<string, unknown>): string;
  signWith(key: { kid: string; privateKey: KeyObject }, payloadOverrides?: Record<string, unknown>): string;
  signHs256WithPublicKey(payloadOverrides?: Record<string, unknown>): string;
  rotateKeys(): { kid: string; privateKey: KeyObject };
  otherKey(): { kid: string; privateKey: KeyObject };
  close(): Promise<void>;
};

const TENANT_ID = "11111111-2222-3333-4444-555555555555";
const API_CLIENT_ID = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value), "utf8").toString("base64url");
}

function makeKey(kid: string): { kid: string; privateKey: KeyObject; publicKey: KeyObject } {
  const pair = generateKeyPairSync("rsa", { modulusLength: 2048 });
  return { kid, privateKey: pair.privateKey, publicKey: pair.publicKey };
}

function toJwk(key: { kid: string; publicKey: KeyObject }): Record<string, unknown> {
  const jwk = key.publicKey.export({ format: "jwk" });
  return { ...jwk, kid: key.kid, alg: "RS256", use: "sig" };
}

export async function startFakeEntraServer(): Promise<FakeEntraServer> {
  let current = makeKey("fake-entra-key-1");
  const other = makeKey("fake-entra-other-key");
  const counts = { discovery: 0, jwks: 0 };

  const server: Server = createServer((request, response) => {
    const path = new URL(request.url ?? "/", "http://127.0.0.1").pathname;
    if (path === `/${TENANT_ID}/v2.0/.well-known/openid-configuration`) {
      counts.discovery += 1;
      const issuer = `http://127.0.0.1:${addressPort(server)}/${TENANT_ID}/v2.0`;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(
        JSON.stringify({ issuer, jwks_uri: `http://127.0.0.1:${addressPort(server)}/${TENANT_ID}/discovery/v2.0/keys` }),
      );
      return;
    }
    if (path === `/${TENANT_ID}/discovery/v2.0/keys`) {
      counts.jwks += 1;
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ keys: [toJwk(current)] }));
      return;
    }
    response.writeHead(404, { "content-type": "application/json" });
    response.end(JSON.stringify({ error: "not_found" }));
  });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const authorityBaseUrl = `http://127.0.0.1:${addressPort(server)}`;
  const issuer = `${authorityBaseUrl}/${TENANT_ID}/v2.0`;

  function defaultPayload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    const now = Math.floor(Date.now() / 1000);
    return {
      iss: issuer,
      aud: API_CLIENT_ID,
      tid: TENANT_ID,
      oid: "faculty-oid-1",
      roles: ["Faculty"],
      name: "Test Faculty",
      preferred_username: "faculty@example.test",
      iat: now - 10,
      nbf: now - 10,
      exp: now + 600,
      ...overrides,
    };
  }

  function signWith(key: { kid: string; privateKey: KeyObject }, overrides: Record<string, unknown> = {}): string {
    const header = encodeJson({ alg: "RS256", typ: "JWT", kid: key.kid });
    const payload = encodeJson(defaultPayload(overrides));
    const signingInput = `${header}.${payload}`;
    const signature = cryptoSign("RSA-SHA256", Buffer.from(signingInput, "utf8"), key.privateKey).toString("base64url");
    return `${signingInput}.${signature}`;
  }

  return {
    authorityBaseUrl,
    tenantId: TENANT_ID,
    apiClientId: API_CLIENT_ID,
    issuer,
    counts,
    get publicKeyPem(): string {
      return current.publicKey.export({ format: "pem", type: "spki" }).toString();
    },
    sign: (overrides) => signWith(current, overrides),
    signWith,
    signHs256WithPublicKey: (overrides = {}) => {
      const pem = current.publicKey.export({ format: "pem", type: "spki" }).toString();
      const header = encodeJson({ alg: "HS256", typ: "JWT" });
      const payload = encodeJson(defaultPayload(overrides));
      const signingInput = `${header}.${payload}`;
      const signature = createHmac("sha256", pem).update(signingInput, "utf8").digest("base64url");
      return `${signingInput}.${signature}`;
    },
    rotateKeys: () => {
      current = makeKey("fake-entra-key-2");
      return { kid: current.kid, privateKey: current.privateKey };
    },
    otherKey: () => ({ kid: other.kid, privateKey: other.privateKey }),
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}

function addressPort(server: Server): number {
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("fake entra server has no port");
  }
  return address.port;
}
