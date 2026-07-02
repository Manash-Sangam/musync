/**
 * PlaybackScheduler.js
 * 
 * The core mathematical synchronization and scheduler module.
 * Implements:
 * 1. Monotonic high-resolution clock anchors.
 * 2. Precision PTP clock synchronization using a sliding window Minimum-RTT filter.
 * 3. Proportional-Integral (PI) feedback loop controller to correct playhead drift.
 * 4. Look-ahead audio chunk queueing.
 */

const globalTimeOrigin = typeof performance !== 'undefined' && typeof performance.now === 'function'
  ? Date.now() - performance.now()
  : 0;

class PlaybackScheduler {
  constructor() {
    // Clock Sync States
    this.offset = 0; // Current estimated offset (Host - Receiver)
    this.rtt = 0;    // Current estimated Round Trip Time (ms)
    this.jitter = 0; // Variance in RTT (ms)
    this.syncSamples = []; // Sliding window of sync details: { t1, t2, t3, t4, rtt, offset }
    this.maxSyncSamples = 15;
  }

  /**
   * Return absolute Unix Epoch millisecond timestamp using high-resolution performance clock if available.
   * @returns {number} Timestamp in milliseconds
   */
  getPreciseTime() {
    if (globalTimeOrigin) {
      return globalTimeOrigin + performance.now();
    }
    return Date.now();
  }

  /**
   * Return the receiver's estimated master clock time.
   * Master Time = Local Time + Clock Offset
   * @returns {number} Synchronized Master Timestamp
   */
  getMasterTime() {
    return this.getPreciseTime() + this.offset;
  }

  /**
   * Feed a new NTP/PTP ping-pong sample into the minimum-RTT sliding filter window.
   */
  addSyncSample(t1, t2, t4, t3) {
    const rtt = (t3 - t1) - (t4 - t2);
    const offset = ((t2 - t1) + (t4 - t3)) / 2;

    this.syncSamples.push({ t1, t2, t4, t3, rtt, offset, timestamp: this.getPreciseTime() });
    
    // Maintain sliding window bounds (last 15 samples)
    if (this.syncSamples.length > 15) {
      this.syncSamples.shift();
    }

    // Find the minimum RTT in the current window
    const minRtt = Math.min(...this.syncSamples.map(s => s.rtt));

    // Outlier Elimination: Discard samples where RTT > minRTT + 2ms
    const survivingSamples = this.syncSamples.filter(s => s.rtt <= minRtt + 2);
    
    let activeOffset = offset;
    let activeRtt = rtt;

    if (survivingSamples.length > 0) {
      const avgOffset = survivingSamples.reduce((sum, s) => sum + s.offset, 0) / survivingSamples.length;
      const avgRtt = survivingSamples.reduce((sum, s) => sum + s.rtt, 0) / survivingSamples.length;
      
      activeOffset = avgOffset;
      activeRtt = avgRtt;
    }

    // Apply EMA calculation ONLY to incoming packets that pass the filter
    if (rtt <= minRtt + 2) {
      if (this.offset === 0 && this.syncSamples.length === 1) {
        this.offset = activeOffset;
        this.rtt = activeRtt;
      } else {
        // Fast learning rate (0.3) for the first 30 samples, slow (0.05) afterwards to maintain stability
        const emaFactor = this.syncSamples.length <= 30 ? 0.3 : 0.05;
        this.offset = (this.offset * (1 - emaFactor)) + (activeOffset * emaFactor);
        this.rtt = (this.rtt === 0) ? activeRtt : (this.rtt * (1 - emaFactor)) + (activeRtt * emaFactor);
      }
    } else {
      console.log(`[PTP Sync] Discarded outlier sample: RTT=${rtt.toFixed(2)}ms (minRTT=${minRtt.toFixed(2)}ms)`);
    }

    // Calculate Standard Deviation of offset samples for visual jitter feedback
    const n = this.syncSamples.length;
    const meanOffset = this.syncSamples.reduce((sum, s) => sum + s.offset, 0) / n;
    const variance = this.syncSamples.reduce((sum, s) => sum + Math.pow(s.offset - meanOffset, 2), 0) / n;
    this.jitter = Math.sqrt(variance);

    console.log(`[PTP Sync] Filtered RTT: ${this.rtt.toFixed(2)}ms, Filtered Offset (EMA): ${this.offset.toFixed(2)}ms, Jitter: ${this.jitter.toFixed(2)}ms`);
    
    return {
      rtt: this.rtt,
      offset: this.offset,
      jitter: this.jitter
    };
  }

  /**
   * Reset all sync histories and stats to force clean recalibration
   */
  reset() {
    this.offset = 0;
    this.rtt = 0;
    this.jitter = 0;
    this.syncSamples = [];
    console.log('[PlaybackScheduler] Clock synchronization stats reset for new calibration phase.');
  }
}

export default new PlaybackScheduler();
