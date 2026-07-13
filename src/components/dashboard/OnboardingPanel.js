import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  TextInput,
  ActivityIndicator,
  Modal,
  Platform
} from 'react-native';

// Dynamically require expo-camera to prevent crash on Web/Browser fallback
let ExpoCamera = null;
if (Platform.OS !== 'web') {
  try {
    ExpoCamera = require('expo-camera');
  } catch (e) {
    console.warn('[Camera] expo-camera package not found. Using simulation fallback.');
  }
}

// Camera Scanner Component to prevent conditional Hook calls in Dashboard
const QrCameraScanner = ({ onScan, onClose }) => {
  if (!ExpoCamera || !ExpoCamera.CameraView) {
    return (
      <View style={styles.scannerFallback}>
        <Text style={styles.scannerViewportText}>Camera scanner not available on this platform.</Text>
      </View>
    );
  }

  const { CameraView, useCameraPermissions } = ExpoCamera;
  const [permission, requestPermission] = useCameraPermissions();

  useEffect(() => {
    if (permission && !permission.granted && permission.canAskAgain) {
      requestPermission();
    }
  }, [permission]);

  if (!permission) {
    return <ActivityIndicator size="large" color="#00E676" />;
  }

  if (!permission.granted) {
    return (
      <View style={styles.scannerFallback}>
        <Text style={styles.scannerViewportText}>No camera permissions granted.</Text>
        <TouchableOpacity style={styles.simConnectBtn} onPress={requestPermission}>
          <Text style={styles.simConnectBtnText}>Request Permission</Text>
        </TouchableOpacity>
      </View>
    );
  }

  return (
    <CameraView
      style={{ width: '100%', height: '100%', position: 'absolute' }}
      facing="back"
      barcodeScannerSettings={{
        barcodeTypes: ['qr'],
      }}
      onBarcodeScanned={({ data }) => {
        if (data) {
          onScan(data);
        }
      }}
    />
  );
};

export function OnboardingPanel({
  onHostTrigger,
  onJoinTrigger,
  isScanning,
  discoveredParties,
  onQRScanSuccess,
  identity
}) {
  const [onboardingTab, setOnboardingTab] = useState('join_tab');
  const [joinSubTab, setJoinSubTab] = useState('mdns_scan');
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [customQrText, setCustomQrText] = useState('');
  const [ipAddress, setIpAddress] = useState('192.168.1.44');

  // Compute hotspot / QR data internally
  const hotspotSsid = `SyncMusic_${identity.name.replace(/\s+/g, '')}`;
  const hotspotPassword = `sync_music_pass_${identity.uuid.substring(0, 4)}`;
  const qrData = `WIFI:S:${hotspotSsid};T:WPA;P:${hotspotPassword};H:false;PARAM:hostId=${identity.uuid}&port=50007;;`;

  const handleScanData = (data) => {
    setShowScannerModal(false);
    onQRScanSuccess(data);
  };

  return (
    <View style={styles.onboardingCard}>
      {/* Tabs Selector */}
      <View style={styles.tabContainer}>
        <TouchableOpacity 
          style={[styles.tabButton, onboardingTab === 'join_tab' && styles.tabButtonActive]}
          onPress={() => setOnboardingTab('join_tab')}
        >
          <Text style={[styles.tabText, onboardingTab === 'join_tab' && styles.tabTextActive]}>Join Party</Text>
        </TouchableOpacity>
        
        <TouchableOpacity 
          style={[styles.tabButton, onboardingTab === 'host_tab' && styles.tabButtonActive]}
          onPress={() => setOnboardingTab('host_tab')}
        >
          <Text style={[styles.tabText, onboardingTab === 'host_tab' && styles.tabTextActive]}>Host Party</Text>
        </TouchableOpacity>
      </View>

      {onboardingTab === 'host_tab' ? (
        <View style={styles.tabContent}>
          <Text style={styles.tabDescription}>
            Start an offline hotspot or Wi-Fi session. Receivers can scan your QR code to connect instantly.
          </Text>
          
          <TouchableOpacity 
            style={styles.actionBtnConnect}
            onPress={onHostTrigger}
          >
            <Text style={styles.actionBtnText}>🚀 Start Host Server</Text>
          </TouchableOpacity>
        </View>
      ) : (
        <View style={styles.tabContent}>
          {/* Join Party subtabs */}
          <View style={styles.subTabContainer}>
            <TouchableOpacity 
              style={[styles.subTabButton, joinSubTab === 'mdns_scan' && styles.subTabActive]}
              onPress={() => setJoinSubTab('mdns_scan')}
            >
              <Text style={[styles.subTabText, joinSubTab === 'mdns_scan' && styles.subTabActiveText]}>mDNS Scan</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={[styles.subTabButton, joinSubTab === 'scan_qr' && styles.subTabActive]}
              onPress={() => setJoinSubTab('scan_qr')}
            >
              <Text style={[styles.subTabText, joinSubTab === 'scan_qr' && styles.subTabActiveText]}>Scan QR</Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={[styles.subTabButton, joinSubTab === 'manual_ip' && styles.subTabActive]}
              onPress={() => setJoinSubTab('manual_ip')}
            >
              <Text style={[styles.subTabText, joinSubTab === 'manual_ip' && styles.subTabActiveText]}>IP Address</Text>
            </TouchableOpacity>
          </View>

          {joinSubTab === 'mdns_scan' && (
            <View style={styles.subTabContent}>
              {/* Animated mDNS Radar Scan Visuals */}
              <View style={styles.radarContainer}>
                <ActivityIndicator size="large" color="#00E676" />
                <Text style={styles.radarText}>Scanning network for active Host parties...</Text>
              </View>

              {discoveredParties && discoveredParties.length > 0 ? (
                <View style={styles.hostList}>
                  <Text style={styles.sectionLabel}>Discovered Parties:</Text>
                  {discoveredParties.map((host, idx) => (
                    <TouchableOpacity 
                      key={idx} 
                      style={styles.hostCard}
                      onPress={() => onJoinTrigger(host.ipAddress)}
                    >
                      <Text style={styles.hostCardName}>🎉 {host.name}</Text>
                      <Text style={styles.hostCardIp}>{host.ipAddress}</Text>
                    </TouchableOpacity>
                  ))}
                </View>
              ) : (
                <Text style={styles.emptyText}>No parties detected on subnet yet.</Text>
              )}
            </View>
          )}

          {joinSubTab === 'scan_qr' && (
            <View style={styles.subTabContent}>
              {/* Scanning viewport with actual camera view rendered inline */}
              <View style={styles.scannerViewport}>
                <QrCameraScanner 
                  onScan={handleScanData} 
                  onClose={() => setJoinSubTab('mdns_scan')} 
                />
                <View style={styles.scanningLine} />
              </View>

              {/* Test connection simulators */}
              <Text style={styles.sectionLabel}>Test Connection Simulator:</Text>
              <TouchableOpacity 
                style={styles.simConnectBtn}
                onPress={() => handleScanData(qrData)}
              >
                <Text style={styles.simConnectBtnText}>✨ Scan Self-Host QR Code (Local Device Simulation)</Text>
              </TouchableOpacity>

              {/* Custom string input option */}
              <Text style={styles.inputLabel}>Or Paste Scanned QR WIFI: string manually:</Text>
              <View style={styles.inputRow}>
                <TextInput
                  style={styles.qrTextInput}
                  value={customQrText}
                  onChangeText={setCustomQrText}
                  placeholder="WIFI:S:SyncMusic_...;P:sync_...;"
                  placeholderTextColor="#55627e"
                />
                <TouchableOpacity 
                  style={styles.qrTextSubmitBtn}
                  onPress={() => handleScanData(customQrText)}
                >
                  <Text style={styles.qrTextSubmitBtnText}>Submit</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}

          {joinSubTab === 'manual_ip' && (
            <View style={styles.subTabContent}>
              <Text style={styles.inputLabel}>Enter Host IP Address:</Text>
              <View style={styles.inputRow}>
                <TextInput
                  style={styles.ipInput}
                  value={ipAddress}
                  onChangeText={setIpAddress}
                  placeholder="e.g. 192.168.43.1"
                  placeholderTextColor="#55627e"
                  keyboardType="numeric"
                />
                <TouchableOpacity 
                  style={styles.ipConnectBtn}
                  onPress={() => onJoinTrigger(ipAddress)}
                >
                  <Text style={styles.ipConnectBtnText}>Join</Text>
                </TouchableOpacity>
              </View>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

export default OnboardingPanel;

const styles = StyleSheet.create({
  onboardingCard: {
    backgroundColor: '#151A22',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#252D3A',
    marginBottom: 16,
  },
  tabContainer: {
    flexDirection: 'row',
    backgroundColor: '#0B0E14',
    borderRadius: 8,
    padding: 4,
    marginBottom: 14,
  },
  tabButton: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 6,
  },
  tabButtonActive: {
    backgroundColor: '#151A22',
    borderWidth: 1,
    borderColor: '#252D3A',
  },
  tabText: {
    color: '#8b9bb4',
    fontWeight: '500',
    fontSize: 13,
  },
  tabTextActive: {
    color: '#E0E6ED',
    fontWeight: '700',
  },
  tabContent: {
    paddingVertical: 4,
  },
  tabDescription: {
    color: '#8b9bb4',
    fontSize: 13,
    lineHeight: 18,
    marginBottom: 16,
    textAlign: 'center',
  },
  actionBtnConnect: {
    backgroundColor: '#00E676',
    height: 46,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  actionBtnText: {
    color: '#0B0E14',
    fontWeight: '800',
    fontSize: 14,
  },
  subTabContainer: {
    flexDirection: 'row',
    marginBottom: 12,
    borderBottomWidth: 1,
    borderBottomColor: '#252D3A',
  },
  subTabButton: {
    paddingVertical: 8,
    paddingHorizontal: 12,
    marginRight: 10,
  },
  subTabActive: {
    borderBottomWidth: 2,
    borderBottomColor: '#00E676',
  },
  subTabText: {
    fontSize: 12,
    color: '#8b9bb4',
    fontWeight: '500',
  },
  subTabActiveText: {
    color: '#E0E6ED',
    fontWeight: '700',
  },
  subTabContent: {
    paddingVertical: 8,
  },
  radarContainer: {
    alignItems: 'center',
    paddingVertical: 20,
  },
  radarText: {
    color: '#8b9bb4',
    fontSize: 12,
    marginTop: 10,
  },
  hostList: {
    marginTop: 10,
  },
  hostCard: {
    backgroundColor: '#0B0E14',
    borderWidth: 1,
    borderColor: '#252D3A',
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  hostCardName: {
    color: '#E0E6ED',
    fontSize: 13,
    fontWeight: '600',
  },
  hostCardIp: {
    color: '#00E676',
    fontSize: 11,
    fontWeight: '500',
  },
  inputLabel: {
    color: '#8b9bb4',
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 6,
  },
  inputRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  ipInput: {
    flex: 1,
    backgroundColor: '#0B0E14',
    borderWidth: 1,
    borderColor: '#252D3A',
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 44,
    color: '#E0E6ED',
    fontSize: 14,
    marginRight: 8,
  },
  ipConnectBtn: {
    backgroundColor: '#00E676',
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  ipConnectBtnText: {
    color: '#0B0E14',
    fontWeight: '700',
    fontSize: 14,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#00000088',
    justifyContent: 'flex-end',
  },
  scannerContainer: {
    backgroundColor: '#151A22',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    borderTopWidth: 1,
    borderTopColor: '#252D3A',
  },
  modalHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 14,
  },
  modalTitle: {
    fontSize: 14,
    fontWeight: '800',
    color: '#E0E6ED',
  },
  modalCloseBtn: {
    backgroundColor: '#252D3A',
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  modalCloseBtnText: {
    color: '#E0E6ED',
    fontSize: 13,
    fontWeight: 'bold',
  },
  scannerViewport: {
    width: '100%',
    height: 220,
    backgroundColor: '#0B0E14',
    borderRadius: 12,
    borderWidth: 2,
    borderColor: '#252D3A',
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
    overflow: 'hidden',
    marginBottom: 16,
  },
  scannerFallback: {
    flex: 1,
    width: '100%',
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#0B0E14',
    padding: 20,
  },
  scanningLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 2,
    backgroundColor: '#00E676',
    top: '50%',
    shadowColor: '#00E676',
    shadowOpacity: 0.8,
    shadowRadius: 6,
    elevation: 8,
  },
  scannerViewportText: {
    color: '#8b9bb4',
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  simConnectBtn: {
    backgroundColor: '#00E676',
    height: 44,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  simConnectBtnText: {
    color: '#0B0E14',
    fontWeight: '800',
    fontSize: 13,
  },
  qrTextInput: {
    flex: 1,
    backgroundColor: '#0B0E14',
    borderWidth: 1,
    borderColor: '#252D3A',
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 44,
    color: '#E0E6ED',
    fontSize: 12,
    marginRight: 8,
  },
  qrTextSubmitBtn: {
    backgroundColor: '#00B0FF',
    height: 44,
    paddingHorizontal: 16,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  qrTextSubmitBtnText: {
    color: '#0B0E14',
    fontWeight: '700',
    fontSize: 12,
  },
  emptyText: {
    color: '#55627e',
    fontSize: 12,
    fontStyle: 'italic',
    textAlign: 'center',
    marginVertical: 10,
  },
  sectionLabel: {
    color: '#8b9bb4',
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
});
