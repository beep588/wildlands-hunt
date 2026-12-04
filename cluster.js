'use strict';
/**
 * Wildlands Hunt — Multi-Process Cluster Launcher
 * Spawns independent multi-core Node.js server nodes across consecutive ports
 * (e.g. 3000, 3001, 3002, 3003) — each supporting 1,000+ players across 20 realms!
 * Usage: node cluster.js  (or WORKERS=4 BASE_PORT=3000 node cluster.js)
 */
const cluster = require('cluster');
const os = require('os');

const BASE_PORT = Number(process.env.BASE_PORT || process.env.PORT) || 3000;
const WORKER_COUNT = Math.max(1, Math.min(Number(process.env.WORKERS) || Math.min(4, os.cpus().length), 8));

if (cluster.isPrimary) {
  console.log(`=== Wildlands Hunt Multi-Node Cluster (${WORKER_COUNT} processes • ${WORKER_COUNT * 1000} total player capacity) ===`);
  const allNodeUrls = [];
  for (let i = 0; i < WORKER_COUNT; i++) allNodeUrls.push(`http://localhost:${BASE_PORT + i}`);

  function forkNode(index) {
    const port = BASE_PORT + index;
    const peers = allNodeUrls.filter((_, j) => j !== index).join(',');
    const worker = cluster.fork({
      PORT: String(port),
      NODE_ID: `node-${index + 1}`,
      EXTRA_SERVER_NODES: peers
    });
    worker.on('exit', (code) => {
      console.warn(`[Cluster] node-${index + 1} (port ${port}) exited (${code}). Restarting in 1s...`);
      setTimeout(() => forkNode(index), 1000);
    });
  }

  for (let i = 0; i < WORKER_COUNT; i++) forkNode(i);
} else {
  require('./server.js');
}
