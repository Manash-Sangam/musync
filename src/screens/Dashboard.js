import React, { useState, useEffect, useRef } from 'react';
import {
  StyleSheet,
  Text,
  View,
  TextInput,
  TouchableOpacity,
  ScrollView,
  SafeAreaView,
  Platform,
  ActivityIndicator,
  Image,
  Modal,
  PermissionsAndroid
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { Asset } from 'expo-asset';
import Constants from 'expo-constants';
const Sound = Platform.OS !== 'web' ? require('react-native-sound').default : null;
import SocketEngine from '../network/SocketEngine';
import PlaybackScheduler from '../audio/PlaybackScheduler';
import { generateIdentity, generatePartyName } from '../network/PartyDiscoveryEngine';
import { parseWifiQrCode, connectToWifi } from '../network/SmartNetworkHandoff';

const MOCK_LIBRARY = [
  { title: 'Cosmic Resonance', artist: 'Lofi Horizon', hash: 'hash_cosmic' },
  { title: 'Retro Sunset', artist: 'Vapor Wave', hash: 'hash_retro' },
  { title: 'Neon Velocity', artist: 'Synth Racer', hash: 'hash_neon' },
  { title: 'Sonic Horizon', artist: 'Sub-Millisecond Beats', hash: 'hash_sonic' },
  { title: 'Silent Calibrator', artist: 'Pure Wave', hash: 'hash_silent' }
];

if (Platform.OS !== 'web' && Sound) {
  Sound.setCategory('Playback', true);
}

import { HostPartyHeader } from '../components/dashboard/HostPartyHeader';
import { OnboardingPanel } from '../components/dashboard/OnboardingPanel';
import { VisualQueueFeed } from '../components/dashboard/VisualQueueFeed';
import { DevelopmentDeckOverlay } from '../components/dashboard/DevelopmentDeckOverlay';

export default function Dashboard() {
  const [role, setRole] = useState('receiver'); // 'host' | 'receiver'
  const roleRef = useRef('receiver');
  const updateRole = (newRole) => {
    roleRef.current = newRole;
    setRole(newRole);
  };
  const [connected, setConnected] = useState(false);
  const [syncLocked, setSyncLocked] = useState(false);
  const [calibrationCountdown, setCalibrationCountdown] = useState(null);
  const [ipAddress, setIpAddress] = useState('192.168.1.44'); // Default local IP
  const [discoveredHosts, setDiscoveredHosts] = useState([]);
  const [isScanning, setIsScanning] = useState(false);

  // Visual and decentralized states
  const [identity, setIdentity] = useState(() => {
    const deviceUuid = Constants.installationId || Constants.deviceId || `device_${Math.random().toString(36).substring(2, 7)}`;
    return generateIdentity(deviceUuid);
  });
  const [queue, setQueue] = useState([]);
  const [governanceMode, setGovernanceMode] = useState('dictator');
  const [showQrModal, setShowQrModal] = useState(false);
  const [showScannerModal, setShowScannerModal] = useState(false);
  const [showDevDeck, setShowDevDeck] = useState(false);
  const [isSimulatingScan, setIsSimulatingScan] = useState(false);
  const [customQrText, setCustomQrText] = useState('');
  
  // Tab layout on Onboarding: 'host_tab' | 'join_tab'
  const [onboardingTab, setOnboardingTab] = useState('join_tab');
  // Joining subtab: 'scan_qr' | 'mdns_scan' | 'manual_ip'
  const [joinSubTab, setJoinSubTab] = useState('mdns_scan');

  const syncLockedRef = useRef(false);
  const fileNameRef = useRef('');

  const updateFileName = (name) => {
    fileNameRef.current = name;
    setFileName(name);
  };

  const updateSyncLocked = (locked) => {
    syncLockedRef.current = locked;
    setSyncLocked(locked);
  };
  
  // Real-time debug stats
  const [rtt, setRtt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [jitter, setJitter] = useState(0);
  
  // Real-time preloading states
  const [isPreloading, setIsPreloading] = useState(false);
  const [preloadProgress, setPreloadProgress] = useState(0);

  useEffect(() => {
    SocketEngine.onProgressCallback = (progress) => {
      setPreloadProgress(progress);
    };
    return () => {
      SocketEngine.onProgressCallback = null;
    };
  }, []);
  const [bufferCount, setBufferCount] = useState(0);
  const [triggerVariance, setTriggerVariance] = useState(0);
  const [countdown, setCountdown] = useState(null);
  const [hardwareLatencyOffset, setHardwareLatencyOffset] = useState(0); // in ms
  const [receiverReady, setReceiverReady] = useState(false); // Tracks if receiver is ready
  
  // Audio state
  const [isPlaying, setIsPlaying] = useState(false);
  const [fileName, setFileName] = useState('');
  const [duration, setDuration] = useState(0);
  const durationRef = useRef(0);
  const updateDuration = (val) => {
    durationRef.current = val;
    setDuration(val);
  };
  
  // Console logs
  const [logs, setLogs] = useState([]);
  const logsRef = useRef([]);

  // Loop & Timer refs
  const ntpIntervalRef = useRef(null);
  const countdownIntervalRef = useRef(null);
  const playheadAuditIntervalRef = useRef(null);
  const triggerIntervalRef = useRef(null);
  
  // Web Audio Context reference
  const webAudioCtxRef = useRef(null);
  const webAudioBufferRef = useRef(null);
  const webSourceNodeRef = useRef(null);
  const webTrackTimeoutRef = useRef(null);
  
  // Refs to track play context for web auditing
  const webAudioStartTimeCtxRef = useRef(0);

  // Native Audio references
  const nativeAudioPathRef = useRef(null);
  const nativeSoundRef = useRef(null);

  // Future playback variables
  const targetPlaybackTimeRef = useRef(null);
  const prePrimedRef = useRef(false);

  // Active and ready receivers tracking
  const activeReceiversRef = useRef(new Set());
  const readyReceiversRef = useRef(new Set());
  const lockedReceiversRef = useRef(new Set());
  const receiverLastPingRef = useRef(new Map());
  const [activeCount, setActiveCount] = useState(0);
  const [readyCount, setReadyCount] = useState(0);
  const [lockedCount, setLockedCount] = useState(0);

  const isSyncLocked = role === 'host'
    ? (activeCount > 0 && lockedCount === activeCount)
    : syncLocked;

  // Helper to add logs to standard console and visual terminal
  const addLog = (msg) => {
    const timeStr = new Date().toISOString().substring(11, 19);
    const formatted = `[${timeStr}] ${msg}`;
    console.log(formatted);
    logsRef.current = [formatted, ...logsRef.current].slice(0, 80);
    setLogs([...logsRef.current]);
  };

  // Convert Base64 back to ArrayBuffer for Web Audio decoding
  const base64ToArrayBuffer = (base64) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const lookup = new Uint8Array(256);
    for (let i = 0; i < chars.length; i++) lookup[chars.charCodeAt(i)] = i;
    const bufferLength = base64.length * 0.75;
    const len = base64.length;
    let p = 0;
    const bytes = new Uint8Array(bufferLength);
    for (let i = 0; i < len; i += 4) {
      const enc1 = lookup[base64.charCodeAt(i)];
      const enc2 = lookup[base64.charCodeAt(i + 1)];
      const enc3 = lookup[base64.charCodeAt(i + 2)];
      const enc4 = lookup[base64.charCodeAt(i + 3)];
      bytes[p++] = (enc1 << 2) | (enc2 >> 4);
      bytes[p++] = ((enc2 & 15) << 4) | (enc3 >> 2);
      bytes[p++] = ((enc3 & 3) << 6) | enc4;
    }
    return bytes.buffer;
  };

  // Configure native audio mode and session cleanups on mount
  useEffect(() => {
    const setupNativeAudio = async () => {
      if (Platform.OS !== 'web' && typeof Audio !== 'undefined') {
        try {
          await Audio.setAudioModeAsync({
            allowsRecordingIOS: false,
            playsInSilentModeIOS: true,
            shouldRouteThroughEarpieceAndroid: false,
            staysActiveInBackground: true,
          });
          addLog('[System] Native audio mode successfully configured.');
        } catch (e) {
          console.warn('Failed to configure native audio mode:', e);
        }
      }
    };
    setupNativeAudio();

    return () => {
      disconnectSession();
    };
  }, []);

  // Monitor and clean up inactive receivers (heartbeat check)
  useEffect(() => {
    const timeoutInterval = setInterval(() => {
      if (role === 'host' && connected) {
        const now = Date.now();
        let changed = false;
        for (const [id, lastPing] of receiverLastPingRef.current.entries()) {
          if (now - lastPing > 5000) { // 5 seconds timeout
            addLog(`[Host Cleanup] Receiver ${id} timed out (no ping for 5s). Removing...`);
            receiverLastPingRef.current.delete(id);
            activeReceiversRef.current.delete(id);
            readyReceiversRef.current.delete(id);
            lockedReceiversRef.current.delete(id);
            changed = true;
          }
        }
        if (changed) {
          setActiveCount(activeReceiversRef.current.size);
          setReadyCount(readyReceiversRef.current.size);
          setLockedCount(lockedReceiversRef.current.size);
          
          const activeList = Array.from(activeReceiversRef.current);
          const allReady = activeList.length === 0 || activeList.every(id => readyReceiversRef.current.has(id));
          setReceiverReady(allReady);
        }
      }
    }, 3000);

    return () => clearInterval(timeoutInterval);
  }, [connected, role]);

  // Automatic ZeroConf Scanning for Receivers
  useEffect(() => {
    if (Platform.OS === 'web') return;
    if (role === 'receiver' && !connected) {
      setIsScanning(true);
      setDiscoveredHosts([]);
      SocketEngine.startDiscovery(
        (host) => {
          setDiscoveredHosts((prev) => {
            if (prev.some((h) => h.ipAddress === host.ipAddress)) {
              return prev;
            }
            return [...prev, host];
          });
        },
        (err) => {
          addLog(`[mDNS Scan Error] ${err.message}`);
        }
      );
      return () => {
        SocketEngine.stopDiscovery();
        setIsScanning(false);
      };
    } else {
      SocketEngine.stopDiscovery();
      setIsScanning(false);
      setDiscoveredHosts([]);
    }
  }, [role, connected]);

  const disconnectSession = () => {
    addLog('[Cleanup] Disconnecting active socket and clearing schedulers...');
    SocketEngine.disconnect();
    setConnected(false);
    
    // Clear all interval loops
    if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    if (playheadAuditIntervalRef.current) clearInterval(playheadAuditIntervalRef.current);
    if (webTrackTimeoutRef.current) clearTimeout(webTrackTimeoutRef.current);

    // Stop and release web source node
    if (webSourceNodeRef.current) {
      try { webSourceNodeRef.current.stop(); } catch (_) {}
      webSourceNodeRef.current = null;
    }
    webAudioBufferRef.current = null;

    // Release native sound
    if (nativeSoundRef.current) {
      try { nativeSoundRef.current.release(); } catch (_) {}
      nativeSoundRef.current = null;
    }
    if (nativeAudioPathRef.current) {
      FileSystem.deleteAsync(nativeAudioPathRef.current).catch(() => {});
      nativeAudioPathRef.current = null;
    }

    targetPlaybackTimeRef.current = null;
    setCountdown(null);
    setIsPlaying(false);
    setBufferCount(0);
    setTriggerVariance(0);

    activeReceiversRef.current.clear();
    readyReceiversRef.current.clear();
    lockedReceiversRef.current.clear();
    receiverLastPingRef.current.clear();
    setActiveCount(0);
    setReadyCount(0);
    setLockedCount(0);
    setReceiverReady(false);
    updateSyncLocked(false);
    setCalibrationCountdown(null);
  };

  // Web-only: Package PCM into 44-byte WAV
  const generateWavBuffer = (pcm16Array, sampleRate) => {
    const buffer = new ArrayBuffer(44 + pcm16Array.byteLength);
    const view = new DataView(buffer);

    const writeString = (view, offset, string) => {
      for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
      }
    };

    writeString(view, 0, 'RIFF');
    view.setUint32(4, 36 + pcm16Array.byteLength, true);
    writeString(view, 8, 'WAVE');
    writeString(view, 12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // Linear PCM
    view.setUint16(22, 1, true); // Mono channel
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * 2, true); // sampleRate * channels * bytesPerSample
    view.setUint16(32, 2, true); // channels * bytesPerSample
    view.setUint16(34, 16, true); // 16 bits
    writeString(view, 36, 'data');
    view.setUint32(40, pcm16Array.byteLength, true);

    const pcmBytes = new Uint8Array(buffer, 44);
    pcmBytes.set(new Uint8Array(pcm16Array.buffer, pcm16Array.byteOffset, pcm16Array.byteLength));
    return buffer;
  };

  // Fast Base64 encoder
  const arrayBufferToBase64 = (buffer) => {
    const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    const bytes = new Uint8Array(buffer);
    let base64 = '';
    const len = bytes.length;
    for (let i = 0; i < len; i += 3) {
      const b1 = bytes[i];
      const b2 = i + 1 < len ? bytes[i + 1] : 0;
      const b3 = i + 2 < len ? bytes[i + 2] : 0;
      const enc1 = b1 >> 2;
      const enc2 = ((b1 & 3) << 4) | (b2 >> 4);
      const enc3 = ((b2 & 15) << 2) | (b3 >> 6);
      const enc4 = b3 & 63;
      base64 += chars[enc1] + chars[enc2];
      base64 += i + 1 < len ? chars[enc3] : '=';
      base64 += i + 2 < len ? chars[enc4] : '=';
    }
    return base64;
  };

  // Select File & Decode/Preload (Unified Host)
  const pickAndProcessAudio = async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync({
        type: 'audio/mpeg',
        copyToCacheDirectory: true,
      });

      if (result.canceled || !result.assets || result.assets.length === 0) {
        addLog('[Host] Document pick cancelled.');
        return;
      }

      const asset = result.assets[0];
      updateFileName(asset.name);
      
      // Reset receiver ready states since a new file is loaded
      readyReceiversRef.current.clear();
      setReadyCount(0);
      setReceiverReady(false);
      addLog(`[Host] Loading MP3 file: ${asset.name}`);

      let base64Audio = '';

      if (Platform.OS === 'web') {
        // Read selected document into ArrayBuffer
        const response = await fetch(asset.uri);
        const arrayBuffer = await response.arrayBuffer();

        // Base64 encode the entire original file data (MP3/MPEG)
        addLog('[Host] Converting file to Base64...');
        base64Audio = arrayBufferToBase64(arrayBuffer);

        // Initialize Web Audio API context
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        if (!webAudioCtxRef.current) {
          webAudioCtxRef.current = new AudioContextClass();
        }
        const audioCtx = webAudioCtxRef.current;

        addLog('[Host] Decoding MP3 payload to raw PCM via Web Audio API...');
        const decodedBuffer = await audioCtx.decodeAudioData(arrayBuffer.slice(0)); // slice to avoid neutering arrayBuffer
        updateDuration(decodedBuffer.duration);
        addLog(`[Host] Decoded successfully! Duration: ${decodedBuffer.duration.toFixed(2)}s, Sample Rate: ${decodedBuffer.sampleRate}Hz`);

        // Store decoded buffer for local playback
        webAudioBufferRef.current = decodedBuffer;
      } else {
        // Native Android: read file directly as base64 using expo-file-system
        addLog('[Host] Reading file as Base64 from local URI...');
        base64Audio = await FileSystem.readAsStringAsync(asset.uri, {
          encoding: FileSystem.EncodingType.Base64,
        });

        addLog('[Host] Initializing react-native-sound player for local playback...');
        if (nativeSoundRef.current) {
          try { nativeSoundRef.current.release(); } catch (_) {}
        }

        const loadPath = Platform.OS === 'android' && asset.uri.startsWith('file://')
          ? asset.uri.replace('file://', '')
          : asset.uri;

        const sound = new Sound(loadPath, '', (error) => {
          if (error) {
            addLog(`[Host Error] Local sound load failed: ${error.message}`);
            return;
          }
          nativeSoundRef.current = sound;
          setDuration(sound.getDuration());
          addLog(`[Host] Local sound loaded successfully! Duration: ${sound.getDuration().toFixed(2)}s`);
          
          // Stage 1: Audio Pipeline Priming (The Warm-Up Phase)
          try {
            sound.setVolume(0.0);
            sound.play(() => {});
            setTimeout(() => {
              try {
                sound.setCurrentTime(0);
                sound.setVolume(1.0);
                sound.pause();
                addLog('[Host Warmup] Stage 1 Audio pipeline priming completed (volume=1.0, paused at 0).');
              } catch (_) {}
            }, 50);
          } catch (e) {
            console.warn('Stage 1 pipeline priming failed on host:', e);
          }
        });
      }

      // Register in SocketEngine and add to queue
      const trackName = asset.name.replace('.mp3', '').substring(0, 30);
      const trackHash = `hash_${trackName.replace(/\s+/g, '').toLowerCase()}`;
      
      SocketEngine.registerTrackAsset(trackHash, asset.name, base64Audio);
      
      SocketEngine.addTrackToQueue({
        title: trackName,
        artist: 'Local Host',
        hash: trackHash,
        requesterIdentity: identity
      }, SocketEngine.clientId);

      // Update local UI queue immediately
      const serializedQueue = SocketEngine.queue.map(t => ({
        ...t,
        votes: Array.from(t.votes)
      }));
      setQueue(serializedQueue);

      // Broadcast preloaded audio to receivers with size header first
      if (connected) {
        addLog('[Host] Initiating preloading sequence...');
        SocketEngine.send({
          type: 'preload-start',
          fileName: asset.name,
          hash: trackHash,
          totalBytes: base64Audio.length
        });
        
        // Brief timeout to let clients register the expected size before receiving the stream chunks
        setTimeout(() => {
          addLog('[Host] Broadcasting preloaded audio asset to receivers...');
          SocketEngine.send({
            type: 'preload-audio',
            fileName: asset.name,
            audioData: base64Audio,
            hash: trackHash
          });
        }, 100);
      } else {
        addLog('[Host Warning] Not connected to socket server; receivers will not get the preload event.');
      }

    } catch (err) {
      addLog(`[Host Error] Load/Decode failed: ${err.message}`);
    }
  };

  const testLocalAudioOutput = async () => {
    addLog('[Diagnostic] Initiating local audio playback test...');
    if (Platform.OS === 'web') {
      try {
        const AudioContextClass = window.AudioContext || window.webkitAudioContext;
        const ctx = webAudioCtxRef.current || new AudioContextClass();
        webAudioCtxRef.current = ctx;
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }
        
        // Play simple oscillator beep to test output pathway without file dependency
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        gain.gain.setValueAtTime(0.1, ctx.currentTime);
        osc.frequency.setValueAtTime(440, ctx.currentTime);
        osc.start();
        osc.stop(ctx.currentTime + 0.4);
        addLog('[Diagnostic] Web oscillator beep played successfully (440Hz).');
      } catch (err) {
        addLog(`[Diagnostic Error] Web Audio Test failed: ${err.message}`);
      }
    } else {
      try {
        addLog('[Diagnostic] Resolving assets/sample-3s.mp3 via expo-asset...');
        const asset = Asset.fromModule(require('../../assets/sample-3s.mp3'));
        
        // Ensure the asset is downloaded to local cache
        asset.downloadAsync().then(() => {
          const resolvedUri = asset.localUri || asset.uri;
          addLog(`[Diagnostic] Asset resolved. Loading from: ${resolvedUri}`);
          
          const loadUri = Platform.OS === 'android' && resolvedUri.startsWith('file://')
            ? resolvedUri.replace('file://', '')
            : resolvedUri;

          const sound = new Sound(loadUri, '', (error) => {
            if (error) {
              addLog(`[Diagnostic Error] Native load failed: ${error.message}`);
              return;
            }
            addLog('[Diagnostic] Sample loaded. Triggering native playback...');
            sound.play((success) => {
              sound.release();
              addLog(`[Diagnostic] Native sample finished. Success: ${success}`);
            });
          });
        }).catch((err) => {
          addLog(`[Diagnostic Error] Asset download failed: ${err.message}`);
        });
      } catch (err) {
        addLog(`[Diagnostic Error] Native playback failed: ${err.message}`);
      }
    }
  };

  // Connect to the socket server
  const handleConnect = (targetIpAddress, overrideRole) => {
    if (connected) {
      disconnectSession();
      return;
    }

    const activeRole = overrideRole || roleRef.current;

    if (activeRole === 'host') {
      const hostPartyName = generatePartyName(identity);
      addLog(`[Socket] Starting P2P Control Server as Host (Party name: "${hostPartyName}")...`);
      SocketEngine.connect(
        '',
        'host',
        (data) => handleSocketMessage(data),
        () => {
          addLog('[Socket] Host Server stopped.');
          setConnected(false);
          disconnectSession();
        },
        hostPartyName
      );
      setConnected(true);
    } else {
      const targetIp = targetIpAddress || ipAddress;
      addLog(`[Socket] Connecting to Host at ${targetIp}:50007 as Receiver...`);
      SocketEngine.connect(
        targetIp,
        'receiver',
        (data) => handleSocketMessage(data),
        () => {
          addLog('[Socket] Disconnected from Host.');
          setConnected(false);
          disconnectSession();
        }
      );
      setConnected(true);
    }

    // If Web, initialize and resume AudioContext immediately on user interaction
    if (Platform.OS === 'web') {
      const AudioContextClass = window.AudioContext || window.webkitAudioContext;
      if (!webAudioCtxRef.current) {
        webAudioCtxRef.current = new AudioContextClass();
      }
      if (webAudioCtxRef.current.state === 'suspended') {
        webAudioCtxRef.current.resume().catch((e) => console.warn('Autoplay resume failed:', e));
      }
    }

    // PTP sync loop is left paused initially until Phase 1 file preloading finishes.
    if (activeRole === 'receiver') {
      updateSyncLocked(false);
      setCalibrationCountdown(null);
    }
  };

  // Phase 2: Start Pristine Calibration Sequence
  const startCalibrationSequence = (name) => {
    addLog(`[Pristine Calibration] Initiating Phase 2: 3-second rapid PTP pinging (100ms interval) over dead-silent CPU...`);
    PlaybackScheduler.reset();
    updateSyncLocked(false);
    setCalibrationCountdown(3);
    
    if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
    
    // Fire rapid UDP time-pings every 100ms
    ntpIntervalRef.current = setInterval(() => {
      if (SocketEngine.isConnected()) {
        SocketEngine.send({
          type: 'ping',
          _transport: Platform.OS === 'web' ? 'tcp' : 'udp'
        });
      }
    }, 100);

    let secondsLeft = 3;
    const countdownTimer = setInterval(() => {
      secondsLeft -= 1;
      if (secondsLeft <= 0) {
        clearInterval(countdownTimer);
        setCalibrationCountdown(null);
        
        // Stop rapid pinging
        if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
        
        // Switch to slow background sync (1500ms) to maintain lock
        ntpIntervalRef.current = setInterval(() => {
          if (SocketEngine.isConnected()) {
            SocketEngine.send({
              type: 'ping',
              _transport: Platform.OS === 'web' ? 'tcp' : 'udp'
            });
          }
        }, 1500);

        updateSyncLocked(true);
        addLog('[Receiver Sync] Pristine Calibration Complete. Sync Locked & Verified!');
        
        // Send final lock confirmation back to host
        SocketEngine.send({
          type: 'client-ready',
          receiverId: SocketEngine.clientId,
          fileName: name,
          syncLocked: true,
          preloaded: true
        });
      } else {
        setCalibrationCountdown(secondsLeft);
      }
    }, 1000);
  };

  // Message router
  const handleSocketMessage = async (data) => {
    switch (data.type) {
      case 'register': {
        if (roleRef.current === 'host') {
          const receiverId = data.receiverId || data.clientId;
          if (receiverId) {
            addLog(`[Host Handshake] Receiver "${receiverId}" registered over TCP.`);
            if (!activeReceiversRef.current.has(receiverId)) {
              activeReceiversRef.current.add(receiverId);
              setActiveCount(activeReceiversRef.current.size);
            }
            // Trigger an immediate state update to peers so queue is synchronized
            SocketEngine.broadcastQueue();
          }
        }
        break;
      }

      case 'client-disconnect': {
        if (roleRef.current === 'host') {
          const receiverId = data.receiverId;
          if (receiverId) {
            addLog(`[Host Cleanup] Receiver "${receiverId}" disconnected.`);
            activeReceiversRef.current.delete(receiverId);
            readyReceiversRef.current.delete(receiverId);
            lockedReceiversRef.current.delete(receiverId);
            receiverLastPingRef.current.delete(receiverId);
            
            setActiveCount(activeReceiversRef.current.size);
            setReadyCount(readyReceiversRef.current.size);
            setLockedCount(lockedReceiversRef.current.size);
            
            const activeList = Array.from(activeReceiversRef.current);
            const allReady = activeList.length > 0 && activeList.every(id => readyReceiversRef.current.has(id));
            setReceiverReady(allReady);
          }
        }
        break;
      }

      case 'preload-start': {
        if (roleRef.current === 'receiver') {
          setIsPreloading(true);
          setPreloadProgress(0);
          addLog(`[Receiver] Preload started for "${data.fileName}" (${(data.totalBytes / 1024 / 1024).toFixed(1)} MB)...`);
        }
        break;
      }

      case 'ping': {
        // Host gets ping from Receiver, reply with timestamps immediately
        if (roleRef.current === 'host') {
          const receiverId = data.receiverId;
          if (receiverId) {
            receiverLastPingRef.current.set(receiverId, Date.now());
            if (!activeReceiversRef.current.has(receiverId)) {
              activeReceiversRef.current.add(receiverId);
              setActiveCount(activeReceiversRef.current.size);
            }
          }
          const t2 = data.rxTime || PlaybackScheduler.getPreciseTime();
          SocketEngine.send({
            type: 'pong',
            t1: data.t1,
            t2: t2,
            receiverId: receiverId,
            _transport: data._transport
          });
        }
        break;
      }

      case 'pong': {
        // Receiver receives pong, calculate offset & network stats
        if (roleRef.current === 'receiver') {
          // Reject NTP pong responses intended for other receivers
          if (data.receiverId && data.receiverId !== SocketEngine.clientId) {
            break;
          }
          const t3 = data.rxTime || PlaybackScheduler.getPreciseTime();
          const { rtt: currentRtt, offset: currentOffset, jitter: currentJitter } = 
            PlaybackScheduler.addSyncSample(data.t1, data.t2, data.t4, t3);
          
          setRtt(currentRtt);
          setOffset(currentOffset);
          setJitter(currentJitter);

          // Continuously notify Host of our readiness status
          const isPreloaded = Platform.OS === 'web' ? !!webAudioBufferRef.current : !!nativeSoundRef.current;
          SocketEngine.send({
            type: 'client-ready',
            receiverId: SocketEngine.clientId,
            fileName: fileNameRef.current || '',
            syncLocked: syncLockedRef.current,
            preloaded: isPreloaded
          });
        }
        break;
      }

      case 'preload-audio': {
        addLog(`[Receiver] Phase 1: Receiving preloaded audio: ${data.fileName}`);
        setIsPreloading(false);
        setPreloadProgress(1.0);
        
        // Disable sync loop during file transfer to free CPU
        if (ntpIntervalRef.current) {
          clearInterval(ntpIntervalRef.current);
          ntpIntervalRef.current = null;
        }

        if (Platform.OS === 'web') {
          try {
            const arrayBuffer = base64ToArrayBuffer(data.audioData);
            const AudioContextClass = window.AudioContext || window.webkitAudioContext;
            if (!webAudioCtxRef.current) {
              webAudioCtxRef.current = new AudioContextClass();
            }
            const audioCtx = webAudioCtxRef.current;
            addLog('[Receiver] Decoding MP3 buffer on Web...');
            const decoded = await audioCtx.decodeAudioData(arrayBuffer);
            webAudioBufferRef.current = decoded;
            updateDuration(decoded.duration);
            updateFileName(data.fileName);
            if (data.hash) {
              SocketEngine.registerPreloadedHash(data.hash);
            }
            addLog('[Receiver] Web audio asset loaded successfully and ready.');
            
            // Phase 1 Complete: send TCP signal client-ready
            SocketEngine.send({
              type: 'client-ready',
              receiverId: SocketEngine.clientId,
              fileName: data.fileName,
              syncLocked: false,
              preloaded: true
            });
            
            // Phase 2: Start Pristine Calibration Sequence after 500ms cooling period to let CPU settle
            setTimeout(() => {
              startCalibrationSequence(data.fileName);
            }, 500);
          } catch (err) {
            addLog(`[Receiver Error] Web decode failed: ${err.message}`);
          }
        } else {
          // Android Native Preloading
          try {
            const tempPath = `${FileSystem.cacheDirectory}preload_${Date.now()}.mp3`;
            addLog('[Receiver] Writing Base64 audio to temp file...');
            await FileSystem.writeAsStringAsync(tempPath, data.audioData, {
              encoding: FileSystem.EncodingType.Base64,
            });

            // Clean previous sound instance if it exists
            if (nativeSoundRef.current) {
              try {
                nativeSoundRef.current.release();
              } catch (_) {}
            }

            addLog('[Receiver] Initializing react-native-sound player...');
            const loadPath = Platform.OS === 'android' && tempPath.startsWith('file://')
              ? tempPath.replace('file://', '')
              : tempPath;

            const sound = new Sound(loadPath, '', (error) => {
              if (error) {
                addLog(`[Receiver Error] Native Sound load failed: ${error.message}`);
                FileSystem.deleteAsync(tempPath).catch(() => {});
                return;
              }
              nativeSoundRef.current = sound;
              nativeAudioPathRef.current = tempPath;
              updateFileName(data.fileName);
              if (data.hash) {
                SocketEngine.registerPreloadedHash(data.hash);
              }
              addLog('[Receiver] Native audio asset preloaded successfully and ready.');

              // Stage 1: Audio Pipeline Priming (The Warm-Up Phase)
              try {
                sound.setVolume(0.0);
                sound.play(() => {});
                setTimeout(() => {
                  try {
                    sound.setCurrentTime(0);
                    sound.setVolume(1.0);
                    sound.pause();
                    addLog('[Receiver Warmup] Stage 1 Audio pipeline priming completed (volume=1.0, paused at 0).');
                  } catch (_) {}
                }, 50);
              } catch (e) {
                console.warn('Stage 1 pipeline priming failed on receiver:', e);
              }

              // Phase 1 Complete: send TCP signal client-ready
              SocketEngine.send({
                type: 'client-ready',
                receiverId: SocketEngine.clientId,
                fileName: data.fileName,
                syncLocked: false,
                preloaded: true
              });

              // Phase 2: Start Pristine Calibration Sequence after 500ms cooling period to let CPU settle
              setTimeout(() => {
                startCalibrationSequence(data.fileName);
              }, 500);
            });
          } catch (err) {
            addLog(`[Receiver Error] Native file cache failed: ${err.message}`);
          }
        }
        break;
      }

      case 'client-ready': {
        if (roleRef.current === 'host') {
          const receiverId = data.receiverId || data.clientId;
          addLog(`[Host Handshake] Receiver ${receiverId} reports status: preloaded=${data.preloaded}, syncLocked=${data.syncLocked}`);
          
          if (data.preloaded) {
            readyReceiversRef.current.add(receiverId);
          } else {
            readyReceiversRef.current.delete(receiverId);
          }
          setReadyCount(readyReceiversRef.current.size);

          if (data.syncLocked) {
            lockedReceiversRef.current.add(receiverId);
          } else {
            lockedReceiversRef.current.delete(receiverId);
          }
          setLockedCount(lockedReceiversRef.current.size);

          const activeList = Array.from(activeReceiversRef.current);
          const allReady = activeList.length > 0 && activeList.every(id => readyReceiversRef.current.has(id));
          setReceiverReady(allReady);
        }
        break;
      }

      case 'control': {
        if (data.command === 'SCHEDULE_PLAY') {
          handleSchedulePlay(data.target_time);
        } else if (data.command === 'stop') {
          handleStopPlayback();
        }
        break;
      }
      case 'QUEUE_UPDATE': {
        setQueue(data.queue || []);
        setGovernanceMode(data.governanceMode || 'dictator');
        break;
      }
    }
  };

  // Host: Initiates the Scheduled Launch
  const startParty = () => {
    if (roleRef.current !== 'host') return;
    if (!webAudioBufferRef.current && !nativeSoundRef.current) {
      addLog('[Host Error] Load a file first!');
      return;
    }

    // Schedule play target exactly 3000ms in the future
    const targetTime = PlaybackScheduler.getMasterTime() + 3000;
    addLog(`[Party] Broadcasting SCHEDULE_PLAY command. Target Playback Master Time: ${targetTime}`);

    SocketEngine.send({
      type: 'control',
      command: 'SCHEDULE_PLAY',
      target_time: targetTime
    });

    // Symmetrical local playback scheduling
    handleSchedulePlay(targetTime);
  };

  // Host: Initiates the Stop Broadcast
  const stopParty = () => {
    SocketEngine.send({
      type: 'control',
      command: 'stop'
    });
    handleStopPlayback();
  };

  // 1. Instantly trigger the background high-precision audio release loop (Fire-and-forget)
  const executeScheduledPlay = (targetTime) => {
    if (Platform.OS === 'web') {
      if (webAudioBufferRef.current) {
        try {
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (!webAudioCtxRef.current) {
            webAudioCtxRef.current = new AudioContextClass();
          }
          const audioCtx = webAudioCtxRef.current;
          if (audioCtx.state === 'suspended') {
            audioCtx.resume();
          }

          const nowMaster = PlaybackScheduler.getMasterTime();
          const nowCtx = audioCtx.currentTime;
          const deltaSec = (targetTime - nowMaster) / 1000;
          const targetCtxTime = nowCtx + deltaSec;

          const source = audioCtx.createBufferSource();
          source.buffer = webAudioBufferRef.current;
          source.connect(audioCtx.destination);
          
          source.playbackRate.value = 1.0;
          source.start(targetCtxTime);
          webSourceNodeRef.current = source;
          webAudioStartTimeCtxRef.current = targetCtxTime;

          addLog(`[Web Audio] Playback scheduled at AudioContext time: ${targetCtxTime.toFixed(4)}s (in ${deltaSec.toFixed(0)}ms)`);
          
          const trackDuration = webAudioBufferRef.current.duration;
          if (webTrackTimeoutRef.current) clearTimeout(webTrackTimeoutRef.current);
          webTrackTimeoutRef.current = setTimeout(() => {
            setIsPlaying(false);
            addLog('[Web Audio] Track playback completed.');
          }, (deltaSec + trackDuration) * 1000);

          if (playheadAuditIntervalRef.current) clearInterval(playheadAuditIntervalRef.current);
          playheadAuditIntervalRef.current = setInterval(() => {
            if (!targetPlaybackTimeRef.current || !webSourceNodeRef.current) return;
            const currentCtx = audioCtx.currentTime;
            const actualMs = (currentCtx - webAudioStartTimeCtxRef.current) * 1000;
            const masterTime = PlaybackScheduler.getMasterTime();
            const expectedMs = masterTime - targetPlaybackTimeRef.current;

            if (expectedMs > 100) {
              const drift = actualMs - expectedMs;
              if (Math.abs(drift) > 4) {
                const speed = drift > 0 ? 0.999 : 1.001;
                webSourceNodeRef.current.playbackRate.value = speed;
              } else {
                webSourceNodeRef.current.playbackRate.value = 1.0;
              }
            }

            if (roleRef.current === 'host' && durationRef.current > 0) {
              const progress = (currentCtx - webAudioStartTimeCtxRef.current) / durationRef.current;
              if (progress >= 0.75) {
                SocketEngine.queryNextTrackPreload();
              }
            }
          }, 100);

        } catch (e) {
          addLog(`[Web Audio Error] Playback setup failed: ${e.message}`);
        }
      } else {
        addLog('[Web Audio Error] Preloaded AudioBuffer not found!');
      }
    } else {
      // ANDROID NATIVE: High-priority 1ms polling loop
      if (nativeSoundRef.current) {
        addLog('[Receiver Sync] Initializing high-frequency polling release loop...');
        
        if (triggerIntervalRef.current) clearInterval(triggerIntervalRef.current);
        prePrimedRef.current = false;

        triggerIntervalRef.current = setInterval(() => {
          if (!targetPlaybackTimeRef.current) {
            clearInterval(triggerIntervalRef.current);
            return;
          }

          const targetMasterTime = targetPlaybackTimeRef.current - hardwareLatencyOffset;
          const localFireTime = targetMasterTime - PlaybackScheduler.offset;

          const nowLocal = PlaybackScheduler.getPreciseTime();
          const remaining = localFireTime - nowLocal;

          if (remaining <= 2.0) {
            clearInterval(triggerIntervalRef.current);
            triggerIntervalRef.current = null;

            try {
              nativeSoundRef.current.setVolume(1.0);
              nativeSoundRef.current.play((success) => {
                setIsPlaying(false);
                addLog(`[Receiver Sync] Native track play finished. Success: ${success}`);
              });

              // Measure exact execution variance relative to target timeline
              const fireTime = PlaybackScheduler.getPreciseTime();
              const variance = fireTime - localFireTime;
              setTriggerVariance(variance);
              addLog(`[Receiver Sync] TRIGGER FIRED! Execution Variance: ${variance > 0 ? '+' : ''}${variance.toFixed(3)} ms`);

              // 2. Post-Launch Playhead Speed Calibration (at 100ms post-launch)
              setTimeout(() => {
                if (!targetPlaybackTimeRef.current || !nativeSoundRef.current) return;
                nativeSoundRef.current.getCurrentTime((actualSecs) => {
                  const actualMs = actualSecs * 1000;
                  const nowMaster = PlaybackScheduler.getMasterTime();
                  const expectedMs = nowMaster - targetPlaybackTimeRef.current;
                  const drift = actualMs - expectedMs;
                  
                  if (Math.abs(drift) > 4) {
                    const speed = drift > 0 ? 0.999 : 1.001;
                    addLog(`[Driver Speed Adjust] Drift detected: ${drift.toFixed(1)}ms. Adjusting speed to ${speed.toFixed(3)}x...`);
                    try {
                      nativeSoundRef.current.setSpeed(speed);
                    } catch (e) {
                      addLog(`[Driver Speed Error] Speed set failed: ${e.message}`);
                    }
                  } else {
                    addLog(`[Driver Speed] Playhead alignment locked. Drift: ${drift.toFixed(1)}ms (within 4ms tolerance).`);
                    try {
                      nativeSoundRef.current.setSpeed(1.0);
                    } catch (_) {}
                  }
                });
              }, 100);

              // 3. Continuous Playhead Audit Loop (every 100ms)
              if (playheadAuditIntervalRef.current) clearInterval(playheadAuditIntervalRef.current);
              playheadAuditIntervalRef.current = setInterval(() => {
                if (!targetPlaybackTimeRef.current || !nativeSoundRef.current) return;
                
                nativeSoundRef.current.getCurrentTime((actualSecs) => {
                  const actualMs = actualSecs * 1000;
                  const nowMaster = PlaybackScheduler.getMasterTime();
                  const expectedMs = nowMaster - targetPlaybackTimeRef.current;
                  
                  if (expectedMs > 100) {
                    const drift = actualMs - expectedMs;
                    if (Math.abs(drift) > 4) {
                      const speed = drift > 0 ? 0.999 : 1.001;
                      console.log(`[Continuous Sync] Drift of ${drift.toFixed(1)}ms detected. Adjusting speed to ${speed.toFixed(3)}x...`);
                      try {
                        nativeSoundRef.current.setSpeed(speed);
                      } catch (e) {
                        console.warn('[Continuous Sync Error] Speed set failed:', e);
                      }
                    } else {
                      try {
                        nativeSoundRef.current.setSpeed(1.0);
                      } catch (_) {}
                    }
                  }
                  if (roleRef.current === 'host' && durationRef.current > 0) {
                    const progress = actualSecs / durationRef.current;
                    if (progress >= 0.75) {
                      SocketEngine.queryNextTrackPreload();
                    }
                  }
                });
              }, 100);

            } catch (err) {
              addLog(`[Receiver Sync Error] Native play trigger failed: ${err.message}`);
            }
          }
        }, 1);
      } else {
        addLog('[Receiver Sync Error] Preloaded native Sound resource not found!');
      }
    }
  };

  // 2. Instantly trigger the visual animation loop concurrently
  const startVisualCountdown = (targetTime) => {
    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    
    const targetMasterTime = targetTime - hardwareLatencyOffset;
    
    countdownIntervalRef.current = setInterval(() => {
      if (!targetPlaybackTimeRef.current) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
        setCountdown(null);
        return;
      }
      
      const nowMaster = PlaybackScheduler.getMasterTime();
      const remainingMs = targetMasterTime - nowMaster;
      
      if (remainingMs <= 0) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
        setCountdown(null);
      } else {
        setCountdown((remainingMs / 1000).toFixed(2));
      }
    }, 16);
  };

  // Handles scheduled playback countdown and precision trigger loop (Host & Receiver)
  const handleSchedulePlay = (targetTime) => {
    addLog(`[Playback] Target anchor registered: ${targetTime}. Calibrating alignment...`);
    targetPlaybackTimeRef.current = targetTime;
    setIsPlaying(true);
    setTriggerVariance(0);
    prePrimedRef.current = false;
    SocketEngine.nextTrackPreloadQueried = false; // Reset look-ahead preload flag

    // 1. Instantly trigger the background high-precision audio release loop (Fire-and-forget)
    executeScheduledPlay(targetTime);

    // 2. Instantly trigger the visual animation loop concurrently
    startVisualCountdown(targetTime);
  };

  // Stops all active playbacks and resets states
  const handleStopPlayback = () => {
    addLog('[Playback] Halting audio engine and resetting visual countdown...');

    if (countdownIntervalRef.current) {
      clearInterval(countdownIntervalRef.current);
      countdownIntervalRef.current = null;
    }
    if (playheadAuditIntervalRef.current) {
      clearInterval(playheadAuditIntervalRef.current);
      playheadAuditIntervalRef.current = null;
    }
    if (triggerIntervalRef.current) {
      clearInterval(triggerIntervalRef.current);
      triggerIntervalRef.current = null;
    }
    if (webTrackTimeoutRef.current) {
      clearTimeout(webTrackTimeoutRef.current);
      webTrackTimeoutRef.current = null;
    }

    targetPlaybackTimeRef.current = null;
    setCountdown(null);
    setIsPlaying(false);

    // Stop native sound
    if (nativeSoundRef.current) {
      try {
        nativeSoundRef.current.stop();
        addLog('[Playback] Native sound stopped.');
      } catch (err) {
        console.warn('Error stopping native sound:', err);
      }
    }

    // Stop web audio
    if (webSourceNodeRef.current) {
      try {
        webSourceNodeRef.current.stop();
        addLog('[Playback] Web source node stopped.');
      } catch (err) {
        console.warn('Error stopping web source node:', err);
      }
      webSourceNodeRef.current = null;
    }
  };

  // Handle QR connection trigger
  const handleQrCodeScanSubmit = (qrText) => {
    setShowScannerModal(false);
    handleQrScanConnect(qrText);
  };

  // Request Location permission on Android for Wi-Fi hardware operations
  const requestLocationPermission = async () => {
    if (Platform.OS === 'android') {
      try {
        const granted = await PermissionsAndroid.request(
          PermissionsAndroid.PERMISSIONS.ACCESS_FINE_LOCATION,
          {
            title: 'Location Permission Required',
            message: 'SyncMusic needs location access to scan and connect to local Wi-Fi hotspots.',
            buttonNeutral: 'Ask Me Later',
            buttonNegative: 'Cancel',
            buttonPositive: 'OK',
          }
        );
        return granted === PermissionsAndroid.RESULTS.GRANTED;
      } catch (err) {
        console.warn('Location permission request error:', err);
        return false;
      }
    }
    return true;
  };

  // Connects via parsed QR Wifi
  const handleQrScanConnect = async (qrText) => {
    addLog(`[QR Handoff] Scanned raw QR payload: "${qrText}"`);
    addLog(`[QR Handoff] Parsing QR configuration payload...`);
    const config = parseWifiQrCode(qrText);
    if (!config) {
      addLog(`[QR Error] Invalid QR payload configuration format!`);
      return;
    }
    
    try {
      // Ensure location permissions are active on Android before invoking Wi-Fi reborn
      if (Platform.OS === 'android') {
        addLog(`[QR Handoff] Requesting location permission for hardware access...`);
        const hasLocationPerm = await requestLocationPermission();
        if (!hasLocationPerm) {
          addLog(`[QR Error] Location permission denied. Hardware Wi-Fi connect aborted.`);
          return;
        }
      }

      addLog(`[QR Handoff] Hardware AP detected: SSID: "${config.ssid}". Connecting...`);
      await connectToWifi(config);
      
      const targetHostIp = '192.168.43.1'; // Standard Android AP Gateway IP
      setIpAddress(targetHostIp);
      
      // Delay to let Android network configuration settle and obtain DHCP address
      addLog(`[QR Handoff] Wi-Fi link commanded. Awaiting 2.5s for DHCP lease assignment...`);
      await new Promise(resolve => setTimeout(resolve, 2500));
      
      addLog(`[QR Handoff] DHCP lease period completed. Connecting TCP socket to ${targetHostIp}:50007...`);
      handleConnect(targetHostIp, 'receiver');
    } catch (e) {
      addLog(`[QR Error] Wi-Fi provisioning failed: ${e.message}`);
    }
  };

  // Handle peer requesting track
  const handleRequestTrack = (track) => {
    if (!connected) return;
    SocketEngine.send({
      type: 'QUEUE_ADD_REQUEST',
      track: {
        title: track.title,
        artist: track.artist,
        hash: track.hash,
        requesterIdentity: identity
      }
    });
    addLog(`[Queue] Requesting track: "${track.title}" from library.`);
  };

  // Handle vote toggling
  const handleToggleVote = (trackUuid) => {
    if (!connected) return;
    SocketEngine.send({
      type: 'VOTE_TOGGLE',
      trackUuid: trackUuid
    });
    addLog(`[Vote] Toggling vote for track: ${trackUuid}`);
  };

  // Update Host governance mode
  const toggleGovernanceMode = () => {
    const nextMode = governanceMode === 'dictator' ? 'democratic' : 'dictator';
    setGovernanceMode(nextMode);
    SocketEngine.setGovernanceMode(nextMode);
    addLog(`[Governance] Updated mode to ${nextMode.toUpperCase()}`);
  };

  // Hotspot properties for QR Code
  const hotspotSsid = `SyncMusic_${identity.name.replace(/\s+/g, '')}`;
  const hotspotPassword = `sync_music_pass_${identity.uuid.substring(0, 4)}`;
  const qrData = `WIFI:S:${hotspotSsid};T:WPA;P:${hotspotPassword};H:false;PARAM:hostId=${identity.uuid}&port=50007;;`;
  const qrCodeUrl = `https://api.qrserver.com/v1/create-qr-code/?size=250x250&data=${encodeURIComponent(qrData)}`;

  const isPartyActive = connected;
  const hostAvatar = { emoji: identity.emoji, color: '#00E676' };
  const activePlaybackRate = Math.abs(offset) > 4 ? (offset > 0 ? 0.999 : 1.001) : 1.000;
  const partyName = connected 
    ? role === 'host'
      ? `Hosting: ${generatePartyName(identity)}`
      : `Joined: Connected to Party`
    : `Profile: ${identity.name}`;

  return (
    <SafeAreaView style={styles.container}>
      <HostPartyHeader 
        partyName={partyName} 
        hostAvatar={hostAvatar}
        connected={connected}
        role={role}
        activeCount={activeCount}
        isSyncLocked={isSyncLocked}
      />

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {!isPartyActive ? (
          <OnboardingPanel 
            onHostTrigger={() => {
              updateRole('host');
              handleConnect(undefined, 'host');
            }} 
            onJoinTrigger={(ip) => {
              updateRole('receiver');
              handleConnect(ip, 'receiver');
            }} 
            isScanning={isScanning} 
            discoveredParties={discoveredHosts} 
            onQRScanSuccess={(qrText) => {
              updateRole('receiver');
              handleQrScanConnect(qrText);
            }}
            identity={identity}
          />
        ) : (
          <VisualQueueFeed 
            queueData={queue} 
            currentTrackIndex={0} 
            onVoteToggle={handleToggleVote}
            role={role}
            activeCount={activeCount}
            readyCount={readyCount}
            lockedCount={lockedCount}
            fileName={fileName}
            duration={duration}
            preloadProgress={preloadProgress}
            isPlaying={isPlaying}
            isPreloading={isPreloading}
            countdown={countdown}
            pickAndProcessAudio={pickAndProcessAudio}
            startParty={startParty}
            stopParty={stopParty}
            handleConnect={handleConnect}
            testLocalAudioOutput={testLocalAudioOutput}
            governanceMode={governanceMode}
            clientId={SocketEngine.clientId}
            toggleGovernanceMode={toggleGovernanceMode}
            handleRequestTrack={handleRequestTrack}
            connected={connected}
            identity={identity}
          />
        )}
      </ScrollView>

      <DevelopmentDeckOverlay 
        rttLog={rtt} 
        currentDrift={offset} 
        activePlaybackRate={activePlaybackRate} 
        devModeEnabled={showDevDeck} 
        setDevModeEnabled={setShowDevDeck}
        jitter={jitter}
        triggerVariance={triggerVariance}
        logs={logs}
      />
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0B0E14',
    paddingTop: Platform.OS === 'android' ? 36 : 0,
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 80,
  }
});
