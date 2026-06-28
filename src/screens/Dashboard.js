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
const Sound = Platform.OS !== 'web' ? require('react-native-sound').default : null;
import SocketEngine from '../network/SocketEngine';
import PlaybackScheduler from '../audio/PlaybackScheduler';

if (Platform.OS !== 'web' && Sound) {
  Sound.setCategory('Playback', true);
}

export default function Dashboard() {
  const [role, setRole] = useState('receiver'); // 'host' | 'receiver'
  const [connected, setConnected] = useState(false);
  const [ipAddress, setIpAddress] = useState('192.168.1.44'); // Default local IP to override
  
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
  
  // Web Audio Context reference
  const webAudioCtxRef = useRef(null);
  const webAudioBufferRef = useRef(null);
  const webSourceNodeRef = useRef(null);
  const webTrackTimeoutRef = useRef(null);

  // Native Audio references
  const nativeAudioPathRef = useRef(null);
  const nativeSoundRef = useRef(null);

  // Future playback variables
  const targetPlaybackTimeRef = useRef(null);
  const prePrimedRef = useRef(false);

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

  // Cleanup on unmount or role switch
  // Configure native audio mode and session cleanups on mount
  useEffect(() => {
    const setupNativeAudio = async () => {
      if (Platform.OS !== 'web' && Audio) {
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

  const disconnectSession = () => {
    addLog('[Cleanup] Disconnecting active socket and clearing schedulers...');
    SocketEngine.disconnect();
    setConnected(false);
    
    // Clear all interval loops
    if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
    if (countdownIntervalRef.current) clearInterval(countdownIntervalRef.current);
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

  // Select File & Decode to 50ms chunks (Web Host only)
  const pickAndProcessAudio = async () => {
    if (Platform.OS !== 'web') {
      addLog('[Host Error] Audio file loading/slicing is restricted to Web browsers (Laptop Host).');
      return;
    }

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
      setFileName(asset.name);
      setReceiverReady(false);
      addLog(`[Host] Loading MP3 file: ${asset.name}`);

      // Read selected document into ArrayBuffer
      const response = await fetch(asset.uri);
      const arrayBuffer = await response.arrayBuffer();

      // Base64 encode the entire original file data (MP3/MPEG)
      addLog('[Host] Converting file to Base64 (this may take a moment for large files)...');
      const base64Audio = arrayBufferToBase64(arrayBuffer);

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
          
          const sound = new Sound(resolvedUri, '', (error) => {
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
  const handleConnect = () => {
    if (connected) {
      disconnectSession();
      return;
    }

    const serverUrl = `ws://${ipAddress}:8082`;
    addLog(`[Socket] Connecting to ${serverUrl} as role: "${role}"...`);

    SocketEngine.connect(
      serverUrl,
      role,
      (data) => handleSocketMessage(data),
      () => {
        addLog('[Socket] Disconnected from server.');
        setConnected(false);
        disconnectSession();
      }
    );
    setConnected(true);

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

    // If Receiver: trigger NTP sync cycles
    if (role === 'receiver') {
      if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
      
      // Fire first ping in 800ms to allow connection handshake to complete
      setTimeout(() => {
        if (SocketEngine.isConnected()) {
          SocketEngine.send({
            type: 'ping',
            t1: PlaybackScheduler.getPreciseTime()
          });
        }
      }, 800);

      ntpIntervalRef.current = setInterval(() => {
        if (SocketEngine.isConnected()) {
          SocketEngine.send({
            type: 'ping',
            t1: PlaybackScheduler.getPreciseTime()
          });
        }
      }, 1500); // 1.5s interval for fast initial synchronization
    }
  };

  // Message router
  const handleSocketMessage = async (data) => {
    switch (data.type) {
      case 'ping': {
        // Host gets ping from Receiver, reply with timestamps immediately
        if (role === 'host') {
          const t2 = PlaybackScheduler.getPreciseTime();
          SocketEngine.send({
            type: 'pong',
            t1: data.t1,
            t2: t2,
            t4: PlaybackScheduler.getPreciseTime(),
            receiverId: data.receiverId
          });
        }
        break;
      }

      case 'pong': {
        // Receiver receives pong, calculate offset & network stats
        if (role === 'receiver') {
          const t3 = PlaybackScheduler.getPreciseTime();
          const { rtt: currentRtt, offset: currentOffset, jitter: currentJitter } = 
            PlaybackScheduler.addSyncSample(data.t1, data.t2, data.t4, t3);
          
          setRtt(currentRtt);
          setOffset(currentOffset);
          setJitter(currentJitter);
        }
        break;
      }

      case 'preload-audio': {
        addLog(`[Receiver] Receiving preloaded audio: ${data.fileName}`);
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
            setFileName(data.fileName);
            addLog('[Receiver] Web audio asset loaded successfully and ready.');
            
            // Handshake confirmation back to the host
            SocketEngine.send({
              type: 'client-ready',
              fileName: data.fileName
            });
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
            const sound = new Sound(tempPath, '', (error) => {
              if (error) {
                addLog(`[Receiver Error] Native Sound load failed: ${error.message}`);
                FileSystem.deleteAsync(tempPath).catch(() => {});
                return;
              }
              nativeSoundRef.current = sound;
              nativeAudioPathRef.current = tempPath;
              setFileName(data.fileName);
              addLog('[Receiver] Native audio asset preloaded successfully and ready.');
              
              // Handshake confirmation back to the host
              SocketEngine.send({
                type: 'client-ready',
                fileName: data.fileName
              });
            });
          } catch (err) {
            addLog(`[Receiver Error] Native file cache failed: ${err.message}`);
          }
        }
        break;
      }

      case 'client-ready': {
        if (role === 'host') {
          addLog(`[Host Handshake] Receiver reports ready for playback: ${data.fileName}`);
          setReceiverReady(true);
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
    if (!webAudioBufferRef.current) {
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
          
          // Lock speed at exactly 1.0x studio rate
          source.playbackRate.value = 1.0;
          
          // Schedule zero-latency start directly on the audio card timeline
          source.start(targetCtxTime);
          webSourceNodeRef.current = source;

          addLog(`[Web Audio] Playback scheduled at AudioContext time: ${targetCtxTime.toFixed(4)}s (in ${deltaSec.toFixed(0)}ms)`);
          
          // Timeout to reset visual play state when the audio finishes
          const trackDuration = webAudioBufferRef.current.duration;
          if (webTrackTimeoutRef.current) clearTimeout(webTrackTimeoutRef.current);
          webTrackTimeoutRef.current = setTimeout(() => {
            setIsPlaying(false);
            addLog('[Web Audio] Track playback completed.');
          }, (deltaSec + trackDuration) * 1000);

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
          
          const nowMaster = PlaybackScheduler.getMasterTime();
          const targetWithOffset = targetPlaybackTimeRef.current - hardwareLatencyOffset;
          const remaining = targetWithOffset - nowMaster;

          // 1. Silent Driver Pre-Priming (at 2000ms remaining)
          if (remaining <= 2000 && !prePrimedRef.current) {
            prePrimedRef.current = true;
            addLog('[Driver Warmup] Initiating silent pre-priming sequence...');
            try {
              nativeSoundRef.current.setVolume(0.0);
              nativeSoundRef.current.play(() => {});
              
              // Pause after 50ms to allow audio driver buffer initialization to complete
              setTimeout(() => {
                try {
                  nativeSoundRef.current.pause();
                  addLog('[Driver Warmup] Driver warmed up and paused successfully.');
                } catch (e) {
                  console.warn('Pre-priming pause failed:', e);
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
              const fireTime = PlaybackScheduler.getMasterTime();
              const variance = fireTime - targetWithOffset;
              setTriggerVariance(variance);
              addLog(`[Receiver Sync] TRIGGER FIRED! Execution Variance: ${variance > 0 ? '+' : ''}${variance.toFixed(3)} ms`);

              // 2. Post-Launch Playhead Snap Calibration (at 150ms post-launch)
              setTimeout(() => {
                if (!targetPlaybackTimeRef.current) return; // Clean exit if stopped
                
                nativeSoundRef.current.getCurrentTime((actualSecs) => {
                  const actualMs = actualSecs * 1000;
                  const deficit = 150 - actualMs;
                  if (deficit > 10) {
                    const snapPositionSecs = (150 + deficit) / 1000;
                    addLog(`[Driver Snap] Playhead deficit detected: ${deficit.toFixed(1)}ms. Snapping playhead to ${snapPositionSecs.toFixed(3)}s...`);
                    try {
                      nativeSoundRef.current.setCurrentTime(snapPositionSecs);
                    } catch (e) {
                      addLog(`[Driver Snap Error] Seek failed: ${e.message}`);
                    }
                  } else {
                    addLog(`[Driver Snap] Playhead alignment locked. Deficit: ${deficit.toFixed(1)}ms (within 10ms tolerance).`);
                  }
                });
              }, 150);

            } catch (err) {
              addLog(`[Receiver Sync Error] Native play trigger failed: ${err.message}`);
            }
          } else {
            // Sleep/Spin Hybrid Strategy:
            // Spin-lock at 0ms latency if less than 15ms remains, else sleep remaining / 2
            if (remaining < 15) {
              setTimeout(checkTriggerTime, 0);
            } else {
              setTimeout(checkTriggerTime, Math.floor(remaining / 2));
            }
          }
        };

        checkTriggerTime();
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
        
        {/* Title */}
        <View style={styles.header}>
          <Text style={styles.headerTitle}>P2P <Text style={styles.headerAccent}>SyncSandbox</Text></Text>
          <Text style={styles.headerSubtitle}>Proportional-Integral Audio Clock Tuning</Text>
        </View>

        {/* 1. Device role toggle */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>1. Device Role</Text>
          <View style={styles.roleContainer}>
            <TouchableOpacity 
              style={[styles.roleButton, role === 'host' ? styles.roleButtonActiveHost : null]}
              onPress={() => {
                if (connected) return;
                setRole('host');
              }}
              disabled={connected}
            >
              <Text style={role === 'host' ? styles.roleTextActive : styles.roleTextInactive}>
                Host Panel (Web)
              </Text>
            </TouchableOpacity>
            <TouchableOpacity 
              style={[styles.roleButton, role === 'receiver' ? styles.roleButtonActiveReceiver : null]}
              onPress={() => {
                if (connected) return;
                setRole('receiver');
              }}
              disabled={connected}
            >
              <Text style={role === 'receiver' ? styles.roleTextActive : styles.roleTextInactive}>
                Receiver Panel (Android)
              </Text>
            </TouchableOpacity>
          </View>
        </View>

        {/* 2. Connection Settings */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>2. Server IP Address</Text>
          <View style={styles.inputContainer}>
            <TextInput
              style={styles.urlInput}
              value={ipAddress}
              onChangeText={setIpAddress}
              placeholder="e.g. 192.168.1.44"
              placeholderTextColor="#556"
              editable={!connected}
            />
            <TouchableOpacity 
              style={[styles.connButton, connected ? styles.connButtonDisconnect : styles.connButtonConnect]}
              onPress={handleConnect}
            >
              <Text style={styles.connButtonText}>{connected ? 'Leave' : 'Join'}</Text>
            </TouchableOpacity>
          </View>
          <View style={styles.statusRow}>
            <View style={[styles.statusDot, connected ? styles.statusDotOnline : styles.statusDotOffline]} />
            <Text style={[styles.statusText, connected ? styles.statusTextOnline : styles.statusTextOffline]}>
              {connected ? 'CONNECTED TO PEER RELAY' : 'STANDALONE OFFLINE'}
            </Text>
          </View>
        </View>

        {/* 3. NTP Debug Panels */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>3. PTP Clock Sync & PI Loop Debugger</Text>
          <View style={styles.grid}>
            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>RTT</Text>
              <Text style={styles.gridValue}>{rtt.toFixed(2)} ms</Text>
              <Text style={styles.gridSub}>PTP frame roundtrip</Text>
            </View>

            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>Clock Offset</Text>
              <Text style={[styles.gridValue, { color: '#c77dff' }]}>
                {offset >= 0 ? `+${offset.toFixed(2)}` : offset.toFixed(2)} ms
              </Text>
              <Text style={styles.gridSub}>Receiver relative offset</Text>
            </View>

            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>Trigger Variance</Text>
              <Text style={[styles.gridValue, { color: '#00f5d4' }]}>
                {triggerVariance >= 0 ? `+${triggerVariance.toFixed(2)}` : triggerVariance.toFixed(2)} ms
              </Text>
              <Text style={styles.gridSub}>Target timeline accuracy</Text>
            </View>

            <View style={styles.gridItem}>
              <Text style={styles.gridLabel}>Playback Speed</Text>
              <Text style={styles.gridValue}>1.0000x</Text>
              <Text style={styles.gridSub}>Locked studio rate</Text>
            </View>
          </View>

          <View style={styles.bufferMetricsContainer}>
            {countdown !== null ? (
              <View style={styles.countdownContainer}>
                <Text style={styles.countdownLabel}>COUNTDOWN TO LAUNCH</Text>
                <Text style={styles.countdownText}>{countdown}s</Text>
              </View>
            ) : (
              <View style={styles.countdownContainer}>
                <Text style={styles.countdownLabel}>SYSTEM STATUS</Text>
                <Text style={styles.countdownText}>
                  {isPlaying ? 'PLAYING (1.0x Locked)' : 'READY / STANDBY'}
                </Text>
              </View>
            )}
          </View>

          {/* Speaker fine-tune adjustment offset control */}
          <View style={styles.latencyControlContainer}>
            <Text style={styles.latencyControlTitle}>Fine-Tune Speaker Offset</Text>
            <Text style={styles.latencyControlValue}>
              {hardwareLatencyOffset >= 0 ? `+${hardwareLatencyOffset}` : hardwareLatencyOffset} ms
            </Text>
            <View style={styles.latencyButtonRow}>
              <TouchableOpacity style={styles.latencyBtn} onPress={() => setHardwareLatencyOffset(prev => prev - 50)}>
                <Text style={styles.latencyBtnText}>-50ms</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.latencyBtn} onPress={() => setHardwareLatencyOffset(prev => prev - 10)}>
                <Text style={styles.latencyBtnText}>-10ms</Text>
              </TouchableOpacity>
              <TouchableOpacity style={[styles.latencyBtn, styles.latencyBtnReset]} onPress={() => setHardwareLatencyOffset(0)}>
                <Text style={styles.latencyBtnText}>Reset</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.latencyBtn} onPress={() => setHardwareLatencyOffset(prev => prev + 10)}>
                <Text style={styles.latencyBtnText}>+10ms</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.latencyBtn} onPress={() => setHardwareLatencyOffset(prev => prev + 50)}>
                <Text style={styles.latencyBtnText}>+50ms</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>

        {/* 4. Controls */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>4. Party Controls</Text>
          
          {role === 'host' ? (
            <View style={styles.controlsSection}>
              <TouchableOpacity style={styles.filePickerButton} onPress={pickAndProcessAudio}>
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
                    (isPlaying || !fileName || (connected && !receiverReady)) && styles.btnDisabled
                  ]}
                  onPress={startParty}
                  disabled={isPlaying || !fileName || (connected && !receiverReady)}
                >
                  <Text style={styles.playbackBtnText}>
                    {connected && !receiverReady && fileName ? '⏳ Buffering...' : '▶️ Start Party'}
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

        {/* 5. Live Diagnostics Log Console */}
        <View style={styles.card}>
          <Text style={styles.cardTitle}>5. Live Debug Logs</Text>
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
});
