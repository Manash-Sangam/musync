/**
 * SmartNetworkHandoff.ts
 * 
 * Implements regex extraction of custom QR Wi-Fi configuration payloads and
 * wraps hardware connection triggers via react-native-wifi-reborn.
 */

import { Platform } from 'react-native';

export interface WifiConfig {
  ssid: string;
  password?: string;
  type?: string;
  hidden?: boolean;
  hostId?: string;
  port?: number;
}

// Dynamically bridge react-native-wifi-reborn to prevent compile/runtime failure on Web or simulator
let WifiManager: any = null;
if (Platform.OS !== 'web') {
  try {
    WifiManager = require('react-native-wifi-reborn').default || require('react-native-wifi-reborn');
  } catch (e) {
    console.warn('[SmartNetworkHandoff] react-native-wifi-reborn is not linked or installed. Using fallback mock.');
  }
}

/**
 * Parses WIFI: QR Code strings using regex. Supports customPARAM injection containing host metadata.
 * Payload syntax: WIFI:S:[SSID];T:WPA;P:[Password];H:false;PARAM:hostId=[UUID]&port=[Port];;
 */
export function parseWifiQrCode(qrData: string): WifiConfig | null {
  if (!qrData) return null;
  const cleaned = qrData.trim();
  
  try {
    // Case-insensitive matching for SSID (S: or s:)
    let ssidMatch = cleaned.match(/[sS]:([^;]+)/);
    
    // Fallback: Check if the payload is space-separated "SSID Password" (e.g. from OCR screen scan)
    if (!ssidMatch) {
      const spaceParts = cleaned.split(/\s+/);
      if (spaceParts.length >= 2 && spaceParts[0].startsWith('SyncMusic_')) {
        const ssid = spaceParts[0].trim();
        const password = spaceParts[1].trim();
        console.log('[SmartNetworkHandoff] Fallback parsed space-separated AP credentials:', ssid, password);
        return { ssid, password, type: 'WPA', hidden: false };
      }
      
      console.warn('[SmartNetworkHandoff] Could not find SSID match (S:) in QR payload:', cleaned);
      return null;
    }
    const ssid = ssidMatch[1].replace(/^[":]+|[";]+$/g, '').trim();

    // Case-insensitive matching for Password (P: or p:)
    const passwordMatch = cleaned.match(/[pP]:([^;]+)/);
    const password = passwordMatch ? passwordMatch[1].replace(/^[":]+|[";]+$/g, '').trim() : undefined;

    // Case-insensitive matching for Type (T: or t:)
    const typeMatch = cleaned.match(/[tT]:([^;]+)/);
    const type = typeMatch ? typeMatch[1].trim() : 'WPA';

    // Case-insensitive matching for Hidden (H: or h:)
    const hiddenMatch = cleaned.match(/[hH]:([^;]+)/);
    const hidden = hiddenMatch ? hiddenMatch[1].trim().toLowerCase() === 'true' : false;

    // Custom PARAM metadata block parsing (case-insensitive)
    const paramMatch = cleaned.match(/PARAM:([^;]+)/i);
    let hostId: string | undefined;
    let port: number | undefined;

    if (paramMatch) {
      const params = paramMatch[1];
      const hostIdMatch = params.match(/hostId=([^&;]+)/i);
      hostId = hostIdMatch ? hostIdMatch[1] : undefined;

      const portMatch = params.match(/port=([0-9]+)/i);
      port = portMatch ? parseInt(portMatch[1], 10) : undefined;
    }

    return { ssid, password, type, hidden, hostId, port };
  } catch (err) {
    console.error('[SmartNetworkHandoff] Failed to parse QR config string:', err);
    return null;
  }
}

/**
 * Commands the hardware Wi-Fi chip to join the specified host access point.
 * Bypasses mDNS discovery latency completely.
 */
export async function connectToWifi(config: WifiConfig): Promise<boolean> {
  console.log(`[SmartNetworkHandoff] Connecting to AP "${config.ssid}"...`);

  if (Platform.OS === 'web' || !WifiManager) {
    console.log('[SmartNetworkHandoff] Platform Fallback Mock: AP connected successfully.');
    return true;
  }

  try {
    // Attempt to retrieve current SSID to avoid redundant reconnections
    try {
      const currentSsid = await WifiManager.getCurrentWifiSSID();
      if (currentSsid === config.ssid) {
        console.log('[SmartNetworkHandoff] Already connected to target SSID.');
        return true;
      }
    } catch (_) {}

    await WifiManager.disconnect();
    
    if (config.password) {
      await WifiManager.connectToProtectedSSID(
        config.ssid, 
        config.password, 
        config.hidden || false
      );
    } else {
      await WifiManager.connectToSSID(config.ssid);
    }
    
    console.log(`[SmartNetworkHandoff] Bound successfully to hardware network SSID: ${config.ssid}`);
    return true;
  } catch (err: any) {
    console.error('[SmartNetworkHandoff] Hardware Wi-Fi configuration failed:', err.message || err);
    throw err;
  }
}
