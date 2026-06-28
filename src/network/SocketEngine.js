/**
 * SocketEngine.js
 * 
 * A unified cross-platform networking abstraction layer. 
 * Bridges standard Web WebSockets (for the Web Host) and React Native Native WebSockets (for Android).
 * Built to operate seamlessly inside Expo Go (zero-APK workflow) and standard web browsers.
 */

class SocketEngine {
  constructor() {
    this.ws = null;
    this.clientId = `node_${Math.random().toString(36).substring(2, 7)}`;
    this.role = 'unknown';
    this.onMessageCallback = null;
    this.onDisconnectCallback = null;
  }

  /**
   * Connect to the WebSocket relay server.
   * @param {string} serverUrl - The WebSocket URL (e.g. ws://192.168.1.44:8082)
   * @param {string} role - 'host' | 'receiver'
   * @param {function} onMessage - Callback for incoming parsed data messages
   * @param {function} onDisconnect - Callback for socket close events
   */
  connect(serverUrl, role, onMessage, onDisconnect) {
    if (this.ws) {
      this.disconnect();
    }

    this.role = role;
    this.onMessageCallback = onMessage;
    this.onDisconnectCallback = onDisconnect;

    console.log(`[SocketEngine] Initiating connection to ${serverUrl} as "${role}"...`);

    try {
      this.ws = new WebSocket(serverUrl);
      
      this.ws.onopen = () => {
        console.log(`[SocketEngine] Socket successfully opened. Registering credentials...`);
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
          this.onMessageCallback(parsed);
        } catch (err) {
          console.error('[SocketEngine] Failed to parse message payload:', err);
        }
      };

      this.ws.onclose = (event) => {
        console.log(`[SocketEngine] Connection closed. Code: ${event.code}, Reason: ${event.reason || 'None'}`);
        if (this.onDisconnectCallback) {
          this.onDisconnectCallback(event);
        }
        this.ws = null;
      };

      this.ws.onerror = (error) => {
        console.error('[SocketEngine] Socket error encountered:', error);
      };

    } catch (e) {
      console.error('[SocketEngine] Connect throw error:', e);
      if (this.onDisconnectCallback) {
        this.onDisconnectCallback(e);
      }
    }
  }

  /**
   * Broadcast an object payload across the socket stream.
   * @param {object} payload - JavaScript object containing target instructions
   */
  send(payload) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) {
      console.warn('[SocketEngine] Cannot send: Socket is not open.');
      return false;
    }

    try {
      const payloadString = JSON.stringify(payload);
      this.ws.send(payloadString);
      return true;
    } catch (err) {
      console.error('[SocketEngine] Serialisation error when sending:', err);
      return false;
    }
  }

  /**
   * Close the active connection and clear state refs.
   */
  disconnect() {
    if (this.ws) {
      console.log('[SocketEngine] Disconnecting socket manually...');
      this.ws.close();
      this.ws = null;
    }
  }

  /**
   * Check connection state.
   */
  isConnected() {
    return this.ws !== null && this.ws.readyState === WebSocket.OPEN;
  }
}

export default new SocketEngine();
