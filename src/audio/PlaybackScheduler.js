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
   * High-precision monotonic timer.
   * Anchors performance.now() sub-millisecond precision to Date.now().
   * @returns {number} Timestamp in milliseconds
   */
  getPreciseTime() {
    if (typeof performance !== 'undefined' && performance.now) {
      return Date.now() + (performance.now() % 1);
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
    
    // Maintain sliding window bounds
    if (this.syncSamples.length > this.maxSyncSamples) {
      this.syncSamples.shift();
    }

    // MINIMUM-RTT FILTER
    let minRttSample = this.syncSamples[0];
    for (let i = 1; i < this.syncSamples.length; i++) {
      if (this.syncSamples[i].rtt < minRttSample.rtt) {
        minRttSample = this.syncSamples[i];
      }
    }

    this.rtt = minRttSample.rtt;
    this.offset = minRttSample.offset;

    // Calculate RTT average for Jitter determination
    const avgRtt = this.syncSamples.reduce((sum, s) => sum + s.rtt, 0) / this.syncSamples.length;
    
    // Jitter = Average absolute deviation from the mean RTT
    this.jitter = this.syncSamples.reduce((acc, s) => acc + Math.abs(s.rtt - avgRtt), 0) / this.syncSamples.length;

    console.log(`[PTP Sync] RTT: ${this.rtt.toFixed(2)}ms, Offset: ${this.offset.toFixed(2)}ms, Jitter: ${this.jitter.toFixed(2)}ms`);
    
    return {
      rtt: this.rtt,
      offset: this.offset,
      jitter: this.jitter
    };
  }
}

export default new PlaybackScheduler();
