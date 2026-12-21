import { createHash, createHmac } from "node:crypto";

export interface BucketConfig {
  endpoint: string;
  bucket: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
}

const encode = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();

/**
 * A link that allows one action on one object until it expires (AWS Signature Version 4, which Tigris uses).
 * Whoever has the link can do that one thing; the secret key never leaves the server.
 */
export function signedUrl(config: BucketConfig, method: string, key: string, query: Record<string, string>, seconds: number, now = new Date()): string {
  const { protocol, host } = new URL(config.endpoint);
  const fullHost = `${config.bucket}.${host}`;
  const path = `/${key.split("/").map(encode).join("/")}`;
  const time = now.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const scope = `${time.slice(0, 8)}/${config.region}/s3/aws4_request`;
  const all: Record<string, string> = {
    ...query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${config.accessKeyId}/${scope}`,
    "X-Amz-Date": time,
    "X-Amz-Expires": String(Math.min(604_800, Math.max(1, Math.ceil(seconds)))),
    "X-Amz-SignedHeaders": "host",
  };
  const search = Object.entries(all).map(([k, v]) => `${encode(k)}=${encode(v)}`).sort().join("&");
  const request = [method, path, search, `host:${fullHost}`, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const text = ["AWS4-HMAC-SHA256", time, scope, createHash("sha256").update(request).digest("hex")].join("\n");
  const key4 = [scope.split("/")[0]!, config.region, "s3", "aws4_request"].reduce<string | Buffer>(hmac, `AWS4${config.secretAccessKey}`);
  return `${protocol}//${fullHost}${path}?${search}&X-Amz-Signature=${createHmac("sha256", key4).update(text).digest("hex")}`;
}

const unescapeXml = (text: string) =>
  text.replace(/&(lt|gt|quot|apos|amp|#(\d+)|#x([\da-f]+));/gi, (_all, name: string, dec?: string, hex?: string) =>
    dec ? String.fromCodePoint(Number(dec)) : hex ? String.fromCodePoint(parseInt(hex, 16)) : ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[name.toLowerCase()]!,
  );
const escapeXml = (text: string) => text.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
const tags = (xml: string, name: string) => [...xml.matchAll(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g"))].map((m) => m[1]!);
const tag = (xml: string, name: string) => unescapeXml(tags(xml, name)[0] ?? "");

export class BucketError extends Error {
  /** The HTTP status storage answered with, or 0 for no answer. Not named "status": it isn't our answer to the visitor. */
  answer: number;
  constructor(action: string, answer: number, code: string) {
    super(`Film storage could not ${action} (${answer ? `answer ${answer}${code && ` ${code}`}` : "no answer"})`);
    this.answer = answer;
  }
}

export interface Part {
  number: number;
  size: number;
  etag: string;
}

/** The few storage actions ROOMPLAY needs. */
export class Bucket {
  /** The address browsers send films to and play them from. */
  readonly origin: string;
  /** False after a failed request, until one succeeds. */
  healthy = true;
  private config: BucketConfig;

  constructor(config: BucketConfig) {
    this.config = config;
    const { protocol, host } = new URL(config.endpoint);
    this.origin = `${protocol}//${config.bucket}.${host}`;
  }

  link = (method: string, key: string, seconds: number, query: Record<string, string> = {}) => signedUrl(this.config, method, key, query, seconds);

  private async send(action: string, method: string, key: string, query: Record<string, string> = {}, body?: string, headers: Record<string, string> = {}) {
    for (let attempt = 1; ; attempt++) {
      const res = await fetch(this.link(method, key, 300, query), { method, body, headers, signal: AbortSignal.timeout(20_000) }).catch(() => null);
      if (res?.ok) {
        this.healthy = true;
        return res;
      }
      const code = res ? tag(await res.text().catch(() => ""), "Code") : "";
      if (attempt < 3 && (!res || res.status >= 500 || res.status === 429)) {
        await new Promise((r) => setTimeout(r, 400 * attempt));
        continue;
      }
      this.healthy = res?.status === 404 && !!key;
      throw new BucketError(action, res?.status ?? 0, code);
    }
  }

  put = async (key: string, body: string, type = "application/json") => void (await this.send("save", "PUT", key, {}, body, { "Content-Type": type }));
  remove = async (key: string) => void (await this.send("delete", "DELETE", key));

  /** The text of an object, or null if there is none. */
  async read(key: string): Promise<string | null> {
    try {
      return await (await this.send("read", "GET", key)).text();
    } catch (error) {
      if (error instanceof BucketError && error.answer === 404) {
        // A missing bucket also answers 404. Only a missing object is fine.
        await this.send("find the bucket", "GET", "", { "list-type": "2", "max-keys": "1" });
        return null;
      }
      throw error;
    }
  }

  async firstBytes(key: string, count: number): Promise<Buffer> {
    const res = await this.send("read", "GET", key, {}, undefined, { Range: `bytes=0-${count - 1}` });
    const reader = res.body!.getReader();
    const chunks: Uint8Array[] = [];
    for (let size = 0; size < count; ) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      size += value.length;
    }
    await reader.cancel().catch(() => {}); // In case the whole object was sent.
    return Buffer.concat(chunks).subarray(0, count);
  }

  async list(prefix: string): Promise<string[]> {
    const keys: string[] = [];
    let next = "";
    do {
      const xml = await (await this.send("list", "GET", "", { "list-type": "2", prefix, ...(next && { "continuation-token": next }) })).text();
      keys.push(...tags(xml, "Contents").map((c) => tag(c, "Key")));
      next = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextContinuationToken") : "";
    } while (next);
    return keys;
  }

  // Large uploads arrive in parts, sent by the browser with one signed link each.

  async startUpload(key: string, type: string): Promise<string> {
    const xml = await (await this.send("start an upload", "POST", key, { uploads: "" }, "", { "Content-Type": type })).text();
    const id = tag(xml, "UploadId");
    if (!id) throw new BucketError("start an upload", 200, "no upload id");
    return id;
  }
  partLink = (key: string, uploadId: string, part: number) => this.link("PUT", key, 3600, { partNumber: String(part), uploadId });

  async parts(key: string, uploadId: string): Promise<Part[]> {
    const parts: Part[] = [];
    let next = "";
    do {
      const xml = await (await this.send("list parts", "GET", key, { uploadId, ...(next && { "part-number-marker": next }) })).text();
      parts.push(...tags(xml, "Part").map((p) => ({ number: Number(tag(p, "PartNumber")), size: Number(tag(p, "Size")), etag: tag(p, "ETag") })));
      next = tag(xml, "IsTruncated") === "true" ? tag(xml, "NextPartNumberMarker") : "";
    } while (next);
    return parts.sort((a, b) => a.number - b.number);
  }

  async finishUpload(key: string, uploadId: string, parts: Part[]) {
    const list = parts.map((p) => `<Part><PartNumber>${p.number}</PartNumber><ETag>${escapeXml(p.etag)}</ETag></Part>`).join("");
    const res = await this.send("finish an upload", "POST", key, { uploadId }, `<CompleteMultipartUpload>${list}</CompleteMultipartUpload>`, { "Content-Type": "application/xml" });
    // This action can answer 200 and still carry an error.
    const code = tag(await res.text(), "Code");
    if (code) throw new BucketError("finish an upload", 200, code);
  }
  cancelUpload = async (key: string, uploadId: string) => void (await this.send("cancel an upload", "DELETE", key, { uploadId }));

  async unfinishedUploads(): Promise<{ key: string; id: string }[]> {
    const xml = await (await this.send("list uploads", "GET", "", { uploads: "" })).text();
    return tags(xml, "Upload").map((u) => ({ key: tag(u, "Key"), id: tag(u, "UploadId") }));
  }

  // Bucket rules

  private async rule(action: string, name: string, xml: string) {
    await this.send(action, "PUT", "", { [name]: "" }, xml, { "Content-Type": "application/xml", "Content-MD5": createHash("md5").update(xml).digest("base64") });
  }
  /** Lets pages from ROOMPLAY's own address, and no other, send parts straight to the bucket. */
  allowOrigin = (origin: string) =>
    this.rule(
      "set its sharing rule",
      "cors",
      `<CORSConfiguration><CORSRule><AllowedOrigin>${escapeXml(origin)}</AllowedOrigin><AllowedMethod>GET</AllowedMethod><AllowedMethod>PUT</AllowedMethod><AllowedMethod>DELETE</AllowedMethod><AllowedHeader>*</AllowedHeader><MaxAgeSeconds>3600</MaxAgeSeconds></CORSRule></CORSConfiguration>`,
    );
  /** A safety net: storage deletes forgotten films by itself, even while ROOMPLAY is asleep. */
  expireAfter = (prefix: string, days: number) =>
    this.rule(
      "set its clean-up rule",
      "lifecycle",
      `<LifecycleConfiguration><Rule><ID>roomplay</ID><Filter><Prefix>${escapeXml(prefix)}</Prefix></Filter><Status>Enabled</Status><Expiration><Days>${days}</Days></Expiration></Rule></LifecycleConfiguration>`,
    );
}
