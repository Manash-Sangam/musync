import { useState, useEffect, useRef, useCallback } from 'react';
import { Platform } from 'react-native';
import { Audio } from 'expo-av';

// Precise time helper anchoring performance.now() to Date.now() for millisecond resolution with sub-millisecond precision
const getPreciseTime = () => {
  if (typeof performance !== 'undefined' && performance.now) {
    return Date.now() + (performance.now() % 1);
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
  
  // Playback states
  const [isPlaying, setIsPlaying] = useState(false);
  const [fileName, setFileName] = useState('');
  const [duration, setDuration] = useState(0);
  const [bufferCount, setBufferCount] = useState(0);
  
  // Diagnostics
  const [logs, setLogs] = useState([]);

  // Refs for tracking mutable states in high-frequency loops
  const wsRef = useRef(null);
  const roleRef = useRef(role);
  const isPlayingRef = useRef(false);
  const offsetRef = useRef(0);
  
  const rttHistory = useRef([]);
  const offsetHistory = useRef([]);
  
  const chunksRef = useRef([]); // Host-side audio chunks database
  const playbackQueueRef = useRef([]); // Queue of audio chunks for playback
  const audioCtxRef = useRef(null); // Web Audio API context for Web builds
  
  // Timers and interval refs
  const ntpIntervalRef = useRef(null);
  const schedulerIntervalRef = useRef(null);
  const hostStreamIntervalRef = useRef(null);

  // Helper to add diagnostic logs
  const addLog = useCallback((msg) => {
    const timeStr = new Date().toISOString().substring(11, 19);
    const formattedMsg = `[${timeStr}] ${msg}`;
    console.log(formattedMsg);
    setLogs((prev) => [formattedMsg, ...prev].slice(0, 100)); // Limit to last 100 logs
  }, []);

  // Update role ref when state changes
  useEffect(() => {
    roleRef.current = role;
  }, [role]);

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
      } else {
        addLog('[System] Running on Web. AudioContext will initialize on file selection/playback.');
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

    // Unload all loaded sounds in the playback queue (Native)
    playbackQueueRef.current.forEach((chunk) => {
      if (chunk.sound) {
        chunk.sound.unloadAsync().catch(() => {});
      }
      if (chunk.sourceNode) {
        try { chunk.sourceNode.stop(); } catch (e) {}
      }
    });

    playbackQueueRef.current = [];
    chunksRef.current = [];
    setBufferCount(0);
    setIsPlaying(false);
    isPlayingRef.current = false;
  }, [addLog]);

  // Generate standard 44-byte WAV header for 16-bit PCM mono data
  const generateWavBuffer = (pcm16Array, sampleRate) => {
    const buffer = new ArrayBuffer(44 + pcm16Array.byteLength);
    const view = new DataView(buffer);

    const writeString = (view, offset, string) => {
      for (let i = 0; i < string.length; i++) {
        view.setUint8(offset + i, string.charCodeAt(i));
      }
    };

    /* RIFF identifier */
    writeString(view, 0, 'RIFF');
    /* file length (36 + data size) */
    view.setUint32(4, 36 + pcm16Array.byteLength, true);
    /* RIFF type */
    writeString(view, 8, 'WAVE');
    /* format chunk identifier */
    writeString(view, 12, 'fmt ');
    /* format chunk length */
    view.setUint32(16, 16, true);
    /* sample format (1 = raw linear PCM) */
    view.setUint16(20, 1, true);
    /* channel count (1 = mono) */
    view.setUint16(22, 1, true);
    /* sample rate */
    view.setUint32(24, sampleRate, true);
    /* byte rate (sampleRate * blockAlign) */
    view.setUint32(28, sampleRate * 2, true);
    /* block align (channels * bytes per sample) */
    view.setUint16(32, 2, true);
    /* bits per sample */
    view.setUint16(34, 16, true);
    /* data chunk identifier */
    writeString(view, 36, 'data');
    /* data chunk length */
    view.setUint32(40, pcm16Array.byteLength, true);

    // Copy PCM16 payload
    const pcmBytes = new Uint8Array(buffer, 44);
    pcmBytes.set(new Uint8Array(pcm16Array.buffer, pcm16Array.byteOffset, pcm16Array.byteLength));

    return buffer;
  };

  // Fast vanilla JS Base64 converter compatible with Hermes and Web engines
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

  // Convert Base64 back to ArrayBuffer for Web Audio API consumption
  const base64ToArrayBuffer = (base64) => {
    // Check if running on browser with atob support
    const binaryString = typeof atob !== 'undefined' ? atob(base64) : (() => {
      // Fallback decode for Base64 (rare on modern React Native engines)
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

  // Decodes an MP3 file into chunks (Web only)
  const selectAndProcessFile = () => {
    if (Platform.OS !== 'web') {
      addLog('[Host Error] MP3 file decoding/slicing is only supported on Web browsers (Host role).');
      return;
    }

    const input = document.createElement('input');
    input.type = 'file';
    input.accept = 'audio/mp3,audio/*';
    input.onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;

      setFileName(file.name);
      addLog(`[Host] Loading local MP3 file: ${file.name} (${(file.size / 1024 / 1024).toFixed(2)} MB)`);

      const reader = new FileReader();
      reader.onload = async (evt) => {
        try {
          const arrayBuffer = evt.target.result;
          
          // Initialise Web Audio API
          const AudioContextClass = window.AudioContext || window.webkitAudioContext;
          if (!audioCtxRef.current) {
            audioCtxRef.current = new AudioContextClass();
          }
          const audioCtx = audioCtxRef.current;

          addLog('[Host] Decoding MP3 to raw PCM buffer via Web Audio API...');
          const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
          setDuration(audioBuffer.duration);
          
          const sampleRate = audioBuffer.sampleRate;
          const channels = audioBuffer.numberOfChannels;
          addLog(`[Host] MP3 decoded. Duration: ${audioBuffer.duration.toFixed(2)}s, Sample Rate: ${sampleRate}Hz, Channels: ${channels}`);

          const chunkDuration = 0.1; // 100ms chunk
          const samplesPerChunk = Math.floor(sampleRate * chunkDuration);
          const totalSamples = audioBuffer.length;

          // Mix stereo channels down to mono to minimize network load
          const leftChannel = audioBuffer.getChannelData(0);
          const rightChannel = channels > 1 ? audioBuffer.getChannelData(1) : null;
          
          addLog('[Host] Slicing and packaging audio into 100ms raw WAV segments...');
          const slicedChunks = [];
          let chunkId = 0;

          for (let offset = 0; offset < totalSamples; offset += samplesPerChunk) {
            const pcm16 = new Int16Array(samplesPerChunk);
            for (let i = 0; i < samplesPerChunk; i++) {
              const fileIdx = offset + i;
              if (fileIdx < totalSamples) {
                let sampleVal = leftChannel[fileIdx];
                if (rightChannel) {
                  sampleVal = (sampleVal + rightChannel[fileIdx]) / 2;
                }
                // Clip output to bounds
                sampleVal = Math.max(-1, Math.min(1, sampleVal));
                pcm16[i] = sampleVal < 0 ? sampleVal * 0x8000 : sampleVal * 0x7FFF;
              } else {
                pcm16[i] = 0; // Pad end with silence
              }
            }

            const wavBuffer = generateWavBuffer(pcm16, sampleRate);
            const base64Wav = arrayBufferToBase64(wavBuffer);

            slicedChunks.push({
              chunkId,
              audioData: base64Wav,
            });
            chunkId++;
          }

          chunksRef.current = slicedChunks;
          addLog(`[Host] Created ${slicedChunks.length} audio chunks ready for synchronized streaming.`);
        } catch (err) {
          addLog(`[Host Error] MP3 decoding failed: ${err.message}`);
        }
      };
      reader.readAsArrayBuffer(file);
    };
    input.click();
  };

  // Connect to WebSocket Relay
  const connect = useCallback((url) => {
    if (!url) {
      addLog('[WS Connection] Cannot connect: Server URL is empty.');
      return;
    }
    
    cleanupResources();
    setServerUrl(url);
    addLog(`[WS Connection] Connecting to WebSocket relay at ${url}...`);

    try {
      const ws = new WebSocket(url);
      wsRef.current = ws;

      ws.onopen = () => {
        setConnected(true);
        addLog(`[WS Connection] Connected! Registering node as role: "${roleRef.current}"`);
        ws.send(JSON.stringify({
          type: 'register',
          role: roleRef.current,
          clientId: `client_${Platform.OS}_${Math.random().toString(36).substring(2, 6)}`
        }));

        // Start NTP sync requests if receiver
        if (roleRef.current === 'receiver') {
          addLog('[NTP Sync] Starting background clock sync loops (every 3s)');
          if (ntpIntervalRef.current) clearInterval(ntpIntervalRef.current);
          ntpIntervalRef.current = setInterval(() => {
            if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
              wsRef.current.send(JSON.stringify({
                type: 'ping',
                t1: getPreciseTime()
              }));
            }
          }, 3000);
        }
      };

      ws.onmessage = async (event) => {
        try {
          const data = JSON.parse(event.data);

          // Handle NTP responses on Receiver
          if (data.type === 'pong' && roleRef.current === 'receiver') {
            const t3 = getPreciseTime(); // Receiver local receive time
            const t1 = data.t1;
            const t2 = data.t2;
            const t4 = data.t4;

            // RTT & Offset calculation
            const currentRtt = (t3 - t1) - (t4 - t2);
            const currentOffset = ((t2 - t1) + (t4 - t3)) / 2;

            // Push to rolling sliding windows
            rttHistory.current.push(currentRtt);
            offsetHistory.current.push(currentOffset);
            if (rttHistory.current.length > 10) rttHistory.current.shift();
            if (offsetHistory.current.length > 10) offsetHistory.current.shift();

            // Calculate moving averages
            const avgRtt = rttHistory.current.reduce((a, b) => a + b, 0) / rttHistory.current.length;
            const avgOffset = offsetHistory.current.reduce((a, b) => a + b, 0) / offsetHistory.current.length;

            // Calculate Jitter (average absolute deviation)
            const calculatedJitter = rttHistory.current.reduce((acc, val) => acc + Math.abs(val - avgRtt), 0) / rttHistory.current.length;

            setRtt(avgRtt);
            setOffset(avgOffset);
            offsetRef.current = avgOffset;
            setJitter(calculatedJitter);

            if (data.warning) {
              addLog(`[NTP Warning] ${data.warning}`);
            }
          }

          // Handle NTP pings on Host
          if (data.type === 'ping' && roleRef.current === 'host') {
            const t2 = getPreciseTime();
            ws.send(JSON.stringify({
              type: 'pong',
              t1: data.t1,
              t2: t2,
              t4: getPreciseTime(),
              receiverId: data.receiverId
            }));
          }

          // Handle incoming audio chunk on Receiver
          if (data.type === 'audio-chunk' && roleRef.current === 'receiver') {
            const newChunk = {
              chunkId: data.chunkId,
              scheduledTime: data.scheduledTime,
              audioData: data.audioData,
              status: 'queued', // status state: 'queued' | 'loading' | 'loaded' | 'playing' | 'played' | 'discarded'
              sound: null,      // holds expo-av Sound objects (Native)
              sourceNode: null, // holds Web Audio nodes (Web)
            };

            // Check if chunk is already late before putting in queue
            const masterTime = getPreciseTime() + offsetRef.current;
            if (newChunk.scheduledTime + 100 < masterTime) {
              // Discard late chunk
              return;
            }

            // Insert chunk into the queue sorted by schedule time
            const queue = [...playbackQueueRef.current];
            const idx = queue.findIndex(c => c.scheduledTime > newChunk.scheduledTime);
            if (idx === -1) {
              queue.push(newChunk);
            } else {
              queue.splice(idx, 0, newChunk);
            }
            playbackQueueRef.current = queue;
          }

          // Handle control commands
          if (data.type === 'control') {
            if (data.command === 'play') {
              addLog(`[Playback Control] Received PLAY. Starting sync timeline trigger at master time: ${data.startMasterTime}`);
              isPlayingRef.current = true;
              setIsPlaying(true);
            } else if (data.command === 'stop') {
              addLog('[Playback Control] Received STOP command. Resetting buffers.');
              // Reset queue, unload sounds
              playbackQueueRef.current.forEach((chunk) => {
                if (chunk.sound) chunk.sound.unloadAsync().catch(() => {});
                if (chunk.sourceNode) { try { chunk.sourceNode.stop(); } catch (e) {} }
              });
              playbackQueueRef.current = [];
              isPlayingRef.current = false;
              setIsPlaying(false);
              setBufferCount(0);
            }
          }

        } catch (e) {
          addLog(`[WS Error] Message parsing error: ${e.message}`);
        }
      };

      ws.onclose = (event) => {
        setConnected(false);
        addLog(`[WS Connection] Socket closed: Code ${event.code}, Reason: ${event.reason || 'None'}`);
        cleanupResources();
      };

      ws.onerror = (err) => {
        setConnected(false);
        addLog(`[WS Connection Error] Socket encountered error: ${err.message}`);
      };

    } catch (e) {
      addLog(`[WS Error] Connection attempt failed: ${e.message}`);
    }
  }, [cleanupResources, addLog]);

  const disconnect = useCallback(() => {
    if (wsRef.current) {
      wsRef.current.close();
    }
    cleanupResources();
  }, [cleanupResources]);

  // Host: Send Play command and begin stream intervals
  const startHostPlayback = () => {
    if (role !== 'host') return;
    if (chunksRef.current.length === 0) {
      addLog('[Host Error] Load and decode an MP3 file first!');
      return;
    }

    const masterTime = getPreciseTime() + offsetRef.current;
    // 1500ms startup delay lets receiver clients pre-buffer initial segments
    const startMasterTime = masterTime + 1500;

    addLog(`[Host Playback] Initiating play command. Master Sync Trigger Time: ${startMasterTime}`);

    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'control',
        command: 'play',
        startMasterTime
      }));
    }

    let currentChunkIdx = 0;
    isPlayingRef.current = true;
    setIsPlaying(true);

    if (hostStreamIntervalRef.current) clearInterval(hostStreamIntervalRef.current);
    
    // Look-ahead stream interval: feeds chunks incrementally to avoid clogging network/memory
    hostStreamIntervalRef.current = setInterval(() => {
      if (!isPlayingRef.current) {
        clearInterval(hostStreamIntervalRef.current);
        return;
      }

      const currentMasterTime = getPreciseTime() + offsetRef.current;
      // Look-ahead buffer depth of 3 seconds
      const lookAheadThreshold = currentMasterTime - startMasterTime + 3000;
      const lookAheadIdx = Math.floor(lookAheadThreshold / 100);

      while (currentChunkIdx < chunksRef.current.length && currentChunkIdx <= lookAheadIdx) {
        const chunk = chunksRef.current[currentChunkIdx];
        const scheduledTime = startMasterTime + currentChunkIdx * 100;

        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({
            type: 'audio-chunk',
            chunkId: chunk.chunkId,
            scheduledTime,
            audioData: chunk.audioData,
          }));
        }
        currentChunkIdx++;
      }

      if (currentChunkIdx >= chunksRef.current.length) {
        clearInterval(hostStreamIntervalRef.current);
        addLog('[Host Streaming] All segments transferred to relay server.');
      }
    }, 250);

    // Also populate Host local queue so Host behaves as its own receiver (hear what is played in sync)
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
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify({
        type: 'control',
        command: 'stop'
      }));
    }
    // Also trigger stop locally
    playbackQueueRef.current.forEach((chunk) => {
      if (chunk.sound) chunk.sound.unloadAsync().catch(() => {});
      if (chunk.sourceNode) { try { chunk.sourceNode.stop(); } catch (e) {} }
    });
    playbackQueueRef.current = [];
    isPlayingRef.current = false;
    setIsPlaying(false);
    setBufferCount(0);
    if (hostStreamIntervalRef.current) clearInterval(hostStreamIntervalRef.current);
  };

  // Receiver Precision Scheduler loop (runs at 10ms intervals)
  useEffect(() => {
    schedulerIntervalRef.current = setInterval(async () => {
      if (!isPlayingRef.current) return;

      const masterTime = getPreciseTime() + offsetRef.current;
      const queue = [...playbackQueueRef.current];

      // Update buffer counts in UI
      const buffered = queue.filter(c => c.status === 'loaded' || c.status === 'queued').length;
      setBufferCount(buffered);

      for (let i = 0; i < queue.length; i++) {
        const chunk = queue[i];

        // 1. DISCARD LATE CHUNKS
        // If a chunk is past its playing window (scheduledTime + 100ms) and not yet played/playing, discard it.
        if (chunk.scheduledTime + 100 < masterTime && (chunk.status === 'queued' || chunk.status === 'loading' || chunk.status === 'loaded')) {
          chunk.status = 'discarded';
          if (chunk.sound) {
            chunk.sound.unloadAsync().catch(() => {});
            chunk.sound = null;
          }
          continue;
        }

        // 2. PRELOAD CHUNKS IN ADVANCE
        // Pre-load audio chunks scheduled to play in the next 500ms
        if (chunk.scheduledTime - masterTime <= 500 && chunk.status === 'queued') {
          chunk.status = 'loading';

          if (Platform.OS === 'web') {
            // Web Audio API buffer scheduling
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

                // Schedule it on the hardware timeline directly
                if (isPlayingRef.current) {
                  const nowMaster = getPreciseTime() + offsetRef.current;
                  const nowCtx = audioCtx.currentTime;
                  const deltaSec = (chunk.scheduledTime - nowMaster) / 1000;
                  const targetCtxTime = nowCtx + deltaSec;

                  if (targetCtxTime > nowCtx) {
                    const source = audioCtx.createBufferSource();
                    source.buffer = decodedBuffer;
                    source.connect(audioCtx.destination);
                    source.start(targetCtxTime);
                    chunk.sourceNode = source;
                    chunk.status = 'playing';

                    // Automatic memory disposal after completion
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
            // Native Expo-av loading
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
        // If master clock reaches schedule time and it is ready (Native platform only, Web schedules beforehand)
        if (Platform.OS !== 'web' && masterTime >= chunk.scheduledTime && chunk.status === 'loaded') {
          chunk.status = 'playing';
          if (chunk.sound) {
            try {
              chunk.sound.playAsync().then(() => {
                // Schedule unload just after chunk length (100ms duration)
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

      // Garbage collect resolved elements from array to prevent memory bloat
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
