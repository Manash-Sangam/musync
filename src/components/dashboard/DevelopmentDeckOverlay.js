import React from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  Modal,
  Platform
} from 'react-native';

export function DevelopmentDeckOverlay({
  rttLog,
  currentDrift,
  activePlaybackRate,
  devModeEnabled,
  setDevModeEnabled,
  jitter = 0,
  triggerVariance = 0,
  logs = []
}) {
  return (
    <>
      {/* 🛠️ Floating Diagnostics Deck Toggle */}
      <TouchableOpacity 
        style={styles.floatingDevBtn}
        onPress={() => setDevModeEnabled(!devModeEnabled)}
      >
        <Text style={styles.floatingDevBtnText}>🛠️ Diagnostics Deck</Text>
      </TouchableOpacity>

      {/* Diagnostics Deck Overlay Drawer */}
      <Modal
        visible={devModeEnabled}
        animationType="slide"
        transparent={true}
        onRequestClose={() => setDevModeEnabled(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.devDeckContainer}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>PI Controller Jitter Diagnostics</Text>
              <TouchableOpacity 
                style={styles.modalCloseBtn}
                onPress={() => setDevModeEnabled(false)}
              >
                <Text style={styles.modalCloseBtnText}>✕</Text>
              </TouchableOpacity>
            </View>

            <View style={styles.metricsGrid}>
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>RTT</Text>
                <Text style={styles.metricValue}>{(rttLog || 0).toFixed(2)} ms</Text>
                <Text style={styles.metricSub}>PTP latency</Text>
              </View>
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>Offset</Text>
                <Text style={styles.metricValue}>
                  {currentDrift >= 0 ? `+${(currentDrift || 0).toFixed(2)}` : (currentDrift || 0).toFixed(2)} ms
                </Text>
                <Text style={styles.metricSub}>Local drift</Text>
              </View>
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>Jitter</Text>
                <Text style={styles.metricValue}>{(jitter || 0).toFixed(2)} ms</Text>
                <Text style={styles.metricSub}>Path noise</Text>
              </View>
              <View style={styles.metricItem}>
                <Text style={styles.metricLabel}>Variance</Text>
                <Text style={styles.metricValue}>
                  {triggerVariance >= 0 ? `+${(triggerVariance || 0).toFixed(1)}` : (triggerVariance || 0).toFixed(1)} ms
                </Text>
                <Text style={styles.metricSub}>Execution latency</Text>
              </View>
              <View style={[styles.metricItem, { width: '100%' }]}>
                <Text style={styles.metricLabel}>Playback Rate</Text>
                <Text style={styles.metricValue}>{(activePlaybackRate || 1.0).toFixed(3)}x</Text>
                <Text style={styles.metricSub}>Active speed-bending sync adjustments</Text>
              </View>
            </View>

            {/* Live Logs console */}
            <Text style={styles.sectionLabel}>System Console Logs:</Text>
            <ScrollView style={styles.logTerminal} nestedScrollEnabled={true}>
              {logs.length === 0 ? (
                <Text style={styles.emptyLogsText}>Idle...</Text>
              ) : (
                logs.map((log, index) => {
                  let logColor = '#E0E6ED';
                  if (log.includes('[Host Error]')) logColor = '#FF5252';
                  else if (log.includes('[Party]')) logColor = '#00E676';
                  else if (log.includes('[PTP]')) logColor = '#B0BEC5';
                  return (
                    <Text key={index} style={[styles.logLineText, { color: logColor }]}>
                      {log}
                    </Text>
                  );
                })
              )}
            </ScrollView>
          </View>
        </View>
      </Modal>
    </>
  );
}

export default DevelopmentDeckOverlay;

const styles = StyleSheet.create({
  floatingDevBtn: {
    position: 'absolute',
    bottom: 16,
    alignSelf: 'center',
    backgroundColor: '#252D3A',
    borderWidth: 1,
    borderColor: '#3a4454',
    borderRadius: 20,
    paddingVertical: 10,
    paddingHorizontal: 20,
    elevation: 5,
    shadowColor: '#000',
    shadowOpacity: 0.3,
    shadowOffset: { width: 0, height: 2 },
    shadowRadius: 4,
  },
  floatingDevBtnText: {
    color: '#E0E6ED',
    fontSize: 12,
    fontWeight: '700',
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#00000088',
    justifyContent: 'flex-end',
  },
  devDeckContainer: {
    backgroundColor: '#151A22',
    borderTopLeftRadius: 20,
    borderTopRightRadius: 20,
    padding: 16,
    maxHeight: '75%',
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
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  metricItem: {
    width: '48%',
    backgroundColor: '#0B0E14',
    borderWidth: 1,
    borderColor: '#252D3A',
    borderRadius: 8,
    padding: 10,
    marginBottom: 8,
  },
  metricLabel: {
    color: '#8b9bb4',
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
  },
  metricValue: {
    color: '#00E676',
    fontSize: 15,
    fontWeight: '800',
    marginTop: 2,
  },
  metricSub: {
    color: '#55627e',
    fontSize: 9,
    marginTop: 2,
  },
  sectionLabel: {
    color: '#8b9bb4',
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  logTerminal: {
    height: 150,
    backgroundColor: '#0B0E14',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#252D3A',
  },
  logLineText: {
    fontSize: 10,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    lineHeight: 14,
    marginBottom: 4,
  },
  emptyLogsText: {
    color: '#55627e',
    fontSize: 12,
    fontStyle: 'italic',
  },
});
