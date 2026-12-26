// 暫時性錯誤（斷線、逾時、HTTP 5xx、429、每分鐘流量限制）的重試規則。
// 次數、總時間都有上限，間隔逐次加倍。額度用完、金鑰錯誤這類重試也沒用的錯誤不走這裡。

/** 重試後仍失敗：呼叫端可以略過這一筆，留到下次更新 */
export class TemporaryError extends Error {
  constructor(msg, { status, retryAfterMs } = {}) {
    super(msg);
    this.name = 'TemporaryError';
    this.status = status;
    this.retryAfterMs = retryAfterMs;
  }
}

/** 連續多筆都失敗或重試時間用完：視為服務中斷，這次更新到此為止，保留已抓到的進度 */
export class ServiceDown extends Error {
  constructor(msg) {
    super(msg);
    this.name = 'ServiceDown';
  }
}

export const isTemporary = (e) => e instanceof TemporaryError;
export const isTemporaryStatus = (s) => s >= 500 || s === 429 || s === 408;

export class Retrier {
  constructor({
    attempts = 4, baseMs = 2000, maxMs = 60000, totalMs = 600000, timeoutMs = 30000, maxGiveUps = 3,
    sleep = (ms) => new Promise((r) => setTimeout(r, ms)), clock = Date.now, random = Math.random,
  } = {}) {
    Object.assign(this, { attempts, baseMs, maxMs, totalMs, timeoutMs, maxGiveUps, sleep, clock, random });
    this.spentMs = 0; // 花在失敗與等待上的時間合計
    this.retries = 0;
    this.giveUps = 0; // 連續放棄幾筆（成功一次就歸零）
  }

  /**
   * 執行 fn(signal)。beforeTry(第幾次) 回傳 false 代表不能再試（例如額度不夠）。
   * 仍失敗時丟 TemporaryError；達到放棄上限丟 ServiceDown；其他錯誤原樣丟出、不重試。
   */
  async run(fn, { attempts = this.attempts, beforeTry = () => true } = {}) {
    let last;
    for (let n = 1; n <= attempts; n++) {
      if (!beforeTry(n)) break;
      const t0 = this.clock();
      try {
        const r = await fn(AbortSignal.timeout(this.timeoutMs));
        this.giveUps = 0;
        return r;
      } catch (e) {
        if (!isTemporary(e)) throw e;
        last = e;
        this.spentMs += this.clock() - t0;
      }
      if (n === attempts) break;
      // 2、4、8 秒…，加上最多 25% 隨機；伺服器指定 Retry-After 時以較長者為準
      const wait = Math.min(this.maxMs, Math.max(this.baseMs * 2 ** (n - 1) * (1 + this.random() / 4), last.retryAfterMs ?? 0));
      if (this.spentMs + wait > this.totalMs) break;
      this.spentMs += wait;
      this.retries++;
      await this.sleep(wait);
    }
    this.giveUps++;
    if (this.giveUps >= this.maxGiveUps || this.spentMs >= this.totalMs) throw new ServiceDown(`服務暫時無法使用：${last?.message ?? '無法重試'}`);
    throw last;
  }
}

/** fetch 一次；斷線、逾時轉成 TemporaryError。訊息不含網址，避免把金鑰寫進紀錄 */
export async function fetchOnce(fetchImpl, url, signal, label) {
  try {
    return await fetchImpl(url, { signal });
  } catch (e) {
    throw new TemporaryError(`${label} 連線失敗（${e?.cause?.code ?? e?.name ?? 'unknown'}）`);
  }
}

/** 讀回應內容；傳到一半斷線或內容不完整也算暫時性錯誤 */
export async function readBody(promise, label) {
  try {
    return await promise;
  } catch (e) {
    throw new TemporaryError(`${label} 回應不完整（${e?.cause?.code ?? e?.name ?? 'unknown'}）`);
  }
}

export const retryAfterMs = (res) => {
  const s = Number(res.headers?.get?.('retry-after'));
  return Number.isFinite(s) && s > 0 ? s * 1000 : undefined;
};
