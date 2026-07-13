import React, { useState } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TouchableOpacity,
  ScrollView,
  ActivityIndicator,
  Modal,
  Image,
  Platform
} from 'react-native';
import { generateIdentity } from '../../network/PartyDiscoveryEngine';

const MOCK_LIBRARY = [
  { title: 'Cosmic Resonance', artist: 'Lofi Horizon', hash: 'hash_cosmic' },
  { title: 'Retro Sunset', artist: 'Vapor Wave', hash: 'hash_retro' },
  { title: 'Neon Velocity', artist: 'Synth Racer', hash: 'hash_neon' },
  { title: 'Sonic Horizon', artist: 'Sub-Millisecond Beats', hash: 'hash_sonic' },
  { title: 'Silent Calibrator', artist: 'Pure Wave', hash: 'hash_silent' }
];

export function VisualQueueFeed({
  queueData,
  currentTrackIndex,
  onVoteToggle,
  role,
  activeCount,
  readyCount,
  lockedCount,
  fileName,
  duration,
  preloadProgress,
  isPlaying,
  isPreloading,
  countdown,
  pickAndProcessAudio,
  startParty,
  stopParty,
  handleConnect,
  testLocalAudioOutput,
  governanceMode,
  clientId,
  toggleGovernanceMode,
  handleRequestTrack,
  connected,
  identity
}) {
  const [showQrModal, setShowQrModal] = useState(false);

  if (!connected) return null;

  // Compute hotspot / QR data internally
  const hotspotSsid = `SyncMusic_${identity.name.replace(/\s+/g, '')}`;
  const hotspotPassword = `sync_music_pass_${identity.uuid.substring(0, 4)}`;
  const qrData = `WIFI:S:${hotspotSsid};T:WPA;P:${hotspotPassword};H:false;PARAM:hostId=${identity.uuid}&port=50007;;`;
  const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(qrData)}`;

  // Helper to render a queue item
  const renderQueueItem = (track, index) => {
    const isCurrentlyPlaying = index === 0;
    const voterIdentities = (track.votes || []).map(vid => generateIdentity(vid));
    
    return (
      <View key={track.uuid || index} style={[styles.queueCard, isCurrentlyPlaying && styles.queueCardActive]}>
        <View style={styles.queueMain}>
          <Text style={styles.queueIndex}>{isCurrentlyPlaying ? '▶️' : index}</Text>
          <View style={styles.queueDetails}>
            <Text style={styles.queueTitle} numberOfLines={1}>{track.title}</Text>
            <Text style={styles.queueArtist} numberOfLines={1}>
              {track.artist} • <Text style={styles.requesterLabel}>Requested by {track.requesterIdentity?.emoji || '👤'} {track.requesterIdentity?.name || 'Peer'}</Text>
            </Text>
          </View>
          
          {governanceMode === 'democratic' && !isCurrentlyPlaying && (
            <TouchableOpacity 
              style={[
                styles.voteButton, 
                track.votes?.includes(clientId) && styles.voteButtonActive
              ]}
              onPress={() => onVoteToggle(track.uuid)}
            >
              <Text style={styles.voteButtonText}>
                👍 {track.votes?.length || 0}
              </Text>
            </TouchableOpacity>
          )}
        </View>
        
        {!isCurrentlyPlaying && voterIdentities.length > 0 && (
          <View style={styles.voterRibbon}>
            {voterIdentities.slice(0, 5).map((voter, vidx) => (
              <View key={vidx} style={styles.voterAvatarContainer}>
                <Text style={styles.voterAvatarEmoji}>
                  {voter.emoji}
                </Text>
              </View>
            ))}
            {voterIdentities.length > 5 && (
              <Text style={styles.voterMoreText}>+{voterIdentities.length - 5}</Text>
            )}
          </View>
        )}
      </View>
    );
  };

  return (
    <View style={styles.container}>
      {/* 2. Connected Host Panel (QR code hotspot share) */}
      {role === 'host' && (
        <View style={styles.card}>
          <View style={styles.cardHeaderRow}>
            <View style={{ flex: 1, paddingRight: 10 }}>
              <Text style={styles.cardTitle}>P2P Connection Handoff</Text>
              <Text style={styles.cardSubtitle}>
                SSID: <Text style={styles.cardMeta}>{hotspotSsid}</Text>{"\n"}Password: <Text style={styles.cardMeta}>{hotspotPassword}</Text>
              </Text>
            </View>
            <TouchableOpacity 
              style={styles.qrShareBtn}
              onPress={() => setShowQrModal(true)}
            >
              <Text style={styles.qrShareBtnText}>📱 Show QR Code</Text>
            </TouchableOpacity>
          </View>
        </View>
      )}

      {/* 3. Audio & Distribution Engine */}
      <View style={styles.card}>
        <Text style={styles.cardTitle}>Playback Engine</Text>
        
        {role === 'host' ? (
          <View style={styles.hostControls}>
            <TouchableOpacity 
              style={styles.loadMp3Btn}
              onPress={pickAndProcessAudio}
            >
              <Text style={styles.loadMp3BtnText}>
                {fileName ? '🔄 Replace Song' : '📁 Load MP3 Track'}
              </Text>
            </TouchableOpacity>

            {fileName ? (
              <View style={styles.trackDetailsCard}>
                <Text style={styles.trackDetailsTitle} numberOfLines={1}>🎵 {fileName}</Text>
                <Text style={styles.trackDetailsSub}>Duration: {duration.toFixed(2)}s</Text>
              </View>
            ) : null}

            <View style={styles.playButtonsRow}>
              <TouchableOpacity 
                style={[
                  styles.playbackActionBtn, 
                  styles.playActionBtn, 
                  (isPlaying || !fileName || (activeCount > 0 && (lockedCount < activeCount || readyCount < activeCount))) && styles.btnDisabled
                ]}
                onPress={startParty}
                disabled={isPlaying || !fileName || (activeCount > 0 && (lockedCount < activeCount || readyCount < activeCount))}
              >
                <Text style={styles.playbackBtnText}>
                  {activeCount > 0 && lockedCount < activeCount
                    ? `⏳ Calibrating (${lockedCount}/${activeCount})`
                    : activeCount > 0 && readyCount < activeCount && fileName
                      ? `⏳ Buffering (${readyCount}/${activeCount})`
                      : '▶️ Start Party'}
                </Text>
              </TouchableOpacity>

              <TouchableOpacity 
                style={[styles.playbackActionBtn, styles.stopActionBtn, !isPlaying && styles.btnDisabled]}
                onPress={stopParty}
                disabled={!isPlaying}
              >
                <Text style={styles.playbackBtnText}>⏹️ Stop Party</Text>
              </TouchableOpacity>
            </View>

            {activeCount > 0 && fileName && (
              <View style={styles.hostPeerStatusInfo}>
                <Text style={styles.hostPeerStatusText}>
                  📁 Preload Status: <Text style={{ color: readyCount === activeCount ? '#00E676' : '#FFB300', fontWeight: '700' }}>{readyCount} of {activeCount} peers ready</Text>
                </Text>
                <Text style={styles.hostPeerStatusText}>
                  ⏱️ Sync Status: <Text style={{ color: lockedCount === activeCount ? '#00E676' : '#FFB300', fontWeight: '700' }}>{lockedCount} of {activeCount} peers locked</Text>
                </Text>
              </View>
            )}
          </View>
        ) : (
          <View style={styles.receiverControls}>
            <Text style={styles.receiverStatusLabel}>Playback Status:</Text>
            {isPreloading ? (
              <View style={styles.preloadProgressContainer}>
                <Text style={styles.preloadProgressLabel}>📥 Downloading audio asset: {(preloadProgress * 100).toFixed(0)}%</Text>
                <View style={styles.progressBarOuter}>
                  <View style={[styles.progressBarInner, { width: `${preloadProgress * 100}%` }]} />
                </View>
              </View>
            ) : isPlaying ? (
              <View style={styles.acousticallyAlignedView}>
                <ActivityIndicator color="#00E676" size="small" style={{ marginRight: 8 }} />
                <Text style={styles.acousticallyAlignedLabel}>Acoustically aligned & phase-locked...</Text>
              </View>
            ) : (
              <Text style={styles.receiverIdleLabel}>Awaiting audio sync launch from host...</Text>
            )}
          </View>
        )}
      </View>

      {/* Countdown Visual Overlay */}
      {countdown !== null && (
        <View style={styles.countdownCard}>
          <Text style={styles.countdownLabel}>COUNTDOWN TO SYNCED LAUNCH</Text>
          <Text style={styles.countdownText}>{countdown} s</Text>
        </View>
      )}

      {/* 4. Decentralized Queue & Democratic Governance */}
      <View style={styles.card}>
        <View style={styles.cardHeaderRow}>
          <Text style={styles.cardTitle}>Dynamic Playlist Queue</Text>
          {role === 'host' && (
            <TouchableOpacity 
              style={[styles.modeToggleBtn, governanceMode === 'democratic' ? styles.modeToggleBtnDemo : styles.modeToggleBtnDict]}
              onPress={toggleGovernanceMode}
            >
              <Text style={styles.modeToggleBtnText}>
                {governanceMode === 'democratic' ? '🗳️ Democratic' : '👑 Dictator'}
              </Text>
            </TouchableOpacity>
          )}
        </View>

        {queueData.length > 0 ? (
          <View style={styles.queueList}>
            {queueData.map((track, idx) => renderQueueItem(track, idx))}
          </View>
        ) : (
          <Text style={styles.emptyText}>No tracks currently in queue.</Text>
        )}

        {/* Democratic Track Library Request list */}
        <View style={styles.requestLibrarySection}>
          <Text style={styles.sectionLabel}>Request Tracks from Local Library:</Text>
          <ScrollView horizontal={true} showsHorizontalScrollIndicator={false} style={styles.horizontalLibScroll}>
            {MOCK_LIBRARY.map((item, idx) => (
              <TouchableOpacity 
                key={idx} 
                style={styles.libCard}
                onPress={() => handleRequestTrack(item)}
              >
                <Text style={styles.libCardTitle}>{item.title}</Text>
                <Text style={styles.libCardArtist}>{item.artist}</Text>
                <Text style={styles.libCardAdd}>➕ Request</Text>
              </TouchableOpacity>
            ))}
          </ScrollView>
        </View>
      </View>

      {/* Leave Party/Stop Host Button */}
      <TouchableOpacity 
        style={styles.leavePartyBtn}
        onPress={() => handleConnect()}
      >
        <Text style={styles.leavePartyBtnText}>
          {role === 'host' ? '⏹️ Stop Host Server' : '🔌 Leave Party'}
        </Text>
      </TouchableOpacity>

      {/* Test Diagnostics Speaker Trigger */}
      <TouchableOpacity 
        style={styles.diagnosticsBtn}
        onPress={testLocalAudioOutput}
      >
        <Text style={styles.diagnosticsBtnText}>🔊 Test Local Speaker Alignment</Text>
      </TouchableOpacity>

      {/* QR Code Handoff Display Modal */}
      <Modal
        visible={showQrModal}
        animationType="fade"
        transparent={true}
        onRequestClose={() => setShowQrModal(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.qrCardContainer}>
            <View style={styles.modalHeaderRow}>
              <Text style={styles.modalTitle}>QR WiFi Handoff</Text>
              <TouchableOpacity 
                style={styles.modalCloseBtn}
                onPress={() => setShowQrModal(false)}
              >
                <Text style={styles.modalCloseBtnText}>✕</Text>
              </TouchableOpacity>
            </View>
            
            <Text style={styles.qrCardDesc}>
              Receivers: Scan this QR code to automatically provision local Wi-Fi and establish socket handshake.
            </Text>

            <View style={styles.qrImageContainer}>
              <Image source={{ uri: qrCodeUrl }} style={styles.qrCodeImage} />
            </View>

            <Text style={styles.qrMetaLabel}>AP Credentials:</Text>
            <Text style={styles.qrMetaValue}>SSID: {hotspotSsid}</Text>
            <Text style={styles.qrMetaValue}>PASSWORD: {hotspotPassword}</Text>
          </View>
        </View>
      </Modal>
    </View>
  );
}

export default VisualQueueFeed;

const styles = StyleSheet.create({
  container: {
    width: '100%',
  },
  card: {
    backgroundColor: '#151A22',
    borderRadius: 14,
    padding: 16,
    borderWidth: 1,
    borderColor: '#252D3A',
    marginBottom: 16,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  cardTitle: {
    fontSize: 11,
    fontWeight: '700',
    color: '#8b9bb4',
    textTransform: 'uppercase',
    letterSpacing: 0.8,
  },
  cardSubtitle: {
    color: '#8b9bb4',
    fontSize: 12,
    marginTop: 4,
  },
  cardMeta: {
    color: '#E0E6ED',
    fontWeight: '600',
  },
  qrShareBtn: {
    backgroundColor: '#00E6761E',
    borderWidth: 1,
    borderColor: '#00E676',
    paddingVertical: 6,
    paddingHorizontal: 12,
    borderRadius: 8,
  },
  qrShareBtnText: {
    color: '#00E676',
    fontSize: 11,
    fontWeight: '600',
  },
  hostControls: {
    marginTop: 4,
  },
  loadMp3Btn: {
    backgroundColor: '#00B0FF22',
    borderWidth: 1,
    borderColor: '#00B0FF',
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 12,
  },
  loadMp3BtnText: {
    color: '#00B0FF',
    fontWeight: '700',
    fontSize: 13,
  },
  trackDetailsCard: {
    backgroundColor: '#0B0E14',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#252D3A',
    marginBottom: 12,
  },
  trackDetailsTitle: {
    color: '#E0E6ED',
    fontSize: 13,
    fontWeight: '600',
  },
  trackDetailsSub: {
    color: '#8b9bb4',
    fontSize: 11,
    marginTop: 2,
  },
  playButtonsRow: {
    flexDirection: 'row',
  },
  playbackActionBtn: {
    flex: 1,
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  playActionBtn: {
    backgroundColor: '#00E676',
    marginRight: 6,
  },
  stopActionBtn: {
    backgroundColor: '#FF5252',
    marginLeft: 6,
  },
  playbackBtnText: {
    color: '#0B0E14',
    fontWeight: '700',
    fontSize: 14,
  },
  btnDisabled: {
    backgroundColor: '#252D3A',
    opacity: 0.5,
  },
  hostPeerStatusInfo: {
    marginTop: 12,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#252D3A',
  },
  hostPeerStatusText: {
    color: '#8b9bb4',
    fontSize: 11,
    marginTop: 2,
  },
  receiverControls: {
    paddingVertical: 4,
  },
  receiverStatusLabel: {
    color: '#8b9bb4',
    fontSize: 11,
    marginBottom: 6,
  },
  preloadProgressContainer: {
    marginVertical: 4,
  },
  preloadProgressLabel: {
    color: '#00B0FF',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 6,
  },
  progressBarOuter: {
    height: 6,
    backgroundColor: '#252D3A',
    borderRadius: 3,
    overflow: 'hidden',
  },
  progressBarInner: {
    height: '100%',
    backgroundColor: '#00B0FF',
  },
  acousticallyAlignedView: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  acousticallyAlignedLabel: {
    color: '#00E676',
    fontSize: 13,
    fontWeight: '600',
  },
  receiverIdleLabel: {
    color: '#8b9bb4',
    fontSize: 13,
    fontStyle: 'italic',
  },
  countdownCard: {
    backgroundColor: '#151A22',
    borderWidth: 1,
    borderColor: '#FF5252',
    borderRadius: 14,
    padding: 16,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 16,
  },
  countdownLabel: {
    color: '#FF5252',
    fontSize: 9,
    fontWeight: '700',
    letterSpacing: 1.2,
    marginBottom: 4,
  },
  countdownText: {
    color: '#E0E6ED',
    fontSize: 32,
    fontWeight: '900',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  modeToggleBtn: {
    paddingVertical: 4,
    paddingHorizontal: 10,
    borderRadius: 8,
  },
  modeToggleBtnDemo: {
    backgroundColor: '#00E67622',
    borderColor: '#00E676',
    borderWidth: 1,
  },
  modeToggleBtnDict: {
    backgroundColor: '#FFB30022',
    borderColor: '#FFB300',
    borderWidth: 1,
  },
  modeToggleBtnText: {
    color: '#E0E6ED',
    fontSize: 10,
    fontWeight: '700',
  },
  queueList: {
    marginTop: 6,
  },
  queueCard: {
    backgroundColor: '#0B0E14',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#252D3A',
    padding: 12,
    marginBottom: 8,
  },
  queueCardActive: {
    borderColor: '#00E676',
    backgroundColor: '#00E6760B',
  },
  queueMain: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  queueIndex: {
    fontSize: 12,
    fontWeight: '700',
    color: '#8b9bb4',
    width: 20,
  },
  queueDetails: {
    flex: 1,
  },
  queueTitle: {
    color: '#E0E6ED',
    fontSize: 13,
    fontWeight: '600',
  },
  queueArtist: {
    color: '#8b9bb4',
    fontSize: 11,
    marginTop: 2,
  },
  requesterLabel: {
    color: '#00B0FF',
    fontWeight: '500',
  },
  voteButton: {
    backgroundColor: '#252D3A',
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 10,
  },
  voteButtonActive: {
    backgroundColor: '#00E676',
  },
  voteButtonText: {
    color: '#E0E6ED',
    fontSize: 11,
    fontWeight: '700',
  },
  voterRibbon: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 10,
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: '#252D3A',
  },
  voterAvatarContainer: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: '#252D3A',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 4,
  },
  voterAvatarEmoji: {
    fontSize: 12,
  },
  voterMoreText: {
    color: '#8b9bb4',
    fontSize: 11,
    fontWeight: '600',
    marginLeft: 2,
  },
  requestLibrarySection: {
    marginTop: 14,
    borderTopWidth: 1,
    borderTopColor: '#252D3A',
    paddingTop: 12,
  },
  sectionLabel: {
    color: '#8b9bb4',
    fontSize: 11,
    fontWeight: '700',
    marginBottom: 8,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  horizontalLibScroll: {
    flexDirection: 'row',
  },
  libCard: {
    backgroundColor: '#0B0E14',
    borderRadius: 8,
    padding: 10,
    borderWidth: 1,
    borderColor: '#252D3A',
    marginRight: 8,
    width: 130,
  },
  libCardTitle: {
    color: '#E0E6ED',
    fontSize: 12,
    fontWeight: '600',
  },
  libCardArtist: {
    color: '#8b9bb4',
    fontSize: 10,
    marginTop: 2,
  },
  libCardAdd: {
    color: '#00E676',
    fontSize: 9,
    fontWeight: '700',
    marginTop: 8,
    textAlign: 'right',
  },
  leavePartyBtn: {
    backgroundColor: '#FF525222',
    borderWidth: 1,
    borderColor: '#FF5252',
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  leavePartyBtnText: {
    color: '#FF5252',
    fontWeight: '700',
    fontSize: 13,
  },
  diagnosticsBtn: {
    backgroundColor: '#252D3A',
    height: 40,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  diagnosticsBtnText: {
    color: '#8b9bb4',
    fontWeight: '600',
    fontSize: 12,
  },
  emptyText: {
    color: '#55627e',
    fontSize: 12,
    fontStyle: 'italic',
    textAlign: 'center',
    marginVertical: 10,
  },
  modalOverlay: {
    flex: 1,
    backgroundColor: '#00000088',
    justifyContent: 'flex-end',
  },
  qrCardContainer: {
    backgroundColor: '#151A22',
    borderRadius: 20,
    padding: 16,
    margin: 20,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: '#252D3A',
    marginBottom: 50,
  },
  qrCardDesc: {
    color: '#8b9bb4',
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'center',
    marginBottom: 16,
  },
  qrImageContainer: {
    backgroundColor: '#fff',
    padding: 10,
    borderRadius: 12,
    marginBottom: 16,
  },
  qrCodeImage: {
    width: 200,
    height: 200,
  },
  qrMetaLabel: {
    color: '#8b9bb4',
    fontSize: 10,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 4,
  },
  qrMetaValue: {
    color: '#E0E6ED',
    fontSize: 12,
    fontWeight: '600',
    marginBottom: 2,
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
});
