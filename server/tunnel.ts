import { spawn } from "node:child_process";

const ADDRESS = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/;
const WAIT_MS = 45_000;

/** Opens a free Cloudflare quick tunnel to this server, and resolves with its public address. */
export function openTunnel(port: number, onStopped: () => void): Promise<{ url: string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const child = spawn("cloudflared", ["tunnel", "--no-autoupdate", "--url", `http://127.0.0.1:${port}`], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    let output = "";
    let url = "";
    let closing = false;
    const close = () => {
      closing = true;
      child.kill();
    };
    const timer = setTimeout(() => {
      close();
      reject(new Error("Cloudflare gave no address in time. Check your internet, then try again."));
    }, WAIT_MS);
    const read = (chunk: Buffer) => {
      if (url) return;
      output = (output + chunk.toString()).slice(-20_000);
      const found = ADDRESS.exec(output);
      if (!found) return;
      url = found[0];
      clearTimeout(timer);
      resolve({ url, close });
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      reject(
        error.code === "ENOENT"
          ? new Error("The free tool cloudflared is not installed. Open Command Prompt, run\n      winget install --id Cloudflare.cloudflared\n    then close this window and try again.")
          : error,
      );
    });
    child.on("exit", (code) => {
      clearTimeout(timer);
      if (!url) reject(new Error(`cloudflared stopped before giving an address (code ${code}).`));
      else if (!closing) onStopped();
    });
  });
}
