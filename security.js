// ============ KPM v3 보안 모듈 ============
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const os = require("os");

const Security = {
  // IP 화이트리스트
  allowedIPs: (process.env.KPM_ALLOWED_IPS || "127.0.0.1,::1,192.168.45.0/24").split(","),
  
  // Rate Limiting
  rateLimits: new Map(),
  maxRequests: parseInt(process.env.KPM_RATE_LIMIT) || 100,
  windowMs: 60000,

  // 실패 로그인 추적
  failedAttempts: new Map(),
  maxFailedAttempts: 5,
  lockoutMs: 300000,

  isAllowedIP(ip) {
    const clientIP = ip.replace("::ffff:", "");
    return this.allowedIPs.some(allowed => {
      if (allowed.includes("/")) {
        return this.isInSubnet(clientIP, allowed);
      }
      return clientIP === allowed || allowed === "*";
    });
  },

  isInSubnet(ip, cidr) {
    const [subnet, bits] = cidr.split("/");
    const mask = ~(2 ** (32 - parseInt(bits)) - 1);
    const ipInt = this.ipToInt(ip);
    const subnetInt = this.ipToInt(subnet);
    return (ipInt & mask) === (subnetInt & mask);
  },

  ipToInt(ip) {
    return ip.split(".").reduce((acc, oct) => (acc << 8) + parseInt(oct), 0) >>> 0;
  },

  checkRateLimit(ip) {
    const now = Date.now();
    const key = ip.replace("::ffff:", "");
    
    if (!this.rateLimits.has(key)) {
      this.rateLimits.set(key, { count: 1, start: now });
      return true;
    }

    const record = this.rateLimits.get(key);
    if (now - record.start > this.windowMs) {
      this.rateLimits.set(key, { count: 1, start: now });
      return true;
    }

    record.count++;
    return record.count <= this.maxRequests;
  },

  recordFailedAuth(ip) {
    const key = ip.replace("::ffff:", "");
    const now = Date.now();
    
    if (!this.failedAttempts.has(key)) {
      this.failedAttempts.set(key, { count: 1, first: now });
    } else {
      const record = this.failedAttempts.get(key);
      if (now - record.first > this.lockoutMs) {
        this.failedAttempts.set(key, { count: 1, first: now });
      } else {
        record.count++;
      }
    }
  },

  isLockedOut(ip) {
    const key = ip.replace("::ffff:", "");
    const record = this.failedAttempts.get(key);
    if (!record) return false;
    
    const now = Date.now();
    if (now - record.first > this.lockoutMs) {
      this.failedAttempts.delete(key);
      return false;
    }
    
    return record.count >= this.maxFailedAttempts;
  },

  clearFailedAuth(ip) {
    this.failedAttempts.delete(ip.replace("::ffff:", ""));
  },

  secureCompare(a, b) {
    if (a.length !== b.length) return false;
    return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
  },

  auditLog(ip, action, success) {
    const timestamp = new Date().toISOString();
    const logLine = "[" + timestamp + "] " + ip + " - " + action + " - " + (success ? "SUCCESS" : "FAILED") + "\n";
    const auditFile = path.join(os.homedir(), ".kpm", "logs", "audit.log");
    try {
      fs.appendFileSync(auditFile, logLine);
    } catch(e) {}
  }
};

module.exports = Security;
