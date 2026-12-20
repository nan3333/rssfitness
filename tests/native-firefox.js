import { firefox } from "playwright";
import path from "node:path";
import net from "node:net";
import { setTimeout as delay } from "node:timers/promises";

// Load a temporary extension and read its verdict using the local Firefox debugger.
export async function firefoxVerdict(
  dir,
  id,
  profile,
  uuid = crypto.randomUUID(),
) {
  const port = 22000 + Math.floor(Math.random() * 20000);
  const ctx = await firefox.launchPersistentContext(profile, {
    args: ["-start-debugger-server", String(port)],
    firefoxUserPrefs: {
      "devtools.debugger.remote-enabled": true,
      "devtools.debugger.force-local": true,
      "devtools.debugger.prompt-connection": false,
      "extensions.webextensions.uuids": JSON.stringify({
        [id]: uuid,
      }),
    },
  });
  let socket;
  try {
    for (let i = 0; i < 30; i++) {
      socket = net.createConnection(port, "127.0.0.1");
      if (
        await new Promise((r) => {
          socket.once("error", () => r(false));
          socket.once("connect", () => r(true));
        })
      )
        break;
      await delay(100);
    }
    let buf = Buffer.alloc(0);
    const messages = [];
    socket.on("data", (b) => {
      buf = Buffer.concat([buf, b]);
      while (buf.indexOf(":") > 0) {
        const p = buf.indexOf(":"),
          end = p + 1 + Number(buf.subarray(0, p));
        if (buf.length < end) break;
        messages.push(JSON.parse(buf.subarray(p + 1, end)));
        buf = buf.subarray(end);
      }
    });
    async function request(to, type, params = {}) {
      if (type) {
        const json = JSON.stringify({ to, type, ...params });
        socket.write(Buffer.byteLength(json) + ":" + json);
      }
      for (let i = 0; i < 100; i++) {
        const n = messages.findIndex(
          (m) => m.from === to && (type !== "listTabs" || m.tabs),
        );
        if (n >= 0) {
          const msg = messages.splice(n, 1)[0];
          if (msg.error) throw Error(msg.message);
          return msg;
        }
        await delay(50);
      }
      throw Error("Firefox debugger did not respond");
    }
    await request("root");
    const { addonsActor } = await request("root", "getRoot");
    await request(addonsActor, "installTemporaryAddon", {
      addonPath: path.resolve(dir),
    });
    const page = await ctx.newPage();
    const target = "moz-extension://" + uuid + "/reader.html";
    page.goto(target, { timeout: 5000 }).catch(() => {});
    let title;
    for (let i = 0; i < 65; i++) {
      await delay(150);
      title = (await request("root", "listTabs")).tabs.find(
        (t) => t.url === target,
      )?.title;
      if (title?.match(/^(PASS|FAIL)/)) break;
    }
    return title;
  } finally {
    socket?.destroy();
    await ctx.close();
  }
}
