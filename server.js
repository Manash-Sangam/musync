const { WebSocketServer } = require('ws');
const http = require('http');

const PORT = process.env.PORT || 8082;
const server = http.createServer((req, res) => {
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Audio Sync WebSocket Relay Server is running.\n');
});

const wss = new WebSocketServer({ server });

// Map to track connected clients: clientId -> { ws, role }
const clients = new Map();

wss.on('connection', (ws, req) => {
  const ip = req.socket.remoteAddress;
  let clientId = `client_${Math.random().toString(36).substring(2, 9)}`;
  let clientRole = 'unknown';

  console.log(`[Server] New connection from ${ip}, assigned temp ID: ${clientId}`);

  clients.set(clientId, { ws, role: clientRole });

  ws.on('message', (message) => {
    try {
      const data = JSON.parse(message.toString());

      switch (data.type) {
        case 'register': {
          clientRole = data.role; // 'host' or 'receiver'
          if (data.clientId) {
            // Keep the ID requested by the client if provided
            clients.delete(clientId);
            clientId = data.clientId;
          }
          clients.set(clientId, { ws, role: clientRole });
          console.log(`[Server] Client ${clientId} registered as ${clientRole}`);
          break;
        }

        case 'ping': {
          // A receiver is pinging the host. Forward to the host.
          const pingPayload = JSON.stringify({
            type: 'ping',
            t1: data.t1,
            receiverId: clientId, // Attach receiver ID so Host knows who to pong
          });

          let hostFound = false;
          for (const [id, client] of clients.entries()) {
            if (client.role === 'host' && client.ws.readyState === ws.OPEN) {
              client.ws.send(pingPayload);
              hostFound = true;
            }
          }

          if (!hostFound) {
            // If no host is registered, echo back immediately as a fallback NTP pong
            const now = Date.now();
            ws.send(JSON.stringify({
              type: 'pong',
              t1: data.t1,
              t2: now,
              t4: now,
              receiverId: clientId,
              warning: 'No host registered; using server clock as fallback master.'
            }));
          }
          break;
        }

        case 'pong': {
          // Pong from host. Route back to the specific receiver.
          const targetReceiverId = data.receiverId;
          const receiver = clients.get(targetReceiverId);

          if (receiver && receiver.ws.readyState === ws.OPEN) {
            receiver.ws.send(JSON.stringify({
              type: 'pong',
              t1: data.t1,
              t2: data.t2,
              t4: data.t4,
            }));
          } else {
            console.warn(`[Server] Could not route pong back. Receiver ${targetReceiverId} not found or closed.`);
          }
          break;
        }

        case 'audio-chunk': {
          // Broadcast audio chunk to all receiver clients
          const chunkPayload = JSON.stringify({
            type: 'audio-chunk',
            chunkId: data.chunkId,
            scheduledTime: data.scheduledTime,
            audioData: data.audioData,
          });

          let receiverCount = 0;
          for (const [id, client] of clients.entries()) {
            if (client.role === 'receiver' && id !== clientId && client.ws.readyState === ws.OPEN) {
              client.ws.send(chunkPayload);
              receiverCount++;
            }
          }
          break;
        }

        case 'preload-audio': {
          // Broadcast the full base64 audio file to all receiver clients
          const preloadPayload = JSON.stringify({
            type: 'preload-audio',
            fileName: data.fileName,
            audioData: data.audioData,
          });

          console.log(`[Server] Broadcasting preload-audio: ${data.fileName} (${(data.audioData.length / 1024 / 1024).toFixed(2)} MB base64)`);
          for (const [id, client] of clients.entries()) {
            if (client.role === 'receiver' && id !== clientId && client.ws.readyState === ws.OPEN) {
              client.ws.send(preloadPayload);
            }
          }
          break;
        }

        case 'control': {
          // Broadcast play/stop/pause/SCHEDULE_PLAY commands to all receivers
          const controlPayload = JSON.stringify({
            type: 'control',
            command: data.command,
            startMasterTime: data.startMasterTime,
            target_time: data.target_time,
          });

          console.log(`[Server] Broadcasting control command: ${data.command} (StartMasterTime: ${data.startMasterTime}, TargetTime: ${data.target_time})`);
          for (const [id, client] of clients.entries()) {
            if (client.role === 'receiver' && id !== clientId && client.ws.readyState === ws.OPEN) {
              client.ws.send(controlPayload);
            }
          }
          break;
        }

        case 'client-ready': {
          // Relays the ready confirmation back to the host client(s)
          const readyPayload = JSON.stringify({
            type: 'client-ready',
            receiverId: clientId,
            fileName: data.fileName,
            syncLocked: data.syncLocked,
            preloaded: data.preloaded,
          });
          console.log(`[Server] Relaying client-ready notification from receiver: ${clientId} (Locked: ${data.syncLocked}, Preloaded: ${data.preloaded})`);
          for (const [id, client] of clients.entries()) {
            if (client.role === 'host' && client.ws.readyState === ws.OPEN) {
              client.ws.send(readyPayload);
            }
          }
          break;
        }

        default:
          console.warn(`[Server] Unknown message type: ${data.type}`);
      }
    } catch (err) {
      console.error('[Server] Error processing message:', err);
    }
  });

  ws.on('close', () => {
    console.log(`[Server] Connection closed: ${clientId} (${clientRole})`);
    clients.delete(clientId);
  });

  ws.on('error', (err) => {
    console.error(`[Server] Error on socket ${clientId}:`, err);
  });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`[Server] Audio Sync Server is listening on port ${PORT}`);
  console.log(`[Server] Broadcast Address: ws://YOUR_LOCAL_IP:${PORT}`);
});
