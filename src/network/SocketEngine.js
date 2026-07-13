/**
 * SocketEngine.js
 * 
 * A unified autonomous Peer-to-Peer networking abstraction layer.
 * Bridges raw TCP sockets (for Control and File Preloads) and UDP sockets (for low-latency Sync).
 * Uses Multicast DNS (mDNS) ZeroConf for automated party discovery.
 */

import { Platform } from 'react-native';
import PlaybackScheduler from '../audio/PlaybackScheduler';

const TcpSocket = Platform.OS !== 'web'
  ? (require('react-native-tcp-socket').default || require('react-native-tcp-socket'))
  : null;
const dgram = Platform.OS !== 'web' ? require('react-native-udp') : null;
const Zeroconf = Platform.OS !== 'web'
  ? (require('react-native-zeroconf').default || require('react-native-zeroconf'))
  : null;

class SocketEngine {
  constructor() {
    this.clientId = `node_${Math.random().toString(36).substring(2, 7)}`;
    this.role = 'unknown';
    this.hostIp = null;
    this.receiverAddresses = new Set();
    this.clientSockets = new Set();
    this.clientSocketsMap = new Map(); // Maps clientId -> TCP socket
    this.receiverIps = new Map(); // Maps receiverId -> remote IP for unicast routing
    this.tcpServer = null;
    this.tcpClient = null;
    this.udpSocket = null;
    this.zeroconf = Zeroconf ? new Zeroconf() : null;
    this.publishedServiceName = null;
    this.onMessageCallback = null;
    this.onDisconnectCallback = null;

    // Decentralized Queue & Asset Preloading state ledgers
    this.queue = [];
    this.governanceMode = 'dictator'; // 'dictator' | 'democratic'
    this.queueBroadcastTimeout = null;
    this.trackAssets = new Map(); // hash -> { fileName, audioData }
    this.preloadedHashes = new Set(); // hashes preloaded on this receiver
    this.nextTrackPreloadQueried = false;
    this.onProgressCallback = null;
    this.isPreloading = false;
    this.expectedBytes = 0;
  }

  /**
   * Connect to the target IP as a receiver or spin up a local TCP Control Server as host.
   * @param {string} hostIp - The IP of the host (ignored if role is host)
   * @param {string} role - 'host' | 'receiver'
   * @param {function} onMessage - Callback for incoming parsed data messages
   * @param {function} onDisconnect - Callback for socket close events
   * @param {string} deviceName - Host's broadcast name for mDNS discovery (Host only)
   */
  connect(hostIp, role, onMessage, onDisconnect, deviceName) {
    this.disconnect();

    this.role = role;
    this.onMessageCallback = onMessage;
    this.onDisconnectCallback = onDisconnect;
    this.receiverAddresses = new Set();
    this.clientSockets = new Set();

    if (Platform.OS === 'web') {
      console.warn('[SocketEngine] P2P Local server is not supported on Web fallback.');
      return;
    }

    if (this.role === 'host') {
      console.log(`[SocketEngine] Starting TCP Control Server on 50007 and UDP on 50006...`);

      // 1. Initialize Host TCP Server
      try {
        this.tcpServer = TcpSocket.createServer((socket) => {
          console.log(`[SocketEngine] Receiver connected from ${socket.remoteAddress}:${socket.remotePort}`);
          this.clientSockets.add(socket);
          
          if (socket.remoteAddress) {
            // Strip any IPv6 loopback prefix from raw remoteAddress if present
            const cleanIp = socket.remoteAddress.replace(/^.*:/, '');
            this.receiverAddresses.add(cleanIp);
          }

          let dataBuffer = '';
          socket.on('data', (chunk) => {
            dataBuffer += chunk.toString();
            let index = dataBuffer.indexOf('\n');
            while (index !== -1) {
              const msg = dataBuffer.substring(0, index).trim();
              dataBuffer = dataBuffer.substring(index + 1);
              if (msg) {
                try {
                  const parsed = JSON.parse(msg);
                  parsed._transport = 'tcp';
                  
                  if (parsed.type === 'register') {
                    socket._clientId = parsed.clientId;
                    parsed.receiverId = parsed.clientId;
                    this.clientSocketsMap.set(parsed.clientId, socket); // Save client-to-socket map
                    console.log(`[SocketEngine] Registered client: ${parsed.clientId}`);
                  } else {
                    parsed.receiverId = socket._clientId || 'unknown';
                  }

                  // Handle Host queue governance & look-ahead file requests
                  if (this.role === 'host') {
                    if (parsed.type === 'QUEUE_ADD_REQUEST') {
                      this.addTrackToQueue(parsed.track, parsed.receiverId);
                    } else if (parsed.type === 'VOTE_TOGGLE') {
                      this.toggleVote(parsed.trackUuid, parsed.receiverId);
                    } else if (parsed.type === 'HAS_FILE_RESPONSE') {
                      if (!parsed.hasFile) {
                        const asset = this.trackAssets.get(parsed.hash);
                        if (asset) {
                          console.log(`[SocketEngine] Receiver ${parsed.receiverId} lacks next asset ${parsed.hash}. Streaming background preload...`);
                          this.sendToClient(parsed.receiverId, {
                            type: 'preload-audio',
                            fileName: asset.fileName,
                            audioData: asset.audioData,
                            hash: parsed.hash
                          });
                        }
                      }
                    }
                  }

                  if (this.onMessageCallback) {
                    this.onMessageCallback(parsed);
                  }
                } catch (err) {
                  console.error('[SocketEngine] TCP server parse error:', err);
                }
              }
              index = dataBuffer.indexOf('\n');
            }
          });

          socket.on('close', () => {
            console.log(`[SocketEngine] Connection closed for receiver: ${socket._clientId || 'unknown'}`);
            this.clientSockets.delete(socket);
            if (socket._clientId) {
              this.clientSocketsMap.delete(socket._clientId);
              if (this.onMessageCallback) {
                this.onMessageCallback({
                  type: 'client-disconnect',
                  receiverId: socket._clientId
                });
              }
            }
          });

          socket.on('error', (err) => {
            console.error('[SocketEngine] Client TCP connection error:', err);
            this.clientSockets.delete(socket);
            if (socket._clientId) {
              this.clientSocketsMap.delete(socket._clientId);
              if (this.onMessageCallback) {
                this.onMessageCallback({
                  type: 'client-disconnect',
                  receiverId: socket._clientId
                });
              }
            }
          });
        });

        // Add explicit error handler to the server to prevent crashing on EADDRINUSE
        this.tcpServer.on('error', (err) => {
          console.error('[SocketEngine] TCP Control Server error:', err);
        });

        this.tcpServer.listen({ port: 50007, host: '0.0.0.0' }, () => {
          console.log('[SocketEngine] TCP Server listening on port 50007');
        });
      } catch (err) {
        console.error('[SocketEngine] TCP Server setup failed:', err);
      }

      // 2. Initialize Host UDP Sync Listener
      try {
        this.udpSocket = dgram.createSocket({ type: 'udp4', debug: false });
        
        // Add error handler immediately to intercept socket closing/binding exceptions
        this.udpSocket.on('error', (err) => {
          // Avoid printing noise if the error is just setBroadcast after close
          if (err && err.message === 'Socket is closed') {
            console.log('[SocketEngine] Host UDP socket closed gracefully.');
            return;
          }
          console.error('[SocketEngine] Host UDP socket error:', err);
        });

        this.udpSocket.on('message', (msg, rinfo) => {
          const rxTime = PlaybackScheduler.getPreciseTime();
          try {
            const parsed = JSON.parse(msg.toString());
            parsed._transport = 'udp';
            parsed.rxTime = rxTime;
            if (rinfo && rinfo.address) {
              const cleanIp = rinfo.address.replace(/^.*:/, '');
              this.receiverAddresses.add(cleanIp);
              if (parsed.receiverId) {
                this.receiverIps.set(parsed.receiverId, cleanIp);
              }
            }
            if (this.onMessageCallback) {
              this.onMessageCallback(parsed);
            }
          } catch (err) {
            console.error('[SocketEngine] UDP packet parse error:', err);
          }
        });

        this.udpSocket.on('listening', () => {
          try {
            // Guard: ensure socket is still open
            if (this.udpSocket) {
              const address = this.udpSocket.address();
              console.log(`[SocketEngine] UDP Listener bound on ${address.address}:${address.port}`);
              this.udpSocket.setBroadcast(true);
            }
          } catch (e) {
            console.warn('[SocketEngine] UDP setBroadcast error:', e);
          }
        });

        this.udpSocket.bind(50006);
      } catch (err) {
        console.error('[SocketEngine] UDP Listener setup failed:', err);
      }

      // 3. Register mDNS Zeroconf Service
      if (this.zeroconf) {
        try {
          const serviceName = deviceName || `Party_${Math.random().toString(36).substring(2, 6)}`;
          this.publishedServiceName = serviceName;
          this.zeroconf.publishService('audiosync', 'tcp', 'local.', serviceName, 50007);
          console.log(`[SocketEngine] Zeroconf mDNS advertising started: _audiosync._tcp.local. as "${serviceName}"`);
        } catch (err) {
          console.error('[SocketEngine] Zeroconf advertise failed:', err);
        }
      }

    } else if (role === 'receiver') {
      this.hostIp = hostIp;
      console.log(`[SocketEngine] Connecting to TCP server at ${this.hostIp}:50007 and binding UDP 50005...`);

      // 1. Initialize TCP client socket
      try {
        this.tcpClient = TcpSocket.createConnection({ port: 50007, host: this.hostIp }, () => {
          console.log(`[SocketEngine] TCP Connected to Host at ${this.hostIp}`);
          // Send registration handshake
          this.send({
            type: 'register',
            role: 'receiver',
            clientId: this.clientId
          });
        });

        let dataBuffer = '';
        this.tcpClient.on('data', (chunk) => {
          dataBuffer += chunk.toString();
          
          if (this.isPreloading && this.expectedBytes > 0) {
            const progress = Math.min(dataBuffer.length / this.expectedBytes, 0.99);
            if (this.onProgressCallback) {
              this.onProgressCallback(progress);
            }
          }

          let index = dataBuffer.indexOf('\n');
          while (index !== -1) {
            const msg = dataBuffer.substring(0, index).trim();
            dataBuffer = dataBuffer.substring(index + 1);
            if (msg) {
              try {
                const parsed = JSON.parse(msg);
                parsed._transport = 'tcp';
                
                // Track preloading transition
                if (this.role === 'receiver') {
                  if (parsed.type === 'preload-start') {
                    this.expectedBytes = parsed.totalBytes;
                    this.isPreloading = true;
                  } else if (parsed.type === 'preload-audio') {
                    this.isPreloading = false;
                    this.expectedBytes = 0;
                  }
                }

                // Handle look-ahead check query on Receiver
                if (this.role === 'receiver' && parsed.type === 'HAS_FILE_QUERY') {
                  this.checkAndRespondHasFile(parsed.hash);
                }

                if (this.onMessageCallback) {
                  this.onMessageCallback(parsed);
                }
              } catch (err) {
                console.error('[SocketEngine] TCP client parse error:', err);
              }
            }
            index = dataBuffer.indexOf('\n');
          }
        });

        this.tcpClient.on('close', () => {
          console.log('[SocketEngine] TCP Client connection disconnected.');
          if (this.onDisconnectCallback) {
            this.onDisconnectCallback();
          }
        });

        this.tcpClient.on('error', (err) => {
          console.error('[SocketEngine] TCP Client socket error:', err);
          if (this.onDisconnectCallback) {
            this.onDisconnectCallback();
          }
        });
      } catch (err) {
        console.error('[SocketEngine] TCP client connection failed:', err);
      }

      // 2. Initialize Receiver UDP Sync Listener
      try {
        this.udpSocket = dgram.createSocket({ type: 'udp4', debug: false });
        
        this.udpSocket.on('error', (err) => {
          if (err && err.message === 'Socket is closed') {
            console.log('[SocketEngine] Receiver UDP socket closed gracefully.');
            return;
          }
          console.error('[SocketEngine] Receiver UDP socket error:', err);
        });

        this.udpSocket.on('message', (msg, rinfo) => {
          const rxTime = PlaybackScheduler.getPreciseTime();
          try {
            const parsed = JSON.parse(msg.toString());
            parsed._transport = 'udp';
            parsed.rxTime = rxTime;
            if (this.onMessageCallback) {
              this.onMessageCallback(parsed);
            }
          } catch (err) {
            console.error('[SocketEngine] UDP parse error:', err);
          }
        });

        this.udpSocket.on('listening', () => {
          try {
            // Guard: ensure socket is still open
            if (this.udpSocket) {
              const address = this.udpSocket.address();
              console.log(`[SocketEngine] UDP Listener bound on ${address.address}:${address.port}`);
              this.udpSocket.setBroadcast(true);
            }
          } catch (e) {
            console.warn('[SocketEngine] UDP setBroadcast error:', e);
          }
        });

        this.udpSocket.bind(50005);
      } catch (err) {
        console.error('[SocketEngine] UDP Listener setup failed:', err);
      }
    }
  }

  /**
   * Send a payload over the appropriate TCP or UDP channels.
   * @param {object} payload - Instructions or files payload
   */
  send(payload) {
    if (!payload || !payload.type) return false;

    // Dynamically inject precise transmission timestamps right before sending
    if (payload.type === 'ping') {
      payload.t1 = PlaybackScheduler.getPreciseTime();
      payload.receiverId = this.clientId;
    } else if (payload.type === 'pong') {
      payload.t4 = PlaybackScheduler.getPreciseTime();
    }

    // Force NTP sync messages to run over UDP Sync Channel
    if (payload.type === 'ping' || payload.type === 'pong') {
      payload._transport = 'udp';
    }

    // UDP routing channel
    if (payload._transport === 'udp') {
      if (Platform.OS !== 'web' && this.udpSocket) {
        try {
          const msg = JSON.stringify(payload);
          if (this.role === 'host') {
            // Unicast routing for NTP pong messages to prevent broadcast congestion and interference
            if (payload.type === 'pong' && payload.receiverId && this.receiverIps.has(payload.receiverId)) {
              const targetIp = this.receiverIps.get(payload.receiverId);
              this.udpSocket.send(msg, undefined, undefined, 50005, targetIp, (err) => {
                if (err) console.error(`[SocketEngine] UDP unicast send error to ${targetIp}:50005`, err);
              });
            } else {
              this.receiverAddresses.forEach((ip) => {
                this.udpSocket.send(msg, undefined, undefined, 50005, ip, (err) => {
                  if (err) console.error(`[SocketEngine] UDP send error to ${ip}:50005`, err);
                });
              });
              this.udpSocket.send(msg, undefined, undefined, 50005, '255.255.255.255', (err) => {});
            }
          } else if (this.role === 'receiver' && this.hostIp) {
            this.udpSocket.send(msg, undefined, undefined, 50006, this.hostIp, (err) => {
              if (err) console.error(`[SocketEngine] UDP send error to Host ${this.hostIp}:50006`, err);
            });
          }
          return true;
        } catch (err) {
          console.error('[SocketEngine] UDP send failed:', err);
          return false;
        }
      }
      return false;
    }

    // TCP routing channel (Line-framed JSON payload)
    const msg = JSON.stringify(payload) + '\n';
    if (this.role === 'host') {
      if (this.clientSockets.size === 0) return false;
      this.clientSockets.forEach((socket) => {
        try {
          socket.write(msg);
        } catch (err) {
          console.error('[SocketEngine] TCP write to client failed:', err);
        }
      });
      return true;
    } else if (this.role === 'receiver') {
      if (!this.tcpClient) return false;
      try {
        this.tcpClient.write(msg);
        return true;
      } catch (err) {
        console.error('[SocketEngine] TCP write to host failed:', err);
        return false;
      }
    }
    return false;
  }

  /**
   * Shuts down all servers, client links, and mDNS discovery advertising.
   */
  disconnect() {
    if (Platform.OS === 'web') return;

    if (this.tcpServer) {
      console.log('[SocketEngine] Shutting down Host TCP server...');
      try { this.tcpServer.close(); } catch (_) {}
      this.tcpServer = null;
    }

    if (this.clientSockets && this.clientSockets.size > 0) {
      this.clientSockets.forEach((socket) => {
        try { socket.destroy(); } catch (_) {}
      });
      this.clientSockets.clear();
    }

    if (this.tcpClient) {
      console.log('[SocketEngine] Disconnecting Receiver TCP client connection...');
      try { this.tcpClient.destroy(); } catch (_) {}
      this.tcpClient = null;
    }

    if (this.udpSocket) {
      console.log('[SocketEngine] Closing UDP sockets...');
      try { this.udpSocket.close(); } catch (_) {}
      this.udpSocket = null;
    }

    if (this.zeroconf) {
      try {
        if (this.publishedServiceName) {
          console.log(`[SocketEngine] Unpublishing mDNS service: ${this.publishedServiceName}`);
          this.zeroconf.unpublishService(this.publishedServiceName);
          this.publishedServiceName = null;
        }
        this.zeroconf.stop();
        this.zeroconf.removeAllListeners('resolved');
        this.zeroconf.removeAllListeners('error');
      } catch (err) {
        console.warn('[SocketEngine] Zeroconf stop/unpublish error:', err);
      }
    }

    this.receiverAddresses = new Set();
    this.receiverIps = new Map();
    this.clientSocketsMap.clear();
    this.queue = [];
    this.trackAssets.clear();
    this.preloadedHashes.clear();
    this.nextTrackPreloadQueried = false;
    this.isPreloading = false;
    this.expectedBytes = 0;
    if (this.queueBroadcastTimeout) {
      clearTimeout(this.queueBroadcastTimeout);
      this.queueBroadcastTimeout = null;
    }
    this.hostIp = null;
    this.role = 'unknown';
  }

  /**
   * Check connection status.
   */
  isConnected() {
    if (this.role === 'host') {
      return this.tcpServer !== null;
    } else if (this.role === 'receiver') {
      return this.tcpClient !== null;
    }
    return false;
  }

  /**
   * Start scanning for services using Multicast DNS.
   */
  startDiscovery(onHostFound, onError) {
    if (Platform.OS === 'web' || !this.zeroconf) return;

    this.zeroconf.removeAllListeners('resolved');
    this.zeroconf.removeAllListeners('error');

    this.zeroconf.on('resolved', (service) => {
      if (service && service.addresses && service.addresses.length > 0) {
        // Resolve target local Wi-Fi IPv4 address (ignore loopbacks and IPv6 scopes)
        const ip = service.addresses.find((addr) => addr.includes('.') && !addr.startsWith('127.'));
        if (ip) {
          onHostFound({
            name: service.name,
            host: service.host,
            port: service.port,
            ipAddress: ip
          });
        }
      }
    });

    this.zeroconf.on('error', (err) => {
      console.error('[SocketEngine] Zeroconf discovery error:', err);
      if (onError) onError(err);
    });

    try {
      console.log('[SocketEngine] Starting Zeroconf scan for _audiosync._tcp.local. ...');
      this.zeroconf.scan('audiosync', 'tcp', 'local.');
    } catch (e) {
      console.error('[SocketEngine] Zeroconf scan failed to start:', e);
      if (onError) onError(e);
    }
  }

  /**
   * Stops active Zeroconf scanning.
   */
  stopDiscovery() {
    if (Platform.OS === 'web' || !this.zeroconf) return;
    try {
      this.zeroconf.stop();
      this.zeroconf.removeAllListeners('resolved');
      this.zeroconf.removeAllListeners('error');
      console.log('[SocketEngine] Zeroconf discovery stopped.');
    } catch (e) {
      console.warn('[SocketEngine] Error stopping Zeroconf discovery:', e);
    }
  }

  // --- Queue State & Look-Ahead Preloading API ---

  registerTrackAsset(hash, fileName, audioData) {
    this.trackAssets.set(hash, { fileName, audioData });
    console.log(`[SocketEngine] Track registered on Host under hash ${hash}`);
  }

  registerPreloadedHash(hash) {
    this.preloadedHashes.add(hash);
    console.log(`[SocketEngine] Hash ${hash} preloaded locally.`);
  }

  setGovernanceMode(mode) {
    this.governanceMode = mode;
    this.broadcastQueueDebounced();
    console.log(`[SocketEngine] Governance mode updated to: ${mode}`);
  }

  addTrackToQueue(track, requesterId) {
    const trackUuid = `track_${Math.random().toString(36).substring(2, 7)}`;
    const newTrack = {
      uuid: trackUuid,
      title: track.title,
      artist: track.artist || 'Unknown Artist',
      hash: track.hash,
      votes: new Set([requesterId || this.clientId]),
      requesterIdentity: track.requesterIdentity
    };
    this.queue.push(newTrack);
    this.sortQueue();
    this.broadcastQueueDebounced();
    console.log(`[SocketEngine] Track "${track.title}" added to queue by client ${requesterId || this.clientId}`);
    return trackUuid;
  }

  toggleVote(trackUuid, receiverId) {
    const track = this.queue.find(t => t.uuid === trackUuid);
    if (!track) return;
    
    if (track.votes.has(receiverId)) {
      track.votes.delete(receiverId);
      console.log(`[SocketEngine] Client ${receiverId} removed vote for track ${trackUuid}`);
    } else {
      track.votes.add(receiverId);
      console.log(`[SocketEngine] Client ${receiverId} added vote for track ${trackUuid}`);
    }
    this.sortQueue();
    this.broadcastQueueDebounced();
  }

  sortQueue() {
    if (this.queue.length <= 1) return;
    const playing = this.queue[0];
    const remaining = this.queue.slice(1);
    remaining.sort((a, b) => {
      if (b.votes.size !== a.votes.size) {
        return b.votes.size - a.votes.size;
      }
      return 0; // Stable sort
    });
    this.queue = [playing, ...remaining];
  }

  broadcastQueueDebounced() {
    if (this.queueBroadcastTimeout) {
      clearTimeout(this.queueBroadcastTimeout);
    }
    this.queueBroadcastTimeout = setTimeout(() => {
      const serializedQueue = this.queue.map(t => ({
        ...t,
        votes: Array.from(t.votes)
      }));
      this.send({
        type: 'QUEUE_UPDATE',
        queue: serializedQueue,
        governanceMode: this.governanceMode
      });
    }, 250);
  }

  sendToClient(clientId, payload) {
    const socket = this.clientSocketsMap.get(clientId);
    if (socket) {
      try {
        const msg = JSON.stringify(payload) + '\n';
        socket.write(msg);
        return true;
      } catch (err) {
        console.error(`[SocketEngine] Unicast TCP write to client ${clientId} failed:`, err);
      }
    }
    return false;
  }

  checkAndRespondHasFile(hash) {
    const hasFile = this.preloadedHashes.has(hash);
    console.log(`[SocketEngine] Lacks file for hash ${hash}? Answer: ${!hasFile}`);
    this.send({
      type: 'HAS_FILE_RESPONSE',
      hash: hash,
      hasFile: hasFile
    });
  }

  queryNextTrackPreload() {
    if (this.role !== 'host') return;
    if (this.queue.length <= 1) return; // No next track
    
    if (this.nextTrackPreloadQueried) return;
    this.nextTrackPreloadQueried = true;
    
    const nextTrack = this.queue[1];
    console.log(`[SocketEngine] Playhead crossed 75%. Querying peers for next track: "${nextTrack.title}" (${nextTrack.hash})`);
    this.send({
      type: 'HAS_FILE_QUERY',
      hash: nextTrack.hash
    });
  }
}

export default new SocketEngine();
