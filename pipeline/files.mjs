// 讀寫大型 JSON 檔。
import fs from 'node:fs';

/**
 * 內容等同 JSON.stringify(obj)，但一筆一筆寫出。
 * 整份轉成單一字串會受 Node 約 5.37 億字元的上限限制，目錄變大後會丟出 Invalid string length。
 */
export function writeJson(file, obj) {
  const fd = fs.openSync(file, 'w');
  let buf = '';
  const put = (s) => {
    buf += s;
    if (buf.length > 1 << 20) { fs.writeSync(fd, buf); buf = ''; }
  };
  // 只拆到第二層（series 陣列、videos 物件…），每一筆本身都很小
  const write = (v, depth) => {
    if (depth === 0 || v === null || typeof v !== 'object') return put(JSON.stringify(v) ?? 'null');
    const arr = Array.isArray(v);
    put(arr ? '[' : '{');
    let first = true;
    for (const [k, x] of arr ? v.entries() : Object.entries(v)) {
      if (!arr && x === undefined) continue;
      put((first ? '' : ',') + (arr ? '' : `${JSON.stringify(k)}:`));
      first = false;
      write(x, depth - 1);
    }
    put(arr ? ']' : '}');
  };
  try {
    write(obj, 2);
    if (buf) fs.writeSync(fd, buf);
  } finally {
    fs.closeSync(fd);
  }
}

/** 讀上一次的 state：檔案不存在才從頭開始；存在但讀不了就中止，避免用空白資料蓋掉現有目錄 */
export function readState(file, empty) {
  if (!fs.existsSync(file)) return empty();
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    throw new Error(`state.json 存在但無法讀取，為保護現有資料先停止：${e.message}`);
  }
}
