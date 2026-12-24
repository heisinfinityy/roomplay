import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openTunnel } from "./tunnel.ts";

const share = process.argv.includes("--share");
try {
  const config = loadConfig();
  const app = createApp(config);
  await app.listen();
  let closeTunnel = () => {};

  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    closeTunnel();
    void app.close().then(() => process.exit(0));
  };
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, stop);
  process.on("exit", () => closeTunnel());

  if (config.siteOrigin) console.log(`ROOMPLAY is running: ${config.siteOrigin}`);
  else {
    console.log(`\n  ROOMPLAY is running.\n\n  On this computer, open:  http://localhost:${config.port}`);
    if (!process.env.HOST_PASSCODE) console.log(`  Host passcode:           ${config.hostPasscode}   (sign up with it to get the owner account; keep it private)`);
  }
  if (share) {
    console.log("\n  Getting a public address...");
    try {
      const tunnel = await openTunnel(config.port, () => {
        config.publicUrl = null;
        console.log("\n  The public address stopped working. Close this window and start again.\n");
      });
      closeTunnel = tunnel.close;
      config.publicUrl = tunnel.url;
      console.log(`  Public address:          ${tunnel.url}`);
      console.log("\n  Open a room, then use Invite. The link already has the public address.");
      console.log("  To host from your phone instead, open the public address there.");
    } catch (error) {
      console.log(`\n  No public address: ${(error as Error).message}\n  ROOMPLAY still works on this computer.`);
    }
  }
  if (!config.siteOrigin) console.log("\n  Keep this window open. Press Ctrl+C to stop.\n");
} catch (error) {
  const { code, message } = error as NodeJS.ErrnoException;
  console.error(code === "EADDRINUSE" ? "ROOMPLAY can't start: it seems to be running already. Close the other ROOMPLAY window first." : `ROOMPLAY can't start: ${message}`);
  process.exit(1);
}
