import net from "node:net";
import { spawn } from "node:child_process";

const host = "127.0.0.1";

const holder = net.createServer();
await new Promise<void>((resolve, reject) => {
  holder.once("error", reject);
  holder.listen(0, host, () => resolve());
});

const address = holder.address();
if (!address || typeof address === "string") throw new Error("Could not determine the test lock port.");
const port = address.port;

const child = spawn(process.execPath, ["--import", "tsx", "src/telegram-main.ts"], {
  cwd: process.cwd(),
  windowsHide: true,
  stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GACM_TELEGRAM_LOCK_PORT: String(port) }
});

let stdout = "";
let stderr = "";
child.stdout?.on("data", (d) => { stdout += String(d); });
child.stderr?.on("data", (d) => { stderr += String(d); });

const code = await new Promise<number | null>((resolve) => child.once("close", resolve));
await new Promise<void>((resolve) => holder.close(() => resolve()));

if (code !== 2 || !stderr.includes("second instance refused")) {
  console.error(JSON.stringify({ pass: false, code, stdout, stderr }, null, 2));
  process.exit(1);
}

console.log(JSON.stringify({
  pass: true,
  duplicateInstanceRefused: true,
  exitCode: code
}, null, 2));
