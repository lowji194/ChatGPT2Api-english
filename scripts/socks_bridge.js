/**
 * socks_bridge.js — Chuyển đổi SOCKS5 có User/Pass thành HTTP Proxy cục bộ cho Playwright/Chromium
 */

import http from "node:http";
import { SocksClient } from "socks";

export function parseProxyUrl(proxyStr) {
  if (!proxyStr || typeof proxyStr !== "string") return null;
  try {
    const u = new URL(proxyStr);
    const protocol = u.protocol.toLowerCase();
    const isSocks = protocol.startsWith("socks");
    return {
      isSocks,
      protocol,
      host: u.hostname,
      port: Number(u.port) || (isSocks ? 1080 : 80),
      username: u.username ? decodeURIComponent(u.username) : undefined,
      password: u.password ? decodeURIComponent(u.password) : undefined,
      raw: proxyStr,
    };
  } catch {
    return null;
  }
}

export function startProxyBridge(proxyStr) {
  return new Promise((resolve, reject) => {
    const parsed = parseProxyUrl(proxyStr);
    if (!parsed) {
      return resolve({ httpProxyUrl: null, close: async () => {} });
    }

    // Nếu là HTTP thông thường và không cần bridge
    if (!parsed.isSocks) {
      return resolve({ httpProxyUrl: parsed.raw, close: async () => {} });
    }

    const socksConfig = {
      ipaddress: parsed.host,
      port: parsed.port,
      type: 5,
    };
    if (parsed.username) socksConfig.userId = parsed.username;
    if (parsed.password) socksConfig.password = parsed.password;

    const server = http.createServer((req, res) => {
      try {
        const u = new URL(req.url);
        const port = Number(u.port) || 80;
        const host = u.hostname;
        SocksClient.createConnection({
          proxy: socksConfig,
          command: "connect",
          destination: { host, port },
        }).then((info) => {
          const socksSocket = info.socket;
          socksSocket.write(`${req.method} ${u.pathname}${u.search} HTTP/1.1\r\n`);
          for (const [k, v] of Object.entries(req.headers)) {
            if (k.toLowerCase() === "proxy-connection") continue;
            socksSocket.write(`${k}: ${v}\r\n`);
          }
          socksSocket.write("\r\n");
          req.pipe(socksSocket);
          socksSocket.pipe(res);
        }).catch((err) => {
          res.writeHead(502);
          res.end("Bad Gateway: " + err.message);
        });
      } catch (err) {
        res.writeHead(500);
        res.end("Internal Server Error: " + err.message);
      }
    });

    server.on("connect", (req, clientSocket, head) => {
      const [host, portStr] = req.url.split(":");
      const port = Number(portStr) || 443;

      SocksClient.createConnection({
        proxy: socksConfig,
        command: "connect",
        destination: { host, port },
      }).then((info) => {
        const socksSocket = info.socket;
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head && head.length) socksSocket.write(head);
        socksSocket.pipe(clientSocket);
        clientSocket.pipe(socksSocket);

        socksSocket.on("error", () => clientSocket.destroy());
        clientSocket.on("error", () => socksSocket.destroy());
      }).catch((err) => {
        clientSocket.write("HTTP/1.1 502 Bad Gateway\r\n\r\n");
        clientSocket.destroy();
      });
    });

    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      resolve({
        httpProxyUrl: `http://127.0.0.1:${port}`,
        close: () => new Promise((res) => server.close(res)),
      });
    });

    server.on("error", reject);
  });
}
