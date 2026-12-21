import { createHash, createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

/**
 * A small stand-in for Tigris, kept in memory. It refuses requests that aren't signed correctly or have expired,
 * and follows the bucket's sharing rule, so tests fail where the real service would refuse.
 */
export class FakeBucket {
  objects = new Map<string, { body: Buffer; type: string }>();
  uploads = new Map<string, { key: string; type: string; parts: Map<number, Buffer> }>();
  origins: string[] = [];
  lifecycle = "";
  /** Requests that count against the free allowance. */
  writes = 0;
  reads = 0;
  /** Makes the next requests fail with this status. */
  failNext: number[] = [];
  readonly keyId = "tid_test";
  readonly secret = "tsec_test";
  readonly name = "films";
  private server = createServer((req, res) => void this.answer(req, res));

  async listen(port = 0) {
    await new Promise<void>((r) => this.server.listen(port, "127.0.0.1", r));
    return (this.server.address() as AddressInfo).port;
  }
  close = () => (this.server.closeAllConnections(), new Promise((r) => this.server.close(r)));

  private signed(req: IncomingMessage, host: string) {
    const [path, search = ""] = req.url!.split("?");
    const pairs = search.split("&").filter((p) => !p.startsWith("X-Amz-Signature="));
    const q = new URLSearchParams(search);
    const [id, date, region, service, end] = (q.get("X-Amz-Credential") ?? "").split("/");
    if (id !== this.keyId || !q.get("X-Amz-Signature")) return false;
    const time = q.get("X-Amz-Date")!;
    const made = Date.parse(time.replace(/(....)(..)(..T..)(..)(..Z)/, "$1-$2-$3:$4:$5"));
    if (Date.now() > made + Number(q.get("X-Amz-Expires")) * 1000) return false;
    const canonical = `${req.method}\n${path}\n${[...pairs].sort().join("&")}\nhost:${host}\n\nhost\nUNSIGNED-PAYLOAD`;
    const toSign = `AWS4-HMAC-SHA256\n${time}\n${date}/${region}/${service}/${end}\n${createHash("sha256").update(canonical).digest("hex")}`;
    let key: Buffer = Buffer.from(`AWS4${this.secret}`);
    for (const piece of [date!, region!, service!, end!]) key = createHmac("sha256", key).update(piece).digest();
    return createHmac("sha256", key).update(toSign).digest("hex") === q.get("X-Amz-Signature");
  }

  private async answer(req: IncomingMessage, res: ServerResponse) {
    const chunks: Buffer[] = [];
    try {
      for await (const c of req) chunks.push(c as Buffer);
    } catch {
      return;
    }
    const body = Buffer.concat(chunks);
    const host = String(req.headers["x-test-host"] ?? req.headers.host);
    const url = new URL(req.url!, "http://x");
    const q = url.searchParams;
    const key = decodeURIComponent(url.pathname.slice(1));
    const origin = req.headers.origin;
    if (origin && this.origins.includes(origin)) res.setHeader("Access-Control-Allow-Origin", origin);
    const say = (status: number, text: string | Buffer = "", headers: Record<string, string> = {}) => res.writeHead(status, headers).end(text);
    const fail = (status: number, code: string) => say(status, `<Error><Code>${code}</Code></Error>`);
    if (req.method === "OPTIONS") {
      if (!origin || !this.origins.includes(origin)) return fail(403, "CORS");
      return say(200, "", { "Access-Control-Allow-Methods": "GET, PUT, DELETE", "Access-Control-Allow-Headers": "*" });
    }
    if (!host.startsWith(`${this.name}.`)) return fail(404, "NoSuchBucket");
    if (!this.signed(req, host)) return fail(403, "SignatureDoesNotMatch");
    if (this.failNext.length) return fail(this.failNext.shift()!, "Injected");
    if (req.method === "GET" && key && !q.has("uploadId")) this.reads++;
    else if (req.method !== "DELETE") this.writes++;

    const upload = this.uploads.get(q.get("uploadId") ?? "");
    if (q.has("uploadId") && !upload) return fail(404, "NoSuchUpload");
    if (!key) {
      if (q.has("cors") || q.has("lifecycle")) {
        if (createHash("md5").update(body).digest("base64") !== req.headers["content-md5"]) return fail(400, "BadDigest");
        if (q.has("cors")) this.origins = [...String(body).matchAll(/<AllowedOrigin>(.*?)</g)].map((m) => m[1]!);
        else this.lifecycle = String(body);
        return say(200);
      }
      if (q.has("uploads")) return say(200, `<R>${[...this.uploads].map(([id, u]) => `<Upload><Key>${u.key}</Key><UploadId>${id}</UploadId></Upload>`).join("")}</R>`);
      const keys = [...this.objects.keys()].filter((k) => k.startsWith(q.get("prefix") ?? "")).sort();
      const from = Number(q.get("continuation-token") ?? 0); // Pages of two, to exercise paging
      const more = keys.length > from + 2;
      return say(200, `<R>${keys.slice(from, from + 2).map((k) => `<Contents><Key>${k}</Key></Contents>`).join("")}<IsTruncated>${more}</IsTruncated>${more ? `<NextContinuationToken>${from + 2}</NextContinuationToken>` : ""}</R>`);
    }
    const etag = (b: Buffer) => `"${createHash("md5").update(b).digest("hex")}"`;
    if (req.method === "POST" && q.has("uploads")) {
      const id = `up/${this.uploads.size + 1}+x=`; // Awkward characters on purpose
      this.uploads.set(id, { key, type: String(req.headers["content-type"]), parts: new Map() });
      return say(200, `<R><UploadId>${id}</UploadId></R>`);
    }
    if (upload && upload.key !== key) return fail(404, "NoSuchUpload");
    if (upload && req.method === "PUT") {
      upload.parts.set(Number(q.get("partNumber")), body);
      return say(200, "", { ETag: etag(body) });
    }
    if (upload && req.method === "GET") {
      return say(200, `<R>${[...upload.parts].map(([n, b]) => `<Part><PartNumber>${n}</PartNumber><ETag>${etag(b).replaceAll('"', "&quot;")}</ETag><Size>${b.length}</Size></Part>`).join("")}<IsTruncated>false</IsTruncated></R>`);
    }
    if (upload && req.method === "DELETE") return void (this.uploads.delete(q.get("uploadId")!), say(204));
    if (upload && req.method === "POST") {
      const wanted = [...String(body).matchAll(/<PartNumber>(\d+)<\/PartNumber><ETag>(.*?)<\/ETag>/g)];
      const parts = wanted.map(([, n, tag]) => ({ b: upload.parts.get(Number(n)), tag: tag!.replaceAll("&#34;", '"') }));
      if (parts.some((p) => !p.b || etag(p.b) !== p.tag)) return say(200, "<Error><Code>InvalidPart</Code></Error>");
      if (parts.slice(0, -1).some((p) => p.b!.length < 5 * 1024 * 1024)) return fail(400, "EntityTooSmall");
      this.objects.set(key, { body: Buffer.concat(parts.map((p) => p.b!)), type: upload.type });
      this.uploads.delete(q.get("uploadId")!);
      return say(200, "<R><ETag>x</ETag></R>");
    }
    if (req.method === "PUT") return void (this.objects.set(key, { body, type: String(req.headers["content-type"] ?? "") }), say(200, "", { ETag: etag(body) }));
    if (req.method === "DELETE") return void (this.objects.delete(key), say(204));
    const object = this.objects.get(key);
    if (!object) return fail(404, "NoSuchKey");
    const range = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
    const headers = { "Content-Type": object.type, "Accept-Ranges": "bytes" };
    if (!range) return say(200, object.body, headers);
    const [start, end] = [Number(range[1]), Math.min(range[2] ? Number(range[2]) : Infinity, object.body.length - 1)];
    say(206, object.body.subarray(start, end + 1), { ...headers, "Content-Range": `bytes ${start}-${end}/${object.body.length}` });
  }
}
