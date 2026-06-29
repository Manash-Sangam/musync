/**
 * SocketEngine.js
 * 
 * A unified cross-platform networking abstraction layer. 
 * Bridges standard Web WebSockets (for TCP Control) and React Native UDP sockets (for low-latency Sync & Data).
 */

import { Platform } from 'react-native';

const dgram = Platform.OS !== 'web' ? require('react-native-udp') : null;

class SocketEngine {
  constructor() {
    this.ws = null;
    this.udpSocket = null;
    this.clientId = `node_${Math.random().toString(36).substring(2, 7)}`;
    this.role = 'unknown';
    this.hostIp = null;
    this.receiverAddresses = new Set();
    this.onMessageCallback = null;
    this.onDisconnectCallback = null;
  }

  /**
   * Connect to the WebSocket relay server and initialize UDP bindings.
   * @param {string} serverUrl - The WebSocket URL (e.g. ws://192.168.1.44:8082)
   * @param {string} role - 'host' | 'receiver'
   * @param {function} onMessage - Callback for incoming parsed data messages
   * @param {function} onDisconnect - Callback for socket close events
   */
  connect(serverUrl, role, onMessage, onDisconnect) {
    // Cleanup any existing connections
    this.disconnect();

    this.role = role;
    this.onMessageCallback = onMessage;
    this.onDisconnectCallback = onDisconnect;
    this.receiverAddresses = new Set();

    // Parse Host IP from WebSocket URL to target UDP traffic
    if (serverUrl.startsWith('ws://') || serverUrl.startsWith('wss://')) {
      const hostPort = serverUrl.replace(/^ws(s)?:\/\//, '').split('/')[0];
      this.hostIp = hostPort.split(':')[0];
    } else {
      this.hostIp = serverUrl;
    }

    console.log(`[SocketEngine] Initiating dual-channel connection to ${serverUrl} as "${role}" (Host IP: ${this.hostIp})...`);

    // 1. Establish TCP (WebSocket) Control Channel
    try {
      this.ws = new WebSocket(serverUrl);
      
      this.ws.onopen = () => {
        console.log(`[SocketEngine] TCP Control Channel opened. Registering credentials...`);
        this.send({
          type: 'register',
          role: this.role,
          clientId: this.clientId,
        });
      };

      this.ws.onmessage = (event) => {
        if (!this.onMessageCallback) return;

        try {
          const parsed = JSON.parse(event.data);
          parsed._transport = 'tcp';
          this.onMessageCallback(parsed);
        } catch (err) {
          console.error('[SocketEngine] Failed to parse TCP message payload:', err);
        }
      };

      this.ws.onclose = (event) => {
        console.log(`[SocketEngine] TCP Connection closed. Code: ${event.code}, Reason: ${event.reason || 'None'}`);
        if (this.onDisconnectCallback) {
          this.onDisconnectCallback(event);
        }
        this.ws = null;
      };

      this.ws.onerror = (error) => {
        console.error('[SocketEngine] TCP Socket error encountered:', error);
      };

    } catch (e) {
      console.error('[SocketEngine] TCP Connect throw error:', e);
      if (this.onDisconnectCallback) {
        this.onDisconnectCallback(e);
      }
    }

    // 2. Establish UDP Sync & Data Channel (Native only)
    if (Platform.OS !== 'web' && dgram) {
      try {
        console.log(`[SocketEngine] Initializing UDP socket for "${role}"...`);
        this.udpSocket = dgram.createSocket({ type: 'udp4', debug: false });
        
        const port = this.role === 'host' ? 50005 : 50006;
        
        this.udpSocket.on('message', (msg, rinfo) => {
          if (!this.onMessageCallback) return;
          try {
            const parsed = JSON.parse(msg.toString());
            parsed._transport = 'udp';
            
            // If we are Host, dynamically register incoming Receiver IP address from UDP headers
            if (this.role === 'host' && rinfo && rinfo.address) {
              this.receiverAddresses.add(rinfo.address);
            }
            
            this.onMessageCallback(parsed);
          } catch (err) {
            console.error('[SocketEngine] UDP parse error:', err);
          }
        });

        this.udpSocket.on('error', (err) => {
          console.error('[SocketEngine] UDP socket error:', err);
        });

        this.udpSocket.on('listening', () => {
          const address = this.udpSocket.address();
          console.log(`[SocketEngine] UDP socket listening on ${address.address}:${address.port}`);
          try {
            this.udpSocket.setBroadcast(true);
          } catch (e) {
            console.warn('[SocketEngine] Failed to set UDP broadcast mode:', e);
          }
        });

        this.udpSocket.bind(port);
      } catch (e) {
        console.error('[SocketEngine] UDP socket initialization failed:', e);
      }
    }
  }

  /**
   * Send a payload over the appropriate channel.
   * @param {object} payload - JavaScript object containing target instructions
   */
  send(payload) {
    if (!payload || !payload.type) return false;

    // Strict Transport Routing
    if (payload._transport === 'udp') {
      if (Platform.OS !== 'web' && this.udpSocket) {
        try {
          const msg = JSON.stringify(payload);
          if (this.role === 'host') {
            this.receiverAddresses.forEach((ip) => {
              this.udpSocket.send(msg, undefined, undefined, 50006, ip, (err) => {
                if (err) console.error(`[SocketEngine] UDP strict send error to Receiver ${ip}:50006`, err);
              });
            });
            this.udpSocket.send(msg, undefined, undefined, 50006, '255.255.255.255', (err) => {});
          } else if (this.role === 'receiver' && this.hostIp) {
            this.udpSocket.send(msg, undefined, undefined, 50005, this.hostIp, (err) => {
              if (err) console.error(`[SocketEngine] UDP strict send error to Host ${this.hostIp}:50005`, err);
            });
          }
          return true;
        } catch (err) {
          console.error('[SocketEngine] UDP send strict error:', err);
          return false;
        }
      }
      return false;
    }

    if (payload._transport === 'tcp') {
      if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return false;
      try {
        this.ws.send(JSON.stringify(payload));
        return true;
      } catch (err) {
        console.error('[SocketEngine] TCP send strict error:', err);
        return false;
      }
    }

    // Unspecified Transport: Fallback dual-channel routing (e.g. for audio-chunks or Host broadcasts)
    let udpSent = false;
    if (payload.type === 'ping' || payload.type === 'pong' || payload.type === 'audio-chunk') {
      if (Platform.OS !== 'web' && this.udpSocket) {
        try {
          const msg = JSON.stringify(payload);
          if (this.role === 'host') {
            this.receiverAddresses.forEach((ip) => {
              this.udpSocket.send(msg, undefined, undefined, 50006, ip, (err) => {
                if (err) console.error(`[SocketEngine] UDP fallback send error to Receiver ${ip}:50006`, err);
              });
            });
            this.udpSocket.send(msg, undefined, undefined, 50006, '255.255.255.255', (err) => {});
          } else if (this.role === 'receiver' && this.hostIp) {
            this.udpSocket.send(msg, undefined, undefined, 50005, this.hostIp, (err) => {
              if (err) console.error(`[SocketEngine] UDP fallback send error to Host ${this.hostIp}:50005`, err);
            });
          }
          udpSent = true;
        } catch (err) {
          console.error('[SocketEngine] UDP fallback send error:', err);
        }
      }
    }

    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      return udpSent;
    }

    try {
      this.ws.send(JSON.stringify(payload));
      return true;
    } catch (err) {
      console.error('[SocketEngine] TCP fallback send error:', err);
      return udpSent;
    }
  }

  /**
   * Close active connections and clear state references.
   */
  disconnect() {
    if (this.ws) {
      console.log('[SocketEngine] Disconnecting TCP control socket manually...');
      try {
        this.ws.close();
      } catch (_) {}
      this.ws = null;
    }
    
    if (this.udpSocket) {
      console.log('[SocketEngine] Closing UDP socket manually...');
      try {
        this.udpSocket.close();
      } catch (_) {}
      this.udpSocket = null;
    }
    
    this.receiverAddresses = new Set();
    this.hostIp = null;
  }

  /**
   * Check connection state.
   */
  isConnected() {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }
}

export default new SocketEngine();
