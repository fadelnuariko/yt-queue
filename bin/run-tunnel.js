#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const PROJECT_DIR = path.resolve(__dirname, '..');
require('dotenv').config({ path: path.join(PROJECT_DIR, '.env') });

const PORT = Number(process.env.PORT) || 3000;
const DATA_DIR = path.join(PROJECT_DIR, 'data');
const TUNNEL_URL_FILE = path.join(DATA_DIR, 'tunnel-url.txt');
const CLOUDFLARED_BIN = process.env.CLOUDFLARED_BIN || '/opt/homebrew/bin/cloudflared';
const URL_REGEX = /https:\/\/[a-z0-9-]+\.trycloudflare\.com/i;

fs.mkdirSync(DATA_DIR, { recursive: true });

function clearTunnelFile() {
  try {
    if (fs.existsSync(TUNNEL_URL_FILE)) {
      fs.unlinkSync(TUNNEL_URL_FILE);
    }
  } catch {
    // ignore
  }
}

function writeTunnelUrl(url) {
  try {
    const tmp = `${TUNNEL_URL_FILE}.tmp`;
    fs.writeFileSync(tmp, `${url}\n`, 'utf8');
    fs.renameSync(tmp, TUNNEL_URL_FILE);
  } catch (err) {
    console.error('[tunnel] Failed to write tunnel URL:', err.message);
  }
}

clearTunnelFile();

const targetUrl = `http://127.0.0.1:${PORT}`;
console.log(`[tunnel] Starting cloudflared tunnel -> ${targetUrl}`);

const child = spawn(
  CLOUDFLARED_BIN,
  ['tunnel', '--no-autoupdate', '--url', targetUrl],
  {
    stdio: ['ignore', 'pipe', 'pipe'],
  }
);

function handleChunk(chunk, stream) {
  const text = chunk.toString('utf8');
  stream.write(text);
  const match = text.match(URL_REGEX);
  if (match) {
    const url = match[0];
    writeTunnelUrl(url);
    console.log(`[tunnel] Active URL captured: ${url}`);
  }
}

child.stdout.on('data', (chunk) => handleChunk(chunk, process.stdout));
child.stderr.on('data', (chunk) => handleChunk(chunk, process.stderr));

function shutdown(signal) {
  console.log(`[tunnel] Received ${signal}, stopping cloudflared...`);
  clearTunnelFile();
  if (!child.killed) {
    child.kill('SIGTERM');
  }
  setTimeout(() => process.exit(0), 500);
}

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

child.on('exit', (code, signal) => {
  clearTunnelFile();
  console.log(`[tunnel] cloudflared exited (code=${code}, signal=${signal})`);
  process.exit(code ?? 1);
});

child.on('error', (err) => {
  clearTunnelFile();
  console.error('[tunnel] Failed to spawn cloudflared:', err.message);
  process.exit(1);
});
