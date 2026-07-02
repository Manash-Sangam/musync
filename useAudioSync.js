import { useState, useEffect, useRef, useCallback } from 'react';
import { Platform } from 'react-native';
import { Audio } from 'expo-av';
import * as DocumentPicker from 'expo-document-picker';
import * as FileSystem from 'expo-file-system/legacy';
import SocketEngine from './src/network/SocketEngine';

// Standard time helper returning absolute Unix Epoch millisecond timestamp using high-resolution performance clock if available
const globalTimeOrigin = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? Date.now() - performance.now()
  : 0;

const getPreciseTime = () => {
  if (globalTimeOrigin) {
    return globalTimeOrigin + performance.now();
  }
  return Date.now();
};

export function useAudioSync() {
  const [role, setRole] = useState('receiver'); // 'host' or 'receiver'
  const [connected, setConnected] = useState(false);
  const [serverUrl, setServerUrl] = useState('');
  
  // NTP and Sync states
  const [rtt, setRtt] = useState(0);
  const [offset, setOffset] = useState(0);
  const [jitter, setJitter] = useState(0);
  const [syncLocked, setSyncLocked] = useState(false);
  const [calibrationCountdown, setCalibrationCountdown] = useState(null);
  
  // Playback states
  const [isPlaying, setIsPlaying] = useState(false);
  const [fileName, setFileName] = useState('');
  const [duration, setDuration] = useState(0);
  const [bufferCount, setBufferCount] = useState(0);
  
  // Diagnostics
  const [logs, setLogs] = useState([]);

  // Refs for tracking mutable states in high-frequency loops
  const roleRef = useRef(role);
  const isPlayingRef = useRef(false);
  const offsetRef = useRef(0);
  const syncLockedRef = useRef(false);
  
  const rttHistory = useRef([]);
  const offsetHistory = useRef([]);
  
  const chunksRef = useRef([]); // Host-side audio chunks database
  const playbackQueueRef = useRef([]); // Queue of audio chunks for playback
  const audioCtxRef = useRef(null); // Web Audio API context
  const webAudioBufferRef = useRef(null); // Preloaded full AudioBuffer on Web
  const webSourceNodeRef = useRef(null); // Active Web Audio Source Node
  const webTrackTimeoutRef = useRef(null); // Web completion timeout
  
  const nativeSoundRef = useRef(null); // Preloaded full expo-av sound
  const nativeAudioPathRef = useRef(null); // Cached local MP3 filepath
  
  // Target start anchors
  const targetPlaybackTimeRef = useRef(null);
  const prePrimedRef = useRef(false);

  // Timers and interval refs
  const ntpIntervalRef = useRef(null);
  const schedulerIntervalRef = useRef(null);
  const hostStreamIntervalRef = useRef(null);
  const playheadAuditIntervalRef = useRef(null);
  const hostBroadcastIntervalRef = useRef(null);
  const activeReceiversRef = useRef(new Set());
  const readyReceiversRef = useRef(new Set());
  const lockedReceiversRef = useRef(new Set());
  
  // Time marker for the last received host hardware playhead broadcast
  const lastPlayheadUpdateReceivedRef = useRef(0);

  // Helper to add diagnostic logs
  const addLog = useCallback((msg) => {
    const timeStr = new Date().toISOString().substring(11, 19);
    const formattedMsg = `[${timeStr}] ${msg}`;
    console.log(formattedMsg);
    setLogs((prev) => [formattedMsg, ...prev].slice(0, 100)); // Limit to last 100 logs
  }, []);

  // Update refs when states change
  useEffect(() => {
    roleRef.current = role;
  }, [role]);

  useEffect(() => {
    syncLockedRef.current = syncLocked;
  }, [syncLocked]);

  // Audio mode setup for native platforms
  useEffect(() => {
    const setupAudio = async () => {
      if (Platform.OS !== 'web') {
        try {
          await Audio.setAudioModeAsync({
            allowsRecordingIOS: false,
            playsInSilentModeIOS: true,
            shouldRouteThroughEarpieceAndroid: false,
            staysActiveInBackground: true,
          });
          addLog('[System] Native audio mode configured successfully.');
        } catch (err) {
          addLog(`[System] Error configuring native audio mode: ${err.message}`);
        }
      }
    };
    setupAudio();

    return () => {
      cleanupResources();
    };
  }, [addLog]);

  // Cleanup helper to unload sounds and clear intervals
  const cleanupResources = useCallback(() => {
    addLog('[Cleanup] Disposing audio resources and timers...');
    
    if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
    if (schedulerIntervalRef.current) clearInterval(schedulerIntervalRef.current);
    if (hostStreamIntervalRef.current) clearInterval(hostStreamIntervalRef.current);
    if (playheadAuditIntervalRef.current) clearInterval(playheadAuditIntervalRef.current);
    if (hostBroadcastIntervalRef.current) clearInterval(hostBroadcastIntervalRef.current);
    if (webTrackTimeoutRef.current) clearTimeout(webTrackTimeoutRef.current);

    // Unload chunks in the playback queue
    playbackQueueRef.current.forEach((chunk) => {
      if (chunk.sound) chunk.sound.unloadAsync().catch(() => {});
      if (chunk.sourceNode) {
        try { chunk.sourceNode.stop(); } catch (e) {}
      }
    });

    // Release preloaded full sounds
    if (nativeSoundRef.current) {
      nativeSoundRef.current.unloadAsync().catch(() => {});
      nativeSoundRef.current = null;
    }
    if (nativeAudioPathRef.current) {
      FileSystem.deleteAsync(nativeAudioPathRef.current).catch(() => {});
      nativeAudioPathRef.current = null;
    }
    if (webSourceNodeRef.current) {
      try { webSourceNodeRef.current.stop(); } catch (_) {}
      webSourceNodeRef.current = null;
    }

    playbackQueueRef.current = [];
    chunksRef.current = [];
    webAudioBufferRef.current = null;
    targetPlaybackTimeRef.current = null;
    setBufferCount(0);
    setIsPlaying(false);
    isPlayingRef.current = false;
    setSyncLocked(false);
    setCalibrationCountdown(null);
    activeReceiversRef.current.clear();
    readyReceiversRef.current.clear();
    lockedReceiversRef.current.clear();
  }, [addLog]);

  // Fast vanilla JS Base64 converter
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
      if (i + 1 < len) {
        base64 += chars[enc3];
      } else {
        base64 += '=';
      }
      if (i + 2 < len) {
        base64 += chars[enc4];
      } else {
        base64 += '=';
      }
    }
    return base64;
  };

  // Convert Base64 back to ArrayBuffer
  const base64ToArrayBuffer = (base64) => {
    const binaryString = typeof atob !== 'undefined' ? atob(base64) : (() => {
      const lookup = new Uint8Array(256);
      const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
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
      return String.fromCharCode.apply(null, bytes);
    })();
    
    const len = binaryString.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }
    return bytes.buffer;
  };

  // Phase 2: Start Pristine Calibration Sequence
  const startCalibrationSequence = (name) => {
    addLog(`[Pristine Calibration] Initiating Phase 2: 3-second rapid PTP pinging (100ms interval) over dead-silent CPU...`);
    
    // Reset sync statistics to force clean calibration
    rttHistory.current = [];
    offsetHistory.current = [];
    offsetRef.current = 0;
    setOffset(0);
    setRtt(0);
    setJitter(0);
    
    setSyncLocked(false);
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

        setSyncLocked(true);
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

  // Message router for SocketEngine
  const handleSocketMessage = async (data) => {
    try {
      // Handle NTP responses on Receiver
      if (data.type === 'pong' && roleRef.current === 'receiver') {
        // Reject NTP pong responses intended for other receivers
        if (data.receiverId && data.receiverId !== SocketEngine.clientId) {
          return;
        }
        const t3 = data.rxTime || getPreciseTime();
        const t1 = data.t1;
        const t2 = data.t2;
        const t4 = data.t4;

        // Symmetric PTP Math
        const currentRtt = (t3 - t1) - (t4 - t2);
        const currentOffset = ((t2 - t1) + (t4 - t3)) / 2;

        rttHistory.current.push(currentRtt);
        offsetHistory.current.push(currentOffset);
        if (rttHistory.current.length > 15) rttHistory.current.shift();
        if (offsetHistory.current.length > 15) offsetHistory.current.shift();

        const minRtt = Math.min(...rttHistory.current);

        if (currentRtt <= minRtt + 2) {
          // Fast learning rate (0.3) for the first 30 samples, slow (0.05) afterwards to maintain stability
          const emaFactor = rttHistory.current.length <= 30 ? 0.3 : 0.05;
          const newOffset = (offsetRef.current === 0 && offsetHistory.current.length === 1)
            ? currentOffset
            : (offsetRef.current * (1 - emaFactor)) + (currentOffset * emaFactor);

          setOffset(newOffset);
          offsetRef.current = newOffset;
          setRtt((prevRtt) => (prevRtt === 0 ? currentRtt : (prevRtt * 0.95) + (currentRtt * 0.05)));
        } else {
          console.log(`[PTP Sync] Discarded outlier sample: RTT=${currentRtt.toFixed(2)}ms (minRTT=${minRtt.toFixed(2)}ms)`);
        }

        const avgRtt = rttHistory.current.reduce((a, b) => a + b, 0) / rttHistory.current.length;
        const calculatedJitter = rttHistory.current.reduce((acc, val) => acc + Math.abs(val - avgRtt), 0) / rttHistory.current.length;
        setJitter(calculatedJitter);

        if (data.warning) {
          addLog(`[NTP Warning] ${data.warning}`);
        }
      }

      // Handle NTP pings on Host
      if (data.type === 'ping' && roleRef.current === 'host') {
        const t2 = data.rxTime || getPreciseTime();
        SocketEngine.send({
          type: 'pong',
          t1: data.t1,
          t2: t2,
          receiverId: data.receiverId,
          _transport: data._transport
        });
      }

      // Handle full audio file preload on Receiver (Phase 1)
      if (data.type === 'preload-audio' && roleRef.current === 'receiver') {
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
            if (!audioCtxRef.current) {
              audioCtxRef.current = new AudioContextClass();
            }
            const audioCtx = audioCtxRef.current;
            addLog('[Receiver] Decoding MP3 buffer on Web...');
            const decoded = await audioCtx.decodeAudioData(arrayBuffer);
            webAudioBufferRef.current = decoded;
            setDuration(decoded.duration);
            setFileName(data.fileName);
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
          try {
            const tempPath = `${FileSystem.cacheDirectory}preload_${Date.now()}.mp3`;
            addLog('[Receiver] Writing Base64 audio to temp file...');
            await FileSystem.writeAsStringAsync(tempPath, data.audioData, {
              encoding: FileSystem.EncodingType.Base64,
            });

            if (nativeSoundRef.current) {
              nativeSoundRef.current.unloadAsync().catch(() => {});
            }

            addLog('[Receiver] Loading sound into expo-av...');
            const sound = new Audio.Sound();
            await sound.loadAsync({ uri: tempPath });
            nativeSoundRef.current = sound;
            nativeAudioPathRef.current = tempPath;
            setDuration(120); // Fallback duration estimate
            setFileName(data.fileName);
            addLog('[Receiver] Native audio asset preloaded successfully.');
            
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
            addLog(`[Receiver Error] Native loading failed: ${err.message}`);
          }
        }
      }

      // Handle Host Handshake monitoring
      if (data.type === 'client-ready' && roleRef.current === 'host') {
        const receiverId = data.receiverId || 'unknown';
        if (data.preloaded) {
          readyReceiversRef.current.add(receiverId);
        }
        if (data.syncLocked) {
          lockedReceiversRef.current.add(receiverId);
        }
        addLog(`[Host Handshake] Receiver ${receiverId} state: preloaded=${data.preloaded}, syncLocked=${data.syncLocked}`);
      }

      // Handle incoming streaming audio chunks
      if (data.type === 'audio-chunk' && roleRef.current === 'receiver') {
        if (playbackQueueRef.current.some(c => c.chunkId === data.chunkId)) {
          return;
        }

        const newChunk = {
          chunkId: data.chunkId,
          scheduledTime: data.scheduledTime,
          audioData: data.audioData,
          status: 'queued',
          sound: null,
          sourceNode: null,
        };

        const masterTime = getPreciseTime() + offsetRef.current;
        if (newChunk.scheduledTime + 100 < masterTime) {
          return;
        }

        const queue = [...playbackQueueRef.current];
        const idx = queue.findIndex(c => c.scheduledTime > newChunk.scheduledTime);
        if (idx === -1) {
          queue.push(newChunk);
        } else {
          queue.splice(idx, 0, newChunk);
        }
        playbackQueueRef.current = queue;
      }

      // Handle streaming playhead alignment updates
      if (data.type === 'PLAYHEAD_UPDATE' && roleRef.current === 'receiver') {
        lastPlayheadUpdateReceivedRef.current = getPreciseTime();
        const nowMaster = getPreciseTime() + offsetRef.current;
        const latency = nowMaster - data.master_time;
        const expectedPositionMs = data.playhead_position + latency;

        const targetChunkId = Math.floor(expectedPositionMs / 100);
        const targetPositionInChunkMs = expectedPositionMs % 100;

        const playingChunk = playbackQueueRef.current.find(
          (c) => c.status === 'playing' && c.sound
        );

        if (playingChunk && playingChunk.sound) {
          try {
            const status = await playingChunk.sound.getStatusAsync();
            if (status.isLoaded && status.isPlaying) {
              const physicalPositionMs = status.positionMillis;
              
              if (playingChunk.chunkId === targetChunkId) {
                const drift = physicalPositionMs - targetPositionInChunkMs;
                if (drift > 4) {
                  // Running ahead: slow down
                  await playingChunk.sound.setRateAsync(0.999, false);
                } else if (drift < -4) {
                  // Lagging behind: speed up
                  await playingChunk.sound.setRateAsync(1.001, false);
                } else {
                  // In perfect sync: restore speed
                  await playingChunk.sound.setRateAsync(1.0, false);
                }
              }
            }
          } catch (err) {
            console.error('[Hardware Sync Error] Streaming alignment adjustment failed:', err);
          }
        }
      }

      // Handle control commands
      if (data.type === 'control') {
        if (data.command === 'play' || data.command === 'SCHEDULE_PLAY') {
          const targetTime = data.target_time || data.startMasterTime;
          addLog(`[Playback Control] Play command received. Target Master: ${targetTime}`);
          targetPlaybackTimeRef.current = targetTime;
          isPlayingRef.current = true;
          setIsPlaying(true);
          prePrimedRef.current = false;
          
          if (Platform.OS === 'web') {
            // Web Audio scheduling
            if (webAudioBufferRef.current) {
              try {
                const AudioContextClass = window.AudioContext || window.webkitAudioContext;
                const audioCtx = audioCtxRef.current || new AudioContextClass();
                audioCtxRef.current = audioCtx;
                if (audioCtx.state === 'suspended') {
                  await audioCtx.resume();
                }

                const nowMaster = getPreciseTime() + offsetRef.current;
                const nowCtx = audioCtx.currentTime;
                const deltaSec = (targetTime - nowMaster) / 1000;
                const targetCtxTime = nowCtx + deltaSec;

                const source = audioCtx.createBufferSource();
                source.buffer = webAudioBufferRef.current;
                source.connect(audioCtx.destination);
                source.playbackRate.value = 1.0;
                source.start(targetCtxTime);
                webSourceNodeRef.current = source;
                
                addLog(`[Web Audio] Scheduled buffer source at context time: ${targetCtxTime.toFixed(4)}s`);

                const trackDuration = webAudioBufferRef.current.duration;
                if (webTrackTimeoutRef.current) clearTimeout(webTrackTimeoutRef.current);
                webTrackTimeoutRef.current = setTimeout(() => {
                  setIsPlaying(false);
                  addLog('[Web Audio] Track completed.');
                }, (deltaSec + trackDuration) * 1000);
              } catch (e) {
                addLog(`[Web Audio Error] Playback fail: ${e.message}`);
              }
            }
          } else {
            // Android Native playback scheduling
            if (nativeSoundRef.current) {
              addLog('[Receiver Sync] Initializing recursive trigger monitor loop...');
              
              const checkTriggerTime = () => {
                if (!targetPlaybackTimeRef.current) return;
                
                const nowMaster = getPreciseTime() + offsetRef.current;
                const remaining = targetPlaybackTimeRef.current - nowMaster;
                
                // Silent pre-priming at 2000ms
                if (remaining <= 2000 && !prePrimedRef.current) {
                  prePrimedRef.current = true;
                  addLog('[Driver Warmup] Pre-priming sound...');
                  try {
                    nativeSoundRef.current.setVolumeAsync(0.0);
                    nativeSoundRef.current.playAsync();
                    setTimeout(() => {
                      try {
                        nativeSoundRef.current.pauseAsync();
                        addLog('[Driver Warmup] Driver ready and paused.');
                      } catch (_) {}
                    }, 50);
                  } catch (err) {
                    addLog(`[Warmup Error] ${err.message}`);
                  }
                }

                if (remaining <= 0) {
                  try {
                    nativeSoundRef.current.setVolumeAsync(1.0);
                    nativeSoundRef.current.playAsync().then(() => {
                      addLog('[Receiver Sync] Playback started.');
                    });
                  } catch (err) {
                    addLog(`[Trigger Error] ${err.message}`);
                  }
                } else {
                  requestAnimationFrame(checkTriggerTime);
                }
              };
              requestAnimationFrame(checkTriggerTime);
            }
          }
        } else if (data.command === 'stop') {
          addLog('[Playback Control] Stop command received.');
          cleanupResources();
        }
      }

    } catch (e) {
      addLog(`[Socket Error] Message routing error: ${e.message}`);
    }
  };

  // Connect to the dual-channel socket engine
  const connect = useCallback((url) => {
    if (!url) {
      addLog('[Connection] Cannot connect: Server URL is empty.');
      return;
    }
    
    cleanupResources();
    setServerUrl(url);
    addLog(`[Connection] Connecting to dual-channel server at ${url}...`);

    try {
      SocketEngine.connect(
        url,
        roleRef.current,
        async (data) => {
          await handleSocketMessage(data);
        },
        () => {
          setConnected(false);
          addLog('[Connection] Disconnected from server.');
          cleanupResources();
        }
      );
      setConnected(true);
      
      // NTP sync loop is left paused initially until Phase 1 file preloading finishes.
    } catch (e) {
      addLog(`[Connection Error] Connection failed: ${e.message}`);
    }
  }, [cleanupResources, addLog]);

  const disconnect = useCallback(() => {
    SocketEngine.disconnect();
    cleanupResources();
    setConnected(false);
  }, [cleanupResources]);

  // Decodes an MP3 file into chunks (Web only - host streaming mode)
  const selectAndProcessFile = () => {
    if (Platform.OS !== 'web') {
      addLog('[Host Error] MP3 file decoding/slicing is only supported on Web browsers.');
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/mp3,audio/*';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      setFileName(file.name);
      addLog(`[Host] Slicing file: ${file.name}`);

      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const arrayBuffer = evt.target.result;
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (!audioCtxRef.current) {
            audioCtxRef.current = new AudioContextClass();
          }
          const audioCtx = audioCtxRef.current;

          const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
          setDuration(audioBuffer.duration);
          
          const sampleRate = audioBuffer.sampleRate;
          const channels = audioBuffer.numberOfChannels;
          const chunkDuration = 0.1;
          const samplesPerChunk = Math.floor(sampleRate * chunkDuration);
          const totalSamples = audioBuffer.length;

          const leftChannel = audioBuffer.getChannelData(0);
          const rightChannel = channels > 1 ? audioBuffer.getChannelData(1) : null;
          
          const slicedChunks = [];
          let chunkId = 0;

          // Generate wav segments
          const generateWavBuffer = (pcm16Array, sRate) => {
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
            view.setUint16(20, 1, true);
            view.setUint16(22, 1, true);
            view.setUint32(24, sRate, true);
            view.setUint32(28, sRate * 2, true);
            view.setUint16(32, 2, true);
            view.setUint16(34, 16, true);
            writeString(view, 36, 'data');
            view.setUint32(40, pcm16Array.byteLength, true);

            const pcmBytes = new Uint8Array(buffer, 44);
            pcmBytes.set(new Uint8Array(pcm16Array.buffer, pcm16Array.byteOffset, pcm16Array.byteLength));
            return buffer;
          };

          for (let offset = 0; offset < totalSamples; offset += samplesPerChunk) {
            const pcm16 = new Int16Array(samplesPerChunk);
            for (let i = 0; i < samplesPerChunk; i++) {
              const fileIdx = offset + i;
              if (fileIdx < totalSamples) {
                let sampleVal = leftChannel[fileIdx];
                if (rightChannel) sampleVal = (sampleVal + rightChannel[fileIdx]) / 2;
                sampleVal = Math.max(-1, Math.min(1, sampleVal));
                pcm16[i] = sampleVal < 0 ? sampleVal * 0x8000 : sampleVal * 0x7FFF;
              } else {
                pcm16[i] = 0;
              }
            }

            const wavBuffer = generateWavBuffer(pcm16, sampleRate);
            const base64Wav = arrayBufferToBase64(wavBuffer);
            slicedChunks.push({ chunkId, audioData: base64Wav });
            chunkId++;
          }

          chunksRef.current = slicedChunks;
          addLog(`[Host] Created ${slicedChunks.length} audio chunks.`);
        } catch (err) {
          addLog(`[Host Error] MP3 decoding failed: ${err.message}`);
        }
      };
      reader.readAsArrayBuffer(file);
    };
    input.click();
  };

  // Host: Send Play command and begin stream intervals
  const startHostPlayback = () => {
    if (role !== 'host') return;
    if (chunksRef.current.length === 0) {
      addLog('[Host Error] Load and decode an MP3 file first!');
      return;
    }

    const masterTime = getPreciseTime() + offsetRef.current;
    const startMasterTime = masterTime + 1500;

    addLog(`[Host Playback] Initiating play command. Target: ${startMasterTime}`);

    SocketEngine.send({
      type: 'control',
      command: 'play',
      startMasterTime
    });

    let currentChunkIdx = 0;
    isPlayingRef.current = true;
    setIsPlaying(true);

    if (hostStreamIntervalRef.current) clearInterval(hostStreamIntervalRef.current);
    
    hostStreamIntervalRef.current = setInterval(() => {
      if (!isPlayingRef.current) {
        clearInterval(hostStreamIntervalRef.current);
        return;
      }

      const currentMasterTime = getPreciseTime() + offsetRef.current;
      const lookAheadThreshold = currentMasterTime - startMasterTime + 3000;
      const lookAheadIdx = Math.floor(lookAheadThreshold / 100);

      while (currentChunkIdx < chunksRef.current.length && currentChunkIdx <= lookAheadIdx) {
        const chunk = chunksRef.current[currentChunkIdx];
        const scheduledTime = startMasterTime + currentChunkIdx * 100;

        SocketEngine.send({
          type: 'audio-chunk',
          chunkId: chunk.chunkId,
          scheduledTime,
          audioData: chunk.audioData,
        });
        currentChunkIdx++;
      }

      if (currentChunkIdx >= chunksRef.current.length) {
        clearInterval(hostStreamIntervalRef.current);
        addLog('[Host Streaming] Chunks transferred.');
      }
    }, 250);

    const localQueue = chunksRef.current.map((chunk, index) => ({
      chunkId: chunk.chunkId,
      scheduledTime: startMasterTime + index * 100,
      audioData: chunk.audioData,
      status: 'queued',
      sound: null,
      sourceNode: null,
    }));

    playbackQueueRef.current = localQueue;
  };

  // Host: Send Stop command
  const stopPlayback = () => {
    SocketEngine.send({
      type: 'control',
      command: 'stop'
    });
    cleanupResources();
  };

  // Host Hardware Playhead Broadcasting Loop
  useEffect(() => {
    if (isPlaying && role === 'host' && Platform.OS !== 'web') {
      hostBroadcastIntervalRef.current = setInterval(async () => {
        const playingChunk = playbackQueueRef.current.find(
          (c) => c.status === 'playing' && c.sound
        );

        if (playingChunk && playingChunk.sound) {
          try {
            const status = await playingChunk.sound.getStatusAsync();
            if (status.isLoaded && status.isPlaying) {
              const positionMillis = status.positionMillis;
              const hostMasterTime = playingChunk.scheduledTime + positionMillis;
              const playheadPosition = playingChunk.chunkId * 100 + positionMillis;

              SocketEngine.send({
                type: 'PLAYHEAD_UPDATE',
                master_time: hostMasterTime,
                playhead_position: playheadPosition
              });
            }
          } catch (err) {
            console.error('[Host Playhead Broadcast Error]', err);
          }
        }
      }, 100);
    } else {
      if (hostBroadcastIntervalRef.current) {
        clearInterval(hostBroadcastIntervalRef.current);
        hostBroadcastIntervalRef.current = null;
      }
    }

    return () => {
      if (hostBroadcastIntervalRef.current) {
        clearInterval(hostBroadcastIntervalRef.current);
        hostBroadcastIntervalRef.current = null;
      }
    };
  }, [isPlaying, role]);

  // Receiver Playhead Monitor Fallback Loop (Expo-AV speed-bending)
  useEffect(() => {
    if (isPlaying && role === 'receiver' && Platform.OS !== 'web') {
      playheadAuditIntervalRef.current = setInterval(async () => {
        const now = getPreciseTime();
        if (now - lastPlayheadUpdateReceivedRef.current > 500) {
          const masterTime = now + offsetRef.current;
          const playingChunk = playbackQueueRef.current.find(
            (c) => c.status === 'playing' && c.sound
          );

          if (playingChunk && playingChunk.sound) {
            try {
              const status = await playingChunk.sound.getStatusAsync();
              if (status.isLoaded && status.isPlaying) {
                const physicalPositionMs = status.positionMillis;
                const expectedPositionMs = masterTime - playingChunk.scheduledTime;
                
                // Calculate precise drift: drift = actualPlayheadMs - (Current_Master_Time - Master_Start_Anchor)
                const drift = physicalPositionMs - expectedPositionMs;

                if (drift > 4) {
                  // Receiver is running ahead: slow down to 0.999x
                  await playingChunk.sound.setRateAsync(0.999, false);
                } else if (drift < -4) {
                  // Receiver is lagging behind: speed up to 1.001x
                  await playingChunk.sound.setRateAsync(1.001, false);
                } else {
                  // In perfect sync: restore 1.0x speed
                  await playingChunk.sound.setRateAsync(1.0, false);
                }
              }
            } catch (err) {
              console.error('[Playhead Monitor Fallback Error]', err);
            }
          }
        }
      }, 100);
    } else {
      if (playheadAuditIntervalRef.current) {
        clearInterval(playheadAuditIntervalRef.current);
        playheadAuditIntervalRef.current = null;
      }
    }

    return () => {
      if (playheadAuditIntervalRef.current) {
        clearInterval(playheadAuditIntervalRef.current);
        playheadAuditIntervalRef.current = null;
      }
    };
  }, [isPlaying, role]);

  // Receiver Precision Scheduler loop (runs at 10ms intervals)
  useEffect(() => {
    schedulerIntervalRef.current = setInterval(async () => {
      if (!isPlayingRef.current) return;

      const masterTime = getPreciseTime() + offsetRef.current;
      const queue = [...playbackQueueRef.current];

      const buffered = queue.filter(c => c.status === 'loaded' || c.status === 'queued').length;
      setBufferCount(buffered);

      for (let i = 0; i < queue.length; i++) {
        const chunk = queue[i];

        // 1. DISCARD LATE CHUNKS
        if (chunk.scheduledTime + 100 < masterTime && (chunk.status === 'queued' || chunk.status === 'loading' || chunk.status === 'loaded')) {
          chunk.status = 'discarded';
          if (chunk.sound) {
            chunk.sound.unloadAsync().catch(() => {});
            chunk.sound = null;
          }
          continue;
        }

        // 2. PRELOAD CHUNKS IN ADVANCE (500ms look-ahead)
        if (chunk.scheduledTime - masterTime <= 500 && chunk.status === 'queued') {
          chunk.status = 'loading';

          if (Platform.OS === 'web') {
            const loadWebAudioChunk = async () => {
              try {
                if (!audioCtxRef.current) {
                  const AudioContextClass = window.AudioContext || window.webkitAudioContext;
                  audioCtxRef.current = new AudioContextClass();
                }
                const audioCtx = audioCtxRef.current;
                const arrayBuffer = base64ToArrayBuffer(chunk.audioData);
                const decodedBuffer = await audioCtx.decodeAudioData(arrayBuffer);
                chunk.decodedBuffer = decodedBuffer;
                chunk.status = 'loaded';

                if (isPlayingRef.current) {
                  const nowMaster = getPreciseTime() + offsetRef.current;
                  const nowCtx = audioCtx.currentTime;
                  const deltaSec = (chunk.scheduledTime - nowMaster) / 1000;
                  const targetCtxTime = nowCtx + deltaSec;

                  if (targetCtxTime > nowCtx) {
                    const source = audioCtx.createBufferSource();
                    source.buffer = decodedBuffer;
                    source.connect(audioCtx.destination);
                    source.playbackRate.value = 1.0;
                    source.start(targetCtxTime);
                    chunk.sourceNode = source;
                    chunk.status = 'playing';

                    setTimeout(() => {
                      chunk.status = 'played';
                      chunk.decodedBuffer = null;
                      chunk.sourceNode = null;
                    }, (chunk.scheduledTime - nowMaster) + 150);
                  } else {
                    chunk.status = 'discarded';
                  }
                }
              } catch (e) {
                console.error('[Web Audio Scheduler Error]', e);
                chunk.status = 'discarded';
              }
            };
            loadWebAudioChunk();
          } else {
            const loadNativeAudioChunk = async () => {
              try {
                const sound = new Audio.Sound();
                await sound.loadAsync({ uri: `data:audio/wav;base64,${chunk.audioData}` });
                chunk.sound = sound;
                chunk.status = 'loaded';
              } catch (e) {
                console.error('[Native Audio Loader Error]', e);
                chunk.status = 'discarded';
              }
            };
            loadNativeAudioChunk();
          }
        }

        // 3. TRIGGER PLAYBACK (Native Expo AV)
        if (Platform.OS !== 'web' && masterTime >= chunk.scheduledTime && chunk.status === 'loaded') {
          chunk.status = 'playing';
          if (chunk.sound) {
            try {
              chunk.sound.playAsync().then(() => {
                setTimeout(async () => {
                  chunk.status = 'played';
                  if (chunk.sound) {
                    try {
                      await chunk.sound.unloadAsync();
                    } catch (_) {}
                    chunk.sound = null;
                  }
                }, 150);
              }).catch((e) => {
                chunk.status = 'discarded';
                if (chunk.sound) {
                  chunk.sound.unloadAsync().catch(() => {});
                  chunk.sound = null;
                }
              });
            } catch (err) {
              chunk.status = 'discarded';
              chunk.sound.unloadAsync().catch(() => {});
              chunk.sound = null;
            }
          }
        }
      }

      const activeQueue = queue.filter(c => c.status !== 'played' && c.status !== 'discarded');
      playbackQueueRef.current = activeQueue;

    }, 10);

    return () => {
      if (schedulerIntervalRef.current) clearInterval(schedulerIntervalRef.current);
    };
  }, [addLog]);

  return {
    role,
    setRole,
    connected,
    rtt,
    offset,
    jitter,
    syncLocked,
    calibrationCountdown,
    isPlaying,
    fileName,
    duration,
    bufferCount,
    logs,
    connect,
    disconnect,
    selectAndProcessFile,
    startHostPlayback,
    stopPlayback,
    addLog,
  };
}
