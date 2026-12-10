import { useState } from "react";
import Card from "./Card";
import { safeSetItem, safeSetRawItem } from "../hooks/useLocalStorage";
import { ensureMigrated, tryReadLogicalRaw, tryResolveWriteKey } from "../lib/projectStorage";

// n8n Bridge / JSON Export：全データをJSONで出し入れ（バックアップ＋将来のn8n受け渡し口）。
// 外部接続はしない・localStorage内のデータだけ・秘密情報は扱わない。
// （体調メモ shizuku.condition は機微情報のため、意図的に対象外）
const KEYS = [
  "shizuku.tasks",
  "shizuku.nightLogs",
  "shizuku.links",
  "shizuku.qualityGate",
  "shizuku.qualityGateHistory",
  "shizuku.promptBuilder",
  "shizuku.promptVault",
  "shizuku.weeklyReviews",
  "shizuku.retire",
  "shizuku.nextAction",
];

// カード名（エラー文で「どのデータが壊れているか」を日本語で出すため）
const KEY_LABEL: Record<string, string> = {
  "shizuku.tasks": "今日の制作候補",
  "shizuku.nightLogs": "夜タスク3行ログ",
  "shizuku.links": "制作中リンク",
  "shizuku.qualityGate": "Quality Gate（入力中）",
  "shizuku.qualityGateHistory": "Quality Gate の判定履歴",
  "shizuku.promptBuilder": "Prompt Builder（入力中）",
  "shizuku.promptVault": "保存したプロンプト",
  "shizuku.weeklyReviews": "Weekly Review",
  "shizuku.retire": "今日はここまででOK",
  "shizuku.nextAction": "今日の次アクション",
};

// ---- 形式チェック（読み込むデータが各カードの型に合っているか） ----
// 方針：必須項目（id など）は厳しく見る。後から増えた項目は「無くてもよい／あるなら型が合うこと」。
// これで古いバックアップ（status が無い等）も読めるまま、壊れたデータだけを弾く。
type Row = Record<string, unknown>;

const isObject = (v: unknown): v is Row =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isStr = (v: unknown) => typeof v === "string";
const optStr = (v: unknown) => v === undefined || typeof v === "string";
const optBool = (v: unknown) => v === undefined || typeof v === "boolean";
const optOneOf = (v: unknown, allowed: string[]) =>
  v === undefined || v === null || (typeof v === "string" && allowed.includes(v));
// 必須：真偽値だけを持つオブジェクト（Quality Gate のチェック状態）。
// 画面側で Object.values(gate.checks) を直接呼ぶため、欠けていると読み込み後に落ちる。
const isBoolMap = (v: unknown) =>
  isObject(v) && Object.values(v).every((x) => typeof x === "boolean");
// 必須：文字列だけの配列（Retire のやめる理由）。
// 画面側で r.reasons.includes() を直接呼ぶため、欠けていると読み込み後に落ちる。
const isStrArray = (v: unknown) =>
  Array.isArray(v) && v.every((x) => typeof x === "string");

const rows = (check: (row: Row) => boolean) => (value: unknown) =>
  Array.isArray(value) && value.every((row) => isObject(row) && check(row));

const VERDICT_VALUES = ["adopt", "hold", "drop"];

const VALIDATORS: Record<string, (value: unknown) => boolean> = {
  "shizuku.tasks": rows(
    (t) =>
      isStr(t.id) &&
      isStr(t.title) &&
      optBool(t.done) &&
      optOneOf(t.priority, ["A", "B", "C"]) &&
      optOneOf(t.status, ["today", "tomorrow", "hold"]),
  ),
  "shizuku.nightLogs": rows(
    (l) => isStr(l.id) && optStr(l.date) && optStr(l.did) && optStr(l.learned) && optStr(l.next),
  ),
  // url は必須。LinksCard が urlKind(link.url) で .trim() を直接呼ぶため、欠けていると描画時に落ちる。
  "shizuku.links": rows((l) => isStr(l.id) && optStr(l.label) && isStr(l.url)),
  "shizuku.qualityGate": (v) =>
    isObject(v) &&
    optStr(v.name) &&
    isBoolMap(v.checks) &&
    optOneOf(v.verdict, VERDICT_VALUES) &&
    optStr(v.next),
  "shizuku.qualityGateHistory": rows(
    (r) =>
      isStr(r.id) &&
      optStr(r.name) &&
      isBoolMap(r.checks) &&
      optOneOf(r.verdict, VERDICT_VALUES) &&
      optStr(r.next) &&
      optStr(r.savedAt),
  ),
  "shizuku.promptBuilder": (v) =>
    isObject(v) &&
    optStr(v.purpose) &&
    optStr(v.constraints) &&
    optStr(v.format) &&
    optStr(v.priority) &&
    optStr(v.avoid),
  "shizuku.promptVault": rows(
    (s) =>
      isStr(s.id) &&
      optStr(s.name) &&
      optStr(s.targetAI) &&
      optStr(s.body) &&
      optBool(s.favorite) &&
      optStr(s.savedAt),
  ),
  "shizuku.weeklyReviews": rows(
    (r) =>
      isStr(r.id) &&
      optStr(r.week) &&
      optStr(r.did) &&
      optStr(r.learned) &&
      optStr(r.next) &&
      optStr(r.focus) &&
      optStr(r.savedAt),
  ),
  "shizuku.retire": (v) =>
    isObject(v) &&
    optStr(v.did) &&
    optStr(v.stage) &&
    isStrArray(v.reasons) &&
    optStr(v.returnTo) &&
    optStr(v.next),
  "shizuku.nextAction": (v) => isObject(v) && optStr(v.text) && optBool(v.done),
};

export type ExportResult = { ok: true; json: string } | { ok: false; error: string };

export function buildExport(): ExportResult {
  // 復旧が「状態を読めない」で中止したときは、印が無いまま残る。
  // そのまま書き出すと、旧キーの古い内容で「正しく見えるバックアップ」を作ってしまう。
  const migration = ensureMigrated();
  if (migration.status === "unavailable") {
    return {
      ok: false,
      error:
        "書き出しを中止しました。現在の保存内容を読み取れないため、古い内容のバックアップができてしまいます（データは消えていません）。" +
        "ブラウザのプライベートモードや保存のブロック設定を解除してから、もう一度お試しください。",
    };
  }
  const data: Record<string, unknown> = {};
  for (const k of KEYS) {
    // 「読み取れなかった」を「未保存(null)」として書き出すと、
    // 中身が残っているのに空のバックアップができ、それを信じて使われてしまう。
    const read = tryReadLogicalRaw(k);
    if (!read.ok) {
      return {
        ok: false,
        error:
          "書き出しを中止しました。現在の保存内容を読み取れないため、中身が空のバックアップができてしまいます（データは消えていません）。" +
          "ブラウザのプライベートモードや保存のブロック設定を解除してから、もう一度お試しください。",
      };
    }
    try {
      data[k] = read.raw !== null ? JSON.parse(read.raw) : null;
      if (read.raw !== null && !VALIDATORS[k](data[k])) {
        return { ok: false, error: `「${KEY_LABEL[k] ?? k}」の保存データの形式が正しくないため、書き出しを中止しました。元のデータは残っています。` };
      }
    } catch {
      return { ok: false, error: `「${KEY_LABEL[k] ?? k}」の保存データが壊れているため、書き出しを中止しました。元のデータは残っています。` };
    }
  }
  return {
    ok: true,
    json: JSON.stringify(
      { app: "shizuku-os", version: 1, exportedAt: new Date().toISOString(), data },
      null,
      2,
    ),
  };
}

// ---- 取り込みの中身（UIを持たない部分。ここだけテストできるように切り出した） ----
// 画面側の確認ダイアログ・再読み込みは呼び出し元に残す。文言・判定順は変更していない。

export type ImportParse =
  | { ok: true; data: Record<string, unknown>; present: string[] }
  | { ok: false; error: string };

/** 貼り付けられた文字列を検証して、書き込める形にする。保存はしない。 */
export function parseImport(text: string): ImportParse {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {
      ok: false,
      error:
        "JSONとして読めません（括弧の欠け・コピー漏れなど）。貼り付け内容はそのまま残しています。",
    };
  }

  const wrapper = parsed as { data?: unknown } | null;
  const data = isObject(wrapper) && isObject(wrapper.data) ? wrapper.data : parsed;
  if (!isObject(data)) {
    return {
      ok: false,
      error:
        "読み込めるデータが見つかりません。このアプリでエクスポートしたJSONを貼ってください。",
    };
  }

  // 中身のあるキーだけを見る（null は「未保存」として無視する）
  const present = KEYS.filter((key) => key in data && data[key] != null);
  const invalid = present.filter((key) => !VALIDATORS[key](data[key]));

  // 1つでも形式が合わなければ、保存も再読み込みもせずに止める。
  if (invalid.length > 0) {
    const names = invalid.map((key) => KEY_LABEL[key] ?? key).join(" / ");
    return {
      ok: false,
      error:
        "次のデータの形式が正しくありません：" +
        names +
        "。保存はしていません（今の内容はそのままです）。このアプリの「.json ダウンロード」で作ったファイルを貼り直してください。",
    };
  }

  if (present.length === 0) {
    return {
      ok: false,
      error: "読み込めるデータが見つかりません。各カードのデータが空でないか確認してください。",
    };
  }

  return { ok: true, data, present };
}

export type ImportApply = { ok: true; written: number } | { ok: false; error: string; rollbackFailed?: true };

/** 実際に書き込む。途中で失敗したら、書けた分を元へ戻す。 */
export function applyImport(data: Record<string, unknown>, present: string[]): ImportApply {
  // 途中で失敗しても中途半端な状態を残さないよう、書き込む前に今の値を控えておく。
  // （未保存だったキーは null。戻すときはキーごと消す）
  // 控えが取れないと失敗時に元へ戻せないので、その場合は1件も書かずに中止する。
  // 読み取りに失敗した場合は未保存と扱わず、書き込み前に中止する。
  const backup = new Map<string, string | null>();
  const physicalKeys = new Map<string, string>();
  for (const k of present) {
    const target = tryResolveWriteKey(k);
    if (!target.ok) {
      return {
        ok: false,
        error:
          "読み込みを中止しました。現在の保存内容を読み取れないため、失敗したときに元へ戻せません（まだ1件も書き換えていません）。" +
          "ブラウザのプライベートモードや保存のブロック設定を解除してから、もう一度お試しください。",
      };
    }
    try {
      // 論理読み出しではなく、実際に上書きする場所の原文を控える。
      backup.set(k, localStorage.getItem(target.key));
      physicalKeys.set(k, target.key);
    } catch {
      return { ok: false, error: "現在の保存内容を読み取れないため、読み込みを中止しました。" };
    }
  }

  // 壊れた原文は成功後も残す。別名の控えを検証できなければ一切上書きしない。
  for (const k of present) {
    const raw = backup.get(k);
    if (raw == null) continue;
    try {
      if (VALIDATORS[k](JSON.parse(raw))) continue;
    } catch { /* 原文を保管する */ }
    try {
      const prefix = `shizuku.recovery.${Date.now()}.`;
      let n = 0;
      while (localStorage.getItem(prefix + n) !== null) n++;
      const backupKey = prefix + n;
      const envelope = JSON.stringify({ key: physicalKeys.get(k), raw });
      localStorage.setItem(backupKey, envelope);
      if (localStorage.getItem(backupKey) !== envelope) throw new Error("backup verification failed");
    } catch {
      return { ok: false, error: "壊れたデータの控えを保存できないため、読み込みを中止しました。元のデータは変更していません。" };
    }
  }

  const written: string[] = [];
  let failedKey: string | null = null;
  for (const k of present) {
    if (safeSetItem(k, data[k])) {
      written.push(k);
    } else {
      failedKey = k;
      break; // 1つでも失敗したら、そこで止める（部分反映を広げない）
    }
  }

  // 失敗したら、書けてしまった分を元へ戻す。成功表示は出さない。
  if (failedKey !== null) {
    const restoreFailed: string[] = [];
    for (const k of written) {
      if (!safeSetRawItem(k, backup.get(k) ?? null)) restoreFailed.push(KEY_LABEL[k] ?? k);
    }

    if (restoreFailed.length > 0) {
      return {
        ok: false,
        rollbackFailed: true,
        error:
          "保存に失敗し、さらに元の内容へ戻すことにも失敗しました。次のデータが新しい内容のまま残っている可能性があります：" +
          restoreFailed.join(" / ") +
          "。画面は更新していません。ページを閉じる前に、残したい入力内容をコピーして控えてください。保存データは消さず、正常なバックアップがあれば保管してください。",
      };
    }

    return {
      ok: false,
      error:
        "「" +
        (KEY_LABEL[failedKey] ?? failedKey) +
        "」を保存できなかったため、読み込みを中止して元の内容に戻しました（部分的に反映されたものはありません）。" +
        "ブラウザのプライベートモードや保存容量の上限が原因のことがあります。画面は更新していません。",
    };
  }

  return { ok: true, written: written.length };
}

export default function DataBridgeCard() {
  const [out, setOut] = useState("");
  const [imp, setImp] = useState("");
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [rollbackWarning, setRollbackWarning] = useState("");
  const [errorAction, setErrorAction] = useState<"読み込み" | "書き出し">("読み込み");

  const doCopy = async () => {
    setError("");
    setErrorAction("書き出し");
    const result = buildExport();
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const json = result.json;
    setOut(json);
    try {
      await navigator.clipboard.writeText(json);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      window.prompt("このJSONを選択してコピーしてください：", json);
    }
  };

  const doDownload = () => {
    setError("");
    setErrorAction("書き出し");
    const result = buildExport();
    if (!result.ok) {
      setError(result.error);
      return;
    }
    const blob = new Blob([result.json], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "shizuku-os-backup.json";
    a.click();
    URL.revokeObjectURL(url);
  };

  const doImport = () => {
    setError("");
    setErrorAction("読み込み");
    ensureMigrated();
    if (!imp.trim()) return;

    const parsed = parseImport(imp);
    if (!parsed.ok) {
      setError(parsed.error);
      return;
    }

    if (
      !window.confirm(
        "現在の保存データを、貼り付けた内容で【上書き】します。壊れたデータの原文はこのブラウザ内に控えを残します。正常なデータは上書き後に元へ戻せません。よろしいですか？",
      )
    ) {
      return;
    }

    const applied = applyImport(parsed.data, parsed.present);
    if (!applied.ok) {
      if (applied.rollbackFailed) setRollbackWarning(applied.error);
      else setError(applied.error);
      return;
    }

    alert(String(applied.written) + "件のデータを読み込みました。画面を更新します。");
    window.location.reload();
  };

  return (
    <Card eyebrow="n8n Bridge" title="データ入出力（JSON）" defaultOpen={false}>
      <p className="mb-3 text-xs text-neutral2-500">
        全カードの保存内容をJSONで出し入れ。バックアップ＆将来のn8n連携の受け渡し口（外部送信はしません）。
      </p>

      <div className="flex flex-wrap gap-2">
        <button
          onClick={doCopy}
          className="min-h-[44px] rounded-xl bg-accent-600 px-4 text-sm font-medium text-white transition-colors hover:bg-[#3f65a6]"
        >
          {copied ? "コピーしました" : "JSONをコピー"}
        </button>
        <button
          onClick={doDownload}
          className="min-h-[44px] rounded-xl border border-main-300 px-4 text-sm text-accent-600 transition-colors hover:bg-main-100 hover:text-ink"
        >
          .json ダウンロード
        </button>
      </div>

      {out && (
        <textarea
          value={out}
          readOnly
          rows={5}
          aria-label="書き出したJSON"
          className="mt-3 w-full resize-none rounded-xl border border-main-200 bg-main-50 px-3 py-2 font-mono text-[11px] text-ink outline-none"
        />
      )}

      <div className="mt-4 border-t border-neutral2-200 pt-4">
        <p className="mb-2 text-xs font-medium text-accent-600">読み込み（インポート）</p>
        <textarea
          value={imp}
          onChange={(e) => {
            setImp(e.target.value);
            if (error) setError("");
          }}
          rows={3}
          aria-label="読み込むJSON"
          placeholder="エクスポートしたJSONを貼り付け…"
          className="w-full resize-none rounded-xl border border-main-200 bg-white px-3 py-2 font-mono text-[11px] text-ink outline-none focus:border-accent-300"
        />
        <button
          onClick={doImport}
          disabled={!imp.trim()}
          className="mt-2 min-h-[44px] w-full rounded-xl border border-main-300 text-sm text-accent-600 transition-colors hover:bg-main-100 hover:text-ink disabled:opacity-40"
        >
          読み込む（現在のデータを上書き）
        </button>
        {rollbackWarning && (
          <p role="alert" className="mt-2 rounded-xl border border-accent-400 bg-crystal-100 px-3 py-2.5 text-xs leading-relaxed text-ink">
            {rollbackWarning}
          </p>
        )}
        {error && (
          <p
            role="alert"
            className="mt-2 rounded-xl border border-accent-400 bg-crystal-100 px-3 py-2.5 text-xs leading-relaxed text-ink"
          >
            <span className="mb-0.5 block font-semibold text-ink">{errorAction}できませんでした</span>
            {error}
          </p>
        )}
        {!error && !rollbackWarning && (
          <p className="mt-1 text-[11px] text-neutral2-500">
            ※上書き前に確認が出ます。バックアップは「.json ダウンロード」で作成できますが、保存データが壊れている場合は書き出せません。
          </p>
        )}
      </div>
    </Card>
  );
}
