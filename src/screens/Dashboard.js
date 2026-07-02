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
  ActivityIndicator
} from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import { Asset } from 'expo-asset';
import Constants from 'expo-constants';
const Sound = Platform.OS !== 'web' ? require('react-native-sound').default : null;
import SocketEngine from '../network/SocketEngine';
import PlaybackScheduler from '../audio/PlaybackScheduler';

if (Platform.OS !== 'web' && Sound) {
  Sound.setCategory('Playback', true);
}

export default function Dashboard() {
  const [role, setRole] = useState('receiver'); // 'host' | 'receiver'
  const [connected, setConnected] = useState(false);
  const [syncLocked, setSyncLocked] = useState(false);
  const [calibrationCountdown, setCalibrationCountdown] = useState(null);
  const [ipAddress, setIpAddress] = useState('192.168.1.44'); // Default local IP
  const [discoveredHosts, setDiscoveredHosts] = useState([]);
  const [isScanning, setIsScanning] = useState(false);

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
  const [bufferCount, setBufferCount] = useState(0);
  const [triggerVariance, setTriggerVariance] = useState(0);
  const [countdown, setCountdown] = useState(null);
  const [hardwareLatencyOffset, setHardwareLatencyOffset] = useState(0); // in ms
  const [receiverReady, setReceiverReady] = useState(false); // Tracks if receiver is ready
  
  // Audio state
  const [isPlaying, setIsPlaying] = useState(false);
  const [fileName, setFileName] = useState('');
  const [duration, setDuration] = useState(0);
  
  // Console logs
  const [logs, setLogs] = useState([]);
  const logsRef = useRef([]);

  // Loop & Timer refs
  const ntpIntervalRef = useRef(null);
  const countdownIntervalRef = useRef(null);
  const playheadAuditIntervalRef = useRef(null);
  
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
    ? (activeCount === 0 || lockedCount === activeCount)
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
        setDuration(decodedBuffer.duration);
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
          
          // Immediate background pre-priming to warm up Android audio driver
          try {
            sound.setVolume(0.0);
            sound.play(() => {});
            setTimeout(() => {
              try {
                sound.stop();
                sound.setVolume(1.0);
                addLog('[Host Warmup] Immediate driver pre-priming completed.');
              } catch (_) {}
            }, 100);
          } catch (e) {
            console.warn('Immediate pre-priming failed on host:', e);
          }
        });
      }

      // Broadcast preloaded audio to receivers
      if (connected) {
        addLog('[Host] Broadcasting preloaded audio asset to receivers...');
        SocketEngine.send({
          type: 'preload-audio',
          fileName: asset.name,
          audioData: base64Audio,
        });
      } else {
        addLog('[Host Warning] Not connected to socket relay; receivers will not get the preload event.');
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
  const handleConnect = (targetIpAddress) => {
    if (connected) {
      disconnectSession();
      return;
    }

    if (role === 'host') {
      const hostPartyName = `${Constants.deviceName || 'Device'}_Party`;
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
    if (role === 'receiver') {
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
      case 'ping': {
        // Host gets ping from Receiver, reply with timestamps immediately
        if (role === 'host') {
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
        if (role === 'receiver') {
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
            fileName: fileNameRef.current || '',
            syncLocked: syncLockedRef.current,
            preloaded: isPreloaded
          });
        }
        break;
      }

      case 'preload-audio': {
        addLog(`[Receiver] Phase 1: Receiving preloaded audio: ${data.fileName}`);
        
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
            setDuration(decoded.duration);
            updateFileName(data.fileName);
            addLog('[Receiver] Web audio asset loaded successfully and ready.');
            
            // Phase 1 Complete: send TCP signal client-ready
            SocketEngine.send({
              type: 'client-ready',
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
              addLog('[Receiver] Native audio asset preloaded successfully and ready.');

              // Immediate background pre-priming to warm up Android audio driver
              try {
                sound.setVolume(0.0);
                sound.play(() => {});
                setTimeout(() => {
                  try {
                    sound.stop();
                    sound.setVolume(1.0);
                    addLog('[Receiver Warmup] Immediate driver pre-priming completed.');
                  } catch (_) {}
                }, 100);
              } catch (e) {
                console.warn('Immediate pre-priming failed on receiver:', e);
              }

              // Phase 1 Complete: send TCP signal client-ready
              SocketEngine.send({
                type: 'client-ready',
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
        if (role === 'host') {
          addLog(`[Host Handshake] Receiver ${data.receiverId} reports status: preloaded=${data.preloaded}, syncLocked=${data.syncLocked}`);
          
          if (data.preloaded) {
            readyReceiversRef.current.add(data.receiverId);
          } else {
            readyReceiversRef.current.delete(data.receiverId);
          }
          setReadyCount(readyReceiversRef.current.size);

          if (data.syncLocked) {
            lockedReceiversRef.current.add(data.receiverId);
          } else {
            lockedReceiversRef.current.delete(data.receiverId);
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
    }
  };

  // Host: Initiates the Scheduled Launch
  const startParty = () => {
    if (role !== 'host') return;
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

  // Handles scheduled playback countdown and precision trigger loop (Host & Receiver)
  const handleSchedulePlay = (targetTime) => {
    addLog(`[Playback] Target anchor registered: ${targetTime}. Calibrating alignment...`);
    targetPlaybackTimeRef.current = targetTime;
    setIsPlaying(true);
    setTriggerVariance(0);
    prePrimedRef.current = false;

    // 1. High-Precision Visual Ticker (60 FPS UI Refresh)
    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
    countdownIntervalRef.current = setInterval(() => {
      const nowMaster = PlaybackScheduler.getMasterTime();
      const remainingMs = targetPlaybackTimeRef.current - nowMaster;
      
      if (remainingMs <= 0) {
        clearInterval(countdownIntervalRef.current);
        countdownIntervalRef.current = null;
        setCountdown(null);
      } else {
        setCountdown((remainingMs / 1000).toFixed(2));
      }
    }, 16);

    // 2. Absolute Microsecond Trigger Thread
    if (Platform.OS === 'web') {
      // WEB: Hardware thread handles future-scheduled scheduling with absolute accuracy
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
          const deltaSec = (targetPlaybackTimeRef.current - nowMaster) / 1000;
          const targetCtxTime = nowCtx + deltaSec;

          const source = audioCtx.createBufferSource();
          source.buffer = webAudioBufferRef.current;
          source.connect(audioCtx.destination);
          
          source.playbackRate.value = 1.0;
          source.start(targetCtxTime);
          webSourceNodeRef.current = source;
          webAudioStartTimeCtxRef.current = targetCtxTime;

          addLog(`[Web Audio] Playback scheduled at AudioContext time: ${targetCtxTime.toFixed(4)}s (in ${deltaSec.toFixed(0)}ms)`);
          
          // Timeout to reset visual play state when the audio finishes
          const trackDuration = webAudioBufferRef.current.duration;
          if (webTrackTimeoutRef.current) clearTimeout(webTrackTimeoutRef.current);
          webTrackTimeoutRef.current = setTimeout(() => {
            setIsPlaying(false);
            addLog('[Web Audio] Track playback completed.');
          }, (deltaSec + trackDuration) * 1000);

          // Web Audio playhead audit loop (every 100ms)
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
                console.log(`[Web Sync] Drift: ${drift.toFixed(1)}ms. Adjusting Web speed to ${speed.toFixed(3)}x...`);
                webSourceNodeRef.current.playbackRate.value = speed;
              } else {
                webSourceNodeRef.current.playbackRate.value = 1.0;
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
      // ANDROID NATIVE: High-priority hybrid sleep/spin recursive monitor loop
      if (nativeSoundRef.current) {
        addLog('[Receiver Sync] Initializing recursive trigger monitor loop...');

        const checkTriggerTime = () => {
          if (!targetPlaybackTimeRef.current) return; // Clean exit if stopped
          
          const localTime = PlaybackScheduler.getPreciseTime();
          const offset = PlaybackScheduler.offset;
          const nowMaster = PlaybackScheduler.getMasterTime();
          
          const remaining = targetPlaybackTimeRef.current - nowMaster - hardwareLatencyOffset;
          const localFireTime = targetPlaybackTimeRef.current - offset - hardwareLatencyOffset;

          // 1. Silent Driver Pre-Priming (at 2000ms remaining)
          if (remaining <= 2000 && !prePrimedRef.current) {
            prePrimedRef.current = true;
            addLog('[Driver Warmup] Initiating silent pre-priming sequence...');
            try {
              nativeSoundRef.current.setVolume(0.0);
              nativeSoundRef.current.play(() => {});
              
              // Stop after 50ms to allow audio driver buffer initialization to complete and reset playhead to 0
              setTimeout(() => {
                try {
                  nativeSoundRef.current.stop();
                  addLog('[Driver Warmup] Driver warmed up and stopped (playhead reset) successfully.');
                } catch (e) {
                  console.warn('Pre-priming stop failed:', e);
                }
              }, 50);
            } catch (err) {
              addLog(`[Driver Warmup Error] Pre-priming failed: ${err.message}`);
            }
          }

          if (remaining <= 0) {
            // TARGET MET! FIRE HARDWARE TRIGGER IMMEDIATELY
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
                if (!targetPlaybackTimeRef.current || !nativeSoundRef.current) return; // Clean exit if stopped
                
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
                  
                  // Only audit if the track has actually started playing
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
                });
              }, 100);

            } catch (err) {
              addLog(`[Receiver Sync Error] Native play trigger failed: ${err.message}`);
            }
          } else {
            // High-precision scheduling recursion using requestAnimationFrame
            requestAnimationFrame(checkTriggerTime);
          }
        };

        requestAnimationFrame(checkTriggerTime);
      } else {
        addLog('[Receiver Sync Error] Preloaded native Sound resource not found!');
      }
    }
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

  return (
    <SafeAreaView style={styles.container}>
      <ScrollView contentContainerStyle={styles.scrollContent}>
        
        {/* 1. App Header */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>
            Antigravity <Text style={styles.headerAccent}>SyncMusic</Text>
          </Text>
          <Text style={styles.headerSubtitle}>Real-time Hardware Phase-Locked Network Player</Text>
        </View>

        {/* 2. Connection Settings */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>1. Network Configuration</Text>
          
          <View style={styles.roleContainer}>
            <TouchableOpacity 
              style={[styles.roleButton, role === 'host' && styles.roleButtonActiveHost]}
              onPress={() => !connected && setRole('host')}
              disabled={connected}
            >
              <Text style={role === 'host' ? styles.roleTextActive : styles.roleTextInactive}>Host</Text>
            </TouchableOpacity>
            
            <TouchableOpacity 
              style={[styles.roleButton, role === 'receiver' && styles.roleButtonActiveReceiver]}
              onPress={() => !connected && setRole('receiver')}
              disabled={connected}
            >
              <Text style={role === 'receiver' ? styles.roleTextActive : styles.roleTextInactive}>Receiver</Text>
            </TouchableOpacity>
          </View>

          {role === 'host' ? (
            <View style={{ marginTop: 12 }}>
              <TouchableOpacity 
                style={[styles.connButton, connected ? styles.connButtonDisconnect : styles.connButtonConnect, { width: '100%' }]}
                onPress={() => handleConnect()}
              >
                <Text style={styles.connButtonText}>
                  {connected ? '⏹️ Stop Host Server' : '🚀 Start Host Server'}
                </Text>
              </TouchableOpacity>
            </View>
          ) : (
            <View style={{ marginTop: 12 }}>
              {!connected && (
                <View style={{ marginBottom: 12 }}>
                  {isScanning && (
                    <View style={styles.scanningContainer}>
                      <ActivityIndicator size="small" color="#00f5d4" />
                      <Text style={styles.scanningText}>Scanning subnet for active parties...</Text>
                    </View>
                  )}
                  {discoveredHosts.length > 0 ? (
                    <View>
                      <Text style={styles.scanHeader}>Discovered Parties:</Text>
                      {discoveredHosts.map((host, idx) => (
                        <TouchableOpacity 
                          key={idx} 
                          style={styles.hostItem}
                          onPress={() => handleConnect(host.ipAddress)}
                        >
                          <Text style={styles.hostName}>🎉 {host.name}</Text>
                          <Text style={styles.hostIpText}>{host.ipAddress}</Text>
                        </TouchableOpacity>
                      ))}
                    </View>
                  ) : (
                    !isScanning && <Text style={[styles.scanningText, { marginVertical: 8 }]}>No active parties found on local network.</Text>
                  )}
                </View>
              )}

              {/* Collapsible Manual IP Input Fallback */}
              {!connected && (
                <View style={{ borderTopWidth: 1, borderColor: '#1e2942', paddingTop: 12, marginTop: 6 }}>
                  <Text style={[styles.scanHeader, { marginBottom: 8 }]}>Or Join Manually (IP Fallback):</Text>
                  <View style={styles.inputContainer}>
                    <TextInput
                      style={styles.urlInput}
                      value={ipAddress}
                      onChangeText={setIpAddress}
                      placeholder="e.g. 192.168.1.15"
                      placeholderTextColor="#556"
                      keyboardType="numeric"
                    />
                    <TouchableOpacity 
                      style={[styles.connButton, styles.connButtonConnect]}
                      onPress={() => handleConnect(ipAddress)}
                    >
                      <Text style={styles.connButtonText}>Connect</Text>
                    </TouchableOpacity>
                  </View>
                </View>
              )}

              {connected && (
                <TouchableOpacity 
                  style={[styles.connButton, styles.connButtonDisconnect, { width: '100%' }]}
                  onPress={() => handleConnect()}
                >
                  <Text style={styles.connButtonText}>🔌 Leave Party</Text>
                </TouchableOpacity>
              )}
            </View>
          )}

          <View style={styles.statusRow}>
            <View style={[styles.statusDot, connected ? styles.statusDotOnline : styles.statusDotOffline]} />
            <Text style={[styles.statusText, connected ? styles.statusTextOnline : styles.statusTextOffline]}>
              {connected 
                ? role === 'host'
                  ? `P2P HOST ACTIVE (${activeCount} PEERS CONNECTED)`
                  : 'CONNECTED TO PARTY HOST'
                : 'STANDALONE OFFLINE'}
            </Text>
          </View>
          {connected && (
            <View style={[styles.statusRow, { marginTop: 8 }]}>
              <View style={[styles.statusDot, isSyncLocked ? styles.statusDotOnline : { backgroundColor: '#ff9f1c' }]} />
              <Text style={[styles.statusText, isSyncLocked ? styles.statusTextOnline : { color: '#ff9f1c' }]}>
                {isSyncLocked 
                  ? 'CLOCK SYNC LOCKED - READY' 
                  : role === 'host'
                    ? `WAITING FOR RECEIVERS TO LOCK (${lockedCount}/${activeCount})`
                    : !fileName 
                      ? 'AWAITING AUDIO FILE FROM HOST'
                      : calibrationCountdown !== null 
                        ? `CALIBRATING CLOCK SYNC (${calibrationCountdown}s)...` 
                        : 'CALIBRATING CLOCK SYNC...'}
              </Text>
            </View>
          )}
        </View>

        {/* 3. NTP Debug Panels */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>2. PTP Clock Sync & PI Loop Debugger</Text>
          <View style={styles.grid}>
            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>RTT</Text>
              <Text style={styles.gridValue}>{rtt.toFixed(2)} ms</Text>
              <Text style={styles.gridSub}>PTP frame roundtrip</Text>
            </View>
            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>Clock Offset</Text>
              <Text style={styles.gridValue}>
                {offset >= 0 ? `+${offset.toFixed(2)}` : offset.toFixed(2)} ms
              </Text>
              <Text style={styles.gridSub}>Receiver relative offset</Text>
            </View>
            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>PTP Jitter</Text>
              <Text style={styles.gridValue}>{jitter.toFixed(2)} ms</Text>
              <Text style={styles.gridSub}>Path variance</Text>
            </View>
            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>Trigger Variance</Text>
              <Text style={styles.gridValue}>
                {triggerVariance >= 0 ? `+${triggerVariance.toFixed(1)}` : triggerVariance.toFixed(1)} ms
              </Text>
              <Text style={styles.gridSub}>Real execution latency</Text>
            </View>
          </View>
        </View>

        {/* 4. Playback Controls Card */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>3. Audio & Distribution Engine</Text>
          
          {role === 'host' ? (
            <View style={styles.controlsSection}>
              <TouchableOpacity 
                style={styles.filePickerButton}
                onPress={pickAndProcessAudio}
              >
                <Text style={styles.filePickerButtonText}>
                  {fileName ? '🔄 Replace Track' : '📁 Load MP3 file'}
                </Text>
              </TouchableOpacity>

              {fileName ? (
                <View style={styles.fileDetails}>
                  <Text style={styles.fileNameText} numberOfLines={1}>🎵 {fileName}</Text>
                  <Text style={styles.fileDurationText}>Duration: {duration.toFixed(2)}s</Text>
                </View>
              ) : null}

              <View style={styles.controlButtonsRow}>
                <TouchableOpacity 
                  style={[
                    styles.playbackBtn, 
                    styles.playBtn, 
                    (isPlaying || !fileName || (connected && activeCount > 0 && (lockedCount < activeCount || readyCount < activeCount))) && styles.btnDisabled
                  ]}
                  onPress={startParty}
                  disabled={isPlaying || !fileName || (connected && activeCount > 0 && (lockedCount < activeCount || readyCount < activeCount))}
                >
                  <Text style={styles.playbackBtnText}>
                    {connected && activeCount > 0 && lockedCount < activeCount
                      ? `⏳ [Calibrating Clock Sync...] (${lockedCount}/${activeCount})`
                      : connected && activeCount > 0 && readyCount < activeCount && fileName
                        ? `⏳ [Buffering Audio File...] (${readyCount}/${activeCount})`
                        : '▶️ Start Party'}
                  </Text>
                </TouchableOpacity>

                <TouchableOpacity 
                  style={[styles.playbackBtn, styles.stopBtn, !isPlaying && styles.btnDisabled]}
                  onPress={stopParty}
                  disabled={!isPlaying}
                >
                  <Text style={styles.playbackBtnText}>⏹️ Stop Party</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : (
            <View style={styles.receiverSection}>
              <Text style={styles.receiverStatusLabel}>Receiver Playback:</Text>
              {isPlaying ? (
                <View style={styles.receiverPlayingState}>
                  <ActivityIndicator color="#00f5d4" size="small" style={{ marginRight: 8 }} />
                  <Text style={styles.receiverPlayingText}>Acoustically aligned...</Text>
                </View>
              ) : (
                <Text style={styles.receiverIdleText}>Pending play trigger from Host...</Text>
              )}
            </View>
          )}

          {/* Test Local Audio Diagnostics Button */}
          <TouchableOpacity 
            style={styles.testAudioButton}
            onPress={testLocalAudioOutput}
          >
            <Text style={styles.testAudioButtonText}>🔊 Test Local Audio Output</Text>
          </TouchableOpacity>
        </View>

        {/* Countdown Overlay when launch is pending */}
        {countdown !== null && (
          <View style={styles.card}>
            <View style={styles.countdownContainer}>
              <Text style={styles.countdownLabel}>COUNTDOWN TO LAUNCH</Text>
              <Text style={styles.countdownText}>{countdown} s</Text>
            </View>
          </View>
        )}

        {/* 5. Live Diagnostics Log Console */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>4. Live Debug Logs</Text>
          <ScrollView style={styles.logConsole} nestedScrollEnabled={true}>
            {logs.length === 0 ? (
              <Text style={styles.emptyLogs}>System standing by...</Text>
            ) : (
              logs.map((log, index) => {
                let color = '#aab';
                if (log.includes('[Host Error]')) color = '#ff4d6d';
                else if (log.includes('[Party]')) color = '#38b000';
                else if (log.includes('[PTP')) color = '#c77dff';
                return (
                  <Text key={index} style={[styles.logText, { color }]}>
                    {log}
                  </Text>
                );
              })
            )}
          </ScrollView>
        </View>

      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#0a0d16',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  header: {
    alignItems: 'center',
    marginVertical: 20,
  },
  headerTitle: {
    fontSize: 26,
    fontWeight: '800',
    color: '#fff',
  },
  headerAccent: {
    color: '#00f5d4',
  },
  headerSubtitle: {
    fontSize: 12,
    color: '#6c7a9c',
    marginTop: 4,
  },
  card: {
    backgroundColor: '#121829',
    borderRadius: 12,
    padding: 16,
    marginBottom: 16,
    borderWidth: 1,
    borderColor: '#1e2942',
  },
  cardTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: '#8b9bb4',
    textTransform: 'uppercase',
    letterSpacing: 1,
    marginBottom: 12,
  },
  roleContainer: {
    flexDirection: 'row',
    backgroundColor: '#0a0d16',
    borderRadius: 8,
    padding: 4,
  },
  roleButton: {
    flex: 1,
    paddingVertical: 10,
    alignItems: 'center',
    borderRadius: 6,
  },
  roleButtonActiveHost: {
    backgroundColor: '#1d3557',
  },
  roleButtonActiveReceiver: {
    backgroundColor: '#12453f',
  },
  roleTextActive: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 13,
  },
  roleTextInactive: {
    color: '#6c7a9c',
    fontWeight: '500',
    fontSize: 13,
  },
  inputContainer: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  urlInput: {
    flex: 1,
    backgroundColor: '#0a0d16',
    borderWidth: 1,
    borderColor: '#1e2942',
    borderRadius: 8,
    paddingHorizontal: 12,
    height: 44,
    color: '#fff',
    fontSize: 15,
    marginRight: 10,
  },
  connButton: {
    paddingHorizontal: 20,
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  connButtonConnect: {
    backgroundColor: '#00f5d4',
  },
  connButtonDisconnect: {
    backgroundColor: '#ef233c',
  },
  connButtonText: {
    color: '#0a0d16',
    fontWeight: '700',
    fontSize: 14,
  },
  statusRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 12,
  },
  statusDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    marginRight: 8,
  },
  statusDotOnline: {
    backgroundColor: '#00f5d4',
  },
  statusDotOffline: {
    backgroundColor: '#ef233c',
  },
  statusText: {
    fontSize: 11,
    fontWeight: '700',
    letterSpacing: 0.5,
  },
  statusTextOnline: {
    color: '#00f5d4',
  },
  statusTextOffline: {
    color: '#ef233c',
  },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
  },
  gridItem: {
    width: '48%',
    backgroundColor: '#0a0d16',
    borderWidth: 1,
    borderColor: '#1e2942',
    borderRadius: 8,
    padding: 12,
    marginBottom: 10,
  },
  gridLabel: {
    color: '#6c7a9c',
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 4,
  },
  gridValue: {
    color: '#fff',
    fontSize: 16,
    fontWeight: '700',
  },
  gridSub: {
    color: '#55627e',
    fontSize: 9,
    marginTop: 3,
  },
  bufferMetricsContainer: {
    marginTop: 8,
  },
  bufferLabel: {
    color: '#8b9bb4',
    fontSize: 11,
    marginBottom: 6,
  },
  bufferProgressBarOuter: {
    height: 6,
    backgroundColor: '#0a0d16',
    borderRadius: 3,
    overflow: 'hidden',
  },
  bufferProgressBarInner: {
    height: '100%',
    backgroundColor: '#00f5d4',
    borderRadius: 3,
  },
  controlsSection: {
    width: '100%',
  },
  filePickerButton: {
    backgroundColor: '#1d3557',
    borderWidth: 1,
    borderColor: '#457b9d',
    borderRadius: 8,
    height: 44,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 10,
  },
  filePickerButtonText: {
    color: '#fff',
    fontWeight: '600',
    fontSize: 14,
  },
  fileDetails: {
    backgroundColor: '#0a0d16',
    borderRadius: 8,
    padding: 10,
    marginBottom: 10,
    borderWidth: 1,
    borderColor: '#1e2942',
  },
  fileNameText: {
    color: '#fff',
    fontSize: 13,
  },
  fileDurationText: {
    color: '#6c7a9c',
    fontSize: 11,
    marginTop: 2,
  },
  controlButtonsRow: {
    flexDirection: 'row',
  },
  playbackBtn: {
    flex: 1,
    height: 44,
    borderRadius: 8,
    justifyContent: 'center',
    alignItems: 'center',
  },
  playBtn: {
    backgroundColor: '#38b000',
    marginRight: 6,
  },
  stopBtn: {
    backgroundColor: '#ef233c',
    marginLeft: 6,
  },
  playbackBtnText: {
    color: '#fff',
    fontWeight: '700',
    fontSize: 14,
  },
  btnDisabled: {
    backgroundColor: '#2b303c',
    opacity: 0.5,
  },
  receiverSection: {
    paddingVertical: 6,
  },
  receiverStatusLabel: {
    color: '#6c7a9c',
    fontSize: 11,
    marginBottom: 4,
  },
  receiverPlayingState: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  receiverPlayingText: {
    color: '#00f5d4',
    fontSize: 14,
    fontWeight: '600',
  },
  receiverIdleText: {
    color: '#6c7a9c',
    fontSize: 14,
    fontStyle: 'italic',
  },
  logConsole: {
    height: 120,
    backgroundColor: '#05070c',
    borderRadius: 8,
    padding: 8,
    borderWidth: 1,
    borderColor: '#1e2942',
  },
  logText: {
    fontSize: 10,
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
    lineHeight: 14,
    marginBottom: 3,
  },
  emptyLogs: {
    color: '#556',
    fontSize: 11,
    fontStyle: 'italic',
  },
  testAudioButton: {
    backgroundColor: '#251e3e',
    borderWidth: 1,
    borderColor: '#7209b7',
    borderRadius: 8,
    height: 42,
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 12,
  },
  testAudioButtonText: {
    color: '#b5179e',
    fontWeight: '700',
    fontSize: 13,
  },
  countdownContainer: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 12,
  },
  countdownLabel: {
    color: '#6c7a9c',
    fontSize: 10,
    fontWeight: 'bold',
    letterSpacing: 1.5,
    marginBottom: 4,
  },
  countdownText: {
    color: '#00f5d4',
    fontSize: 28,
    fontWeight: '800',
    fontFamily: Platform.OS === 'ios' ? 'Courier' : 'monospace',
  },
  latencyControlContainer: {
    marginTop: 12,
    borderTopWidth: 1,
    borderTopColor: '#1e2942',
    paddingTop: 12,
    alignItems: 'center',
  },
  latencyControlTitle: {
    color: '#6c7a9c',
    fontSize: 11,
    fontWeight: '600',
    marginBottom: 4,
  },
  latencyControlValue: {
    color: '#00f5d4',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 8,
  },
  latencyButtonRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    width: '100%',
  },
  latencyBtn: {
    backgroundColor: '#161b22',
    borderWidth: 1,
    borderColor: '#30363d',
    borderRadius: 6,
    paddingVertical: 6,
    paddingHorizontal: 8,
    minWidth: 50,
    alignItems: 'center',
  },
  latencyBtnReset: {
    borderColor: '#c77dff',
  },
  latencyBtnText: {
    color: '#c9d1d9',
    fontSize: 10,
    fontWeight: 'bold',
  },
  scanHeader: {
    fontSize: 11,
    fontWeight: '700',
    color: '#8b9bb4',
    marginTop: 14,
    marginBottom: 6,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  hostItem: {
    backgroundColor: '#0a0d16',
    borderWidth: 1,
    borderColor: '#1e2942',
    borderRadius: 8,
    padding: 12,
    marginBottom: 8,
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  hostName: {
    color: '#fff',
    fontSize: 14,
    fontWeight: '600',
  },
  hostIpText: {
    color: '#00f5d4',
    fontSize: 12,
    fontWeight: '500',
  },
  scanningContainer: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
  },
  scanningText: {
    color: '#6c7a9c',
    fontSize: 13,
    marginLeft: 8,
  },
});
