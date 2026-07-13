import React from 'react';
import { StyleSheet, Text, View } from 'react-native';

export function HostPartyHeader({
  partyName,
  hostAvatar,
  connected,
  role,
  activeCount,
  isSyncLocked
}) {
  return (
    <View style={styles.header}>
      <View style={styles.headerRow}>
        <Text style={styles.avatarEmoji}>{hostAvatar?.emoji || '👤'}</Text>
        <View style={styles.headerTitleContainer}>
          <Text style={styles.headerTitle}>SyncMusic</Text>
          <Text style={styles.headerSubtitle}>{partyName}</Text>
        </View>
      </View>
      
      {connected !== undefined && (
        <View style={styles.statusPillsRow}>
          <View style={[styles.statusPill, connected ? styles.statusPillOnline : styles.statusPillOffline]}>
            <Text style={styles.statusPillText}>
              {connected 
                ? role === 'host'
                  ? `CONNECTED (${activeCount} PEERS)`
                  : 'CONNECTED TO PARTY'
                : 'DISCONNECTED'}
            </Text>
          </View>
          {connected && (
            <View style={[
              styles.statusPill, 
              role === 'host' && activeCount === 0
                ? styles.statusPillOffline
                : isSyncLocked 
                  ? styles.statusPillOnline 
                  : styles.statusPillCalibrating
            ]}>
              <Text style={styles.statusPillText}>
                {role === 'host' && activeCount === 0
                  ? 'AWAITING PEERS'
                  : isSyncLocked 
                    ? 'SYNC LOCKED' 
                    : 'CALIBRATING SYNC'}
              </Text>
            </View>
          )}
        </View>
      )}
    </View>
  );
}

export default HostPartyHeader;

const styles = StyleSheet.create({
  header: {
    padding: 16,
    backgroundColor: '#151A22',
    borderBottomWidth: 1,
    borderBottomColor: '#252D3A',
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  avatarEmoji: {
    fontSize: 32,
    marginRight: 12,
  },
  headerTitleContainer: {
    flex: 1,
  },
  headerTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: '#E0E6ED',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#8b9bb4',
    marginTop: 2,
  },
  statusPillsRow: {
    flexDirection: 'row',
    marginTop: 10,
  },
  statusPill: {
    paddingVertical: 4,
    paddingHorizontal: 8,
    borderRadius: 12,
    marginRight: 6,
  },
  statusPillOnline: {
    backgroundColor: '#00E67622',
    borderWidth: 1,
    borderColor: '#00E676',
  },
  statusPillOffline: {
    backgroundColor: '#FF525222',
    borderWidth: 1,
    borderColor: '#FF5252',
  },
  statusPillCalibrating: {
    backgroundColor: '#FFB30022',
    borderWidth: 1,
    borderColor: '#FFB300',
  },
  statusPillText: {
    fontSize: 9,
    fontWeight: '700',
    color: '#E0E6ED',
    letterSpacing: 0.5,
  },
});
